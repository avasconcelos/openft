import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import * as api from "./api";
import { humanError } from "./errors";
import { t } from "./i18n";
import { NO_RIG } from "./Rig";
import { Choices, type Choice } from "./Choices";
import { checkRows, type Row } from "./TxCheck";
import { radioFrom, testVerdict, type Draft, type Step, type StopWhy } from "./wizard-steps";

type Phase = "checking" | "ready" | "onAir" | "ask" | "ok" | "fail";
/** Why the test failed: the radio's meters, the person's answer, or the stop not confirmed. */
type Fail = StopWhy | "notSeen" | "stillOnAir" | "error";

const TONE_HZ = 1500;
const volume = () => {
  const v = Number(localStorage.getItem("openft-power") ?? "100");
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
};
const log = (line: string) => api.logUi(`wizard test ${line}`).catch(() => {});

/**
 * The assistant's test transmission: what can be checked without
 * transmitting, then the person turns the radio down to 5 W and asks for a
 * 10 s tone. openft never changes the radio's settings; it stops by itself
 * when the radio's meters show a problem.
 */
export function TxTest({ d, onPassed, goTo }: { d: Draft; onPassed: (ok: boolean) => void; goTo: (s: Step) => void }) {
  const catPtt = d.model > 0 && d.ptt === "cat";
  const [phase, setPhase] = useState<Phase>("checking");
  const [rows, setRows] = useState<Row[]>([]);
  const [lowered, setLowered] = useState(false);
  const [meters, setMeters] = useState<api.Meters | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const [detail, setDetail] = useState("");
  const [warn, setWarn] = useState<"alc" | null>(null);
  const [vol, setVol] = useState(volume);
  const since = useRef(0);
  const metersRef = useRef<api.Meters | null>(null);
  metersRef.current = meters;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const failWith = (why: Fail, more = "") => {
    setFail(why); setDetail(more); setPhase("fail"); onPassed(false);
    log(`failed: ${why} ${more}`);
  };

  // connect this radio the way it will be used, then check without transmitting
  useEffect(() => {
    (async () => {
      try {
        await api.rigConnect(d.model ? radioFrom(d, "").rig : NO_RIG);
        if (d.output) await api.openOutput(d.output, volume() / 100);
        const items = await api.txCheck(d.model > 0, catPtt);
        const list = checkRows(items, { volume: volume(), clockOk: null, grid: "-" }).filter((r) => r.id !== "clock" && r.id !== "grid" && r.id !== "volume");
        setRows(list);
        log(`checks ${list.map((r) => `${r.id}=${r.ok}`).join(" ")}`);
      } catch (e) {
        setRows([{ id: "err", ok: false, text: humanError(e) }]);
      }
      setPhase("ready");
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the radio's meters and the transmitter's own events while on the air
  useEffect(() => {
    const offs = [
      listen<api.RigEvent>("rig", (e) => {
        if (e.payload.kind !== "meters" || phaseRef.current !== "onAir") return;
        const m = e.payload;
        setMeters(m);
        const v = testVerdict(m, Date.now() - since.current, catPtt);
        setWarn(v.warn);
        if (v.stop) {
          api.txHalt().catch(() => {});
          failWith(v.stop, m.powerW !== null ? m.powerW.toFixed(0) : "");
        }
      }),
      listen<api.TxEvent>("tx", (e) => {
        const ev = e.payload;
        if (ev.kind === "halted" && ev.why === "stillOnAir") failWith("stillOnAir");
        else if (ev.kind === "halted" && phaseRef.current === "onAir") failWith("error", humanError(ev.detail));
        else if (ev.kind === "off" && phaseRef.current === "onAir") { setPhase("ask"); log(`tone ended ${JSON.stringify(metersRef.current)}`); }
      }),
    ];
    return () => {
      offs.forEach((o) => o.then((f) => f()));
      if (phaseRef.current === "onAir") api.txHalt().catch(() => {});
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const transmit = async () => {
    setMeters(null); setWarn(null); setFail(null);
    since.current = Date.now();
    setPhase("onAir");
    log(`transmit (cat ptt ${catPtt})`);
    try { await api.txTune(TONE_HZ, catPtt); }
    catch (e) { failWith("error", humanError(e)); }
  };
  const stop = () => { api.txHalt().catch(() => {}); setPhase("ask"); log("stopped by the user"); };
  const answer = (seen: boolean) => {
    // when the person and the radio's meters disagree, the report says so
    const radioSaid = meters?.ptt ?? (meters?.powerW != null ? meters.powerW > 0.5 : null);
    log(`answer: lit=${seen}, radio said ${radioSaid}`);
    if (seen) { setPhase("ok"); onPassed(true); }
    else failWith("notSeen", radioSaid === true ? t("wz.test.disagree") : "");
  };
  const retry = () => { setPhase("ready"); setFail(null); setLowered(false); };

  // openft's own TX level, the same as the slider on the main screen: it can be
  // changed here, so a level at 0 (or too high for the ALC) never blocks the test
  const [gainErr, setGainErr] = useState<string | null>(null);
  const changeVol = (v: number) => {
    setVol(v);
    localStorage.setItem("openft-power", String(v));
    window.dispatchEvent(new CustomEvent("openft-power", { detail: v }));
    api.txGain(v / 100).then(() => setGainErr(null), (e) => {
      setGainErr(t("tx.gainFailed", { err: humanError(e) }));
      log(`tx level ${v}% failed: ${e}`);
    });
    log(`tx level ${v}%`);
  };
  const bad = rows.some((r) => r.ok === false);
  const row = (r: Row) => <li key={r.id} className={r.ok === true ? "ok" : r.ok === false ? "bad" : "warn"}>{r.ok === true ? "✔" : r.ok === false ? "✖" : "!"} {r.text}</li>;
  // the ways back that fit this failure
  const cat = d.model > 0;
  const paths: Choice[] = [
    ...((fail === "noPtt" || fail === "notSeen") && cat ? [
      { title: t("wz.test.toPtt"), note: t("wz.test.toPttNote"), onClick: () => goTo("ptt") },
      { title: t("wz.test.toPort"), note: t("wz.test.toPortNote"), onClick: () => goTo("find") },
    ] : []),
    ...(fail === "noPower" || fail === "notSeen" ? [{ title: t("wz.test.toOutput"), note: t("wz.test.toOutputNote"), onClick: () => goTo("hear") }] : []),
  ];
  return (
    <section>
      <h3>{t("wz.test.q")}</h3>
      {phase === "checking" && <p>⏳ {t("wz.test.checking")}</p>}
      {phase !== "checking" && phase !== "onAir" && (
        bad ? (
          <ul className="summary">
            {[...rows].sort((a, b) => Number(a.ok !== false) - Number(b.ok !== false)).map(row)}
          </ul>
        ) : (
          <details className="checks">
            <summary>✔ {t("wz.test.checksOk", { n: rows.length })}</summary>
            <ul className="summary">{rows.map(row)}</ul>
          </details>
        )
      )}

      {phase !== "checking" && (
        <div className={`txlevel${vol === 0 ? " bad" : ""}`}>
          <label htmlFor="wz-txlevel">{t("wz.test.level")}</label>
          <input id="wz-txlevel" type="range" min={0} max={100} value={vol} onChange={(e) => changeVol(Number(e.target.value))} />
          <b>{vol}%</b>
          {vol === 0 && <p>{t("chk.volume.bad")}</p>}
          {gainErr && <p role="alert">{gainErr}</p>}
        </div>
      )}

      {phase === "ready" && (
        bad ? <p className="bad">{t("wz.test.fixFirst")}</p> : (
          <>
            <div className="caution">
              <b>⚠ {t("wz.test.lower")}</b>
              <label className="check"><input type="checkbox" checked={lowered} onChange={(e) => setLowered(e.target.checked)} /> {t("wz.test.lowered")}</label>
            </div>
            <div className="acts"><button type="button" className="btn go" disabled={!lowered || vol === 0} onClick={transmit}>{t("wz.test.go")}</button></div>
          </>
        )
      )}

      {phase === "onAir" && (
        <>
          <div className="onair">
            <b>{t("wz.test.onAir")}</b>
            <button type="button" className="btn stop" onClick={stop}>{t("qso.stop")}</button>
          </div>
          <dl className="meters">
            <dt>{t("txp.power")}</dt><dd>{meters?.powerW != null ? `${meters.powerW.toFixed(0)} W` : t("txp.unknown")}</dd>
            <dt>ALC</dt><dd>{meters?.metersOnRadio ? t("txp.onRadio") : meters?.alc != null ? `${Math.round(meters.alc * 100)}%` : t("txp.unknown")}</dd>
            <dt>SWR</dt><dd>{meters?.metersOnRadio ? t("txp.onRadio") : meters?.swr != null ? meters.swr.toFixed(1) : t("txp.unknown")}</dd>
          </dl>
          {warn && <p className="warn">{t("txp.alc")}</p>}
        </>
      )}

      {phase === "ask" && (
        <>
          <p>{t("wz.test.ask")}</p>
          <div className="acts">
            <button type="button" className="btn plain" onClick={() => answer(false)}>{t("wz.no")}</button>
            <button type="button" className="btn go" onClick={() => answer(true)}>{t("wz.yes")}</button>
          </div>
        </>
      )}

      {phase === "ok" && <p className="ok">✔ {t("wz.test.ok")}</p>}

      {phase === "fail" && fail && (
        fail === "stillOnAir" ? <p className="danger">{t("wz.test.stop.stillOnAir")}</p> : (
          <>
            <div className="problem">
              <b>✖ {t(`wz.test.title.${fail}`)}</b>
              <p>{t(`wz.test.stop.${fail}`, { w: detail })}</p>
              {(fail === "error" || fail === "notSeen") && detail && <p className="muted">{detail}</p>}
            </div>
            {paths.length > 0 && (
              <>
                <p className="explain">{t("wz.test.whatCheck")}</p>
                <Choices label={t("wz.test.whatCheck")} items={paths} />
              </>
            )}
            <div className="acts"><button type="button" className="btn go" onClick={retry}>{t("wz.test.retry")}</button></div>
          </>
        )
      )}
    </section>
  );
}
