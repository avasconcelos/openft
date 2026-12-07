import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useState } from "react";
import * as api from "./api";
import { ask } from "@tauri-apps/plugin-dialog";
import { deviceLabel, usedBy } from "./devices";
import { humanError } from "./errors";
import { t } from "./i18n";
import { copyText, ReportBox } from "./Report";
import { Select, type Opt } from "./Menu";
import { TxTest } from "./TxTest";
import { KITS, kitFor, levelWord, radioFrom, stepsFor, type Draft, type Step } from "./wizard-steps";
import { useInputVolume } from "./input-volume";
import { clearRadioWay } from "./radio-way";

const COMMON_BAUDS = [115200, 38400, 19200, 9600, 4800];
const bauds = (first: number) => [...new Set([first, ...COMMON_BAUDS])];
const log = (line: string) => api.logUi(`wizard ${line}`).catch(() => {});

/** Live levels of sound cards while `ids` is not empty. */
function useMeter(ids: string[]): Record<string, number> {
  const [levels, setLevels] = useState<Record<string, number>>({});
  const key = ids.join("\n");
  useEffect(() => {
    if (!ids.length) return;
    const off = listen<Record<string, number>>("meter", (e) => setLevels(e.payload));
    api.meterStart(ids).catch(() => {});
    return () => { api.meterStop().catch(() => {}); off.then((f) => f()); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return levels;
}

function Meter({ db }: { db: number | undefined }) {
  const word = levelWord(db);
  return (
    <span className={`wzmeter ${word}`}>
      <span className="track"><i style={{ width: `${Math.min(100, ((db ?? 0) / 90) * 100)}%` }} /></span>
      <small>{t(`wz.level.${word}`)}</small>
    </span>
  );
}

/**
 * "New radio": a step-by-step assistant in a modal. Never transmits and
 * never changes the radio's settings. "Set up by hand" leaves for the form.
 */
export function Wizard({ radios, onDone, onManual, onClose }: {
  radios: api.Radio[];
  onDone: (radio: Omit<api.Radio, "id">) => void;
  onManual: () => void; onClose: () => void;
}) {
  const [d, setD] = useState<Draft>({ model: -1, modelName: "", port: "", baud: 19200, input: "", output: "", ptt: "cat", name: "" });
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  // until the model is chosen, count the steps of a radio with CAT
  const steps = stepsFor(d.model === 0 ? 0 : 1);
  const [step, setStep] = useState<Step>("model");
  const at = steps.indexOf(step);
  const [models, setModels] = useState<{ id: number; maker: string; name: string }[]>([]);
  const [inputs, setInputs] = useState<api.Input[]>([]);
  const [outputs, setOutputs] = useState<api.Input[]>([]);
  const [search, setSearch] = useState<"idle" | "busy" | "found" | "none" | "silent">("idle");
  const [found, setFound] = useState<api.Found | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pickCard, setPickCard] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [shown, setShown] = useState<{ text: string; path: string } | null>(null);
  const [passed, setPassed] = useState<boolean | null>(null);
  const [ports, setPorts] = useState<api.Port[]>([]);
  /** A port or speed chosen by hand is being tested. */
  const [testing, setTesting] = useState(false);
  const [inVol, setInVol, volFailed] = useInputVolume(d.input);
  // a list that could not be read is said, not left empty without a word
  const [listErr, setListErr] = useState<string | null>(null);
  const listFailed = (what: string) => (e: unknown) => {
    log(`could not list ${what}: ${e}`);
    setListErr(t("wz.listFailed", { err: humanError(e) }));
  };

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".reportback") && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  useEffect(() => {
    log("opened");
    api.rigModels().then(setModels).catch(listFailed("models"));
    api.listInputs().then(setInputs).catch(listFailed("inputs"));
    api.listOutputs().then(setOutputs).catch(listFailed("outputs"));
    api.rigPorts().then(setPorts).catch(listFailed("ports"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const kit = kitFor(d.model);
  const modelOpts = useMemo((): Opt[] => models.filter((m) => m.id > 2).map((m) => [String(m.id), `${m.maker} ${m.name}`]), [models]);
  const chooseModel = (model: number, name: string) => {
    const k = kitFor(model);
    set({ model, modelName: k?.name ?? name, baud: k?.baud ?? 19200, ptt: model ? (k?.ptt ?? "cat") : "vox", name: d.name || (k?.name ?? name) });
    setSearch("idle"); setFound(null);
    log(`model ${model} ${name}`);
  };

  const find = async () => {
    await clearRadioWay("");
    setSearch("busy"); setErr(null);
    api.rigPorts().then(setPorts).catch(listFailed("ports"));
    const claimed = radios.map((r) => r.input).filter(Boolean);
    try {
      const f = await api.findRadio(d.model, bauds(d.baud), claimed);
      setFound(f);
      setSearch(f.port ? "found" : "none");
      if (f.port) set({ port: f.port, baud: f.baud ?? d.baud, ...(f.input ? { input: f.input } : {}), ...(f.output ? { output: f.output } : {}) });
      log(`find: ${JSON.stringify(f)}`);
    } catch (e) {
      setErr(humanError(e)); setSearch("none");
      log(`find failed: ${String(e)}`);
    }
  };

  // a port or speed changed by hand is tested at once, reading the frequency only
  const tryPort = async (port: string, baud: number) => {
    set({ port, baud });
    if (!port) return;
    await clearRadioWay(port);
    setTesting(true); setErr(null);
    const hz = await api.probePort(d.model, port, baud).catch(() => null);
    setTesting(false);
    log(`port by hand ${port} @ ${baud}: ${hz ?? "no answer"}`);
    if (hz) {
      setFound({ port, baud, freqHz: hz, input: null, output: null, how: null });
      setSearch("found");
    } else setSearch("silent");
  };

  // the cards to show a meter for: the radio's, or all of them while choosing
  const candidates = pickCard || !d.input ? inputs.map((i) => i.id) : [d.input];
  const levels = useMeter(step === "hear" ? candidates : []);
  const chooseCard = (id: string) => {
    const usb = inputs.find((i) => i.id === id)?.usb;
    const out = usb ? outputs.find((o) => o.usb === usb)?.id : undefined;
    set({ input: id, ...(out ? { output: out } : {}) });
    setPickCard(false);
    log(`card ${id} (output ${out ?? "?"})`);
  };

  const canGo =
    step === "model" ? d.model >= 0 :
    step === "find" ? search === "found" :
    step === "hear" ? !!d.input :
    step === "test" ? passed === true :
    true;
  const go = (dir: 1 | -1) => {
    const next = steps[at + dir];
    if (!next) return;
    if (dir === 1) log(`${step} -> ${next}`);
    setStep(next);
  };

  const finish = async () => {
    // devices another radio uses move to this one only if the user agrees
    const taken = ([["rx", d.input], ["tx", d.output], ["cat", d.model ? d.port : ""]] as const)
      .map(([kind, id]) => [kind, usedBy(radios, "", kind, id)] as const)
      .filter(([, by]) => by);
    if (taken.length && !(await ask(t("dev.takeAll", { r: [...new Set(taken.map(([, by]) => by))].join(", ") }), { title: t("dev.takeTitle"), kind: "warning", okLabel: t("dev.takeOk"), cancelLabel: t("set.cancel") }))) return;
    log(`done ${JSON.stringify(radioFrom(d, ""))}`);
    const { id: _id, ...radio } = radioFrom(d, "");
    // the levels set during the assistant become this radio's own
    const level = Number(localStorage.getItem("openft-power"));
    onDone({ ...radio, txLevel: Number.isFinite(level) && localStorage.getItem("openft-power") !== null ? level : null, rxVolume: inVol });
  };
  const copyReport = async () => {
    const summary = `assistant at ${step}: ${JSON.stringify(radioFrom(d, ""))}`;
    try {
      const [text, path] = await api.diagnostics(summary);
      if (await copyText(text)) setReport(t("wz.copied"));
      else { setReport(null); setShown({ text, path }); }
    } catch (e) { setReport(humanError(e)); }
  };

  const freq = found?.freqHz ? (found.freqHz / 1e6).toFixed(3) : "";
  return (
    <div className="wzback" role="dialog" aria-modal="true" aria-label={t("wz.title")}>
      <div className="wizard">
        <header>
          <b>{t("wz.title")}</b>
          <small>{t("wz.step", { n: at + 1, of: steps.length })}</small>
          <button type="button" className="btn plain close" onClick={onClose} aria-label={t("chk.close")}>✕</button>
        </header>
        {listErr && <div className="problem" role="alert"><p>{listErr}</p></div>}

        {step === "model" && (
          <section>
            <h3>{t("wz.model.q")}</h3>
            <p className="caution">⚠ {t("wz.model.onlyOne")}</p>
            <div className="chips">
              {KITS.map((k) => (
                <button type="button" key={k.model} aria-pressed={d.model === k.model} onClick={() => chooseModel(k.model, k.name)}>{k.name}</button>
              ))}
              <button type="button" aria-pressed={d.model === 0} onClick={() => chooseModel(0, "")}>{t("wz.model.noCat")}</button>
            </div>
            <div className="field">{t("wz.model.other")}
              <Select wide search label={t("wz.model.other")} value={d.model > 2 && !kit ? String(d.model) : ""} options={modelOpts}
                placeholder={t("wz.model.pick")} onChange={(v) => { const m = models.find((x) => String(x.id) === v); if (m) chooseModel(m.id, `${m.maker} ${m.name}`); }} />
            </div>
            {d.model >= 0 && <p className="explain">{d.model === 0 ? t("wz.model.noCatText") : t(kit?.intro ?? "kit.generic")}</p>}
          </section>
        )}

        {step === "find" && (
          <section>
            <h3>{t("wz.find.q", { r: d.modelName })}</h3>
            <p className="explain">{t("wz.find.text")}</p>
            {search === "idle" && <button type="button" className="btn go" onClick={find}>{t("wz.find.go")}</button>}
            {search === "busy" && <p>⏳ {t("wz.find.busy", { r: d.modelName })}</p>}
            {search === "found" && !testing && <p className="ok">✔ {t("wz.find.found", { r: d.modelName, f: freq })}</p>}
            {search === "none" && !testing && <p className="bad">✖ {t("wz.find.none")}</p>}
            {search === "silent" && !testing && <p className="bad">✖ {t("wz.find.silent")}</p>}
            {testing && <p>⏳ {t("wz.find.testing")}</p>}
            {err && <p className="muted">{err}</p>}
            {search !== "idle" && search !== "busy" && (
              <div className="portpick">
                <div className="field">{t("cat.port")}
                  <Select wide label={t("cat.port")} value={d.port}
                    options={[...(d.port ? [] : [["", t("wz.find.pick")] as Opt]), ...ports.map((p): Opt => [p.path, deviceLabel(radios, "cat", p.path, p.name)])]}
                    onChange={(p) => tryPort(p, d.baud)} />
                </div>
                <div className="field">{t("cat.baud")}
                  <Select label={t("cat.baud")} value={String(d.baud)} options={[4800, 9600, 19200, 38400, 57600, 115200].map((b): Opt => [String(b), String(b)])}
                    onChange={(b) => tryPort(d.port, Number(b))} />
                </div>
              </div>
            )}
            {(search === "none" || search === "silent") && !testing && (
              <div className="acts">
                <button type="button" className="btn go" onClick={find}>{t("wz.find.again")}</button>
              </div>
            )}
          </section>
        )}

        {step === "hear" && (
          <section>
            {candidates.length > 1 || !d.input ? (
              <>
                <h3>{t("wz.hear.which")}</h3>
                <p className="explain">{t("wz.hear.whichText")}</p>
                <ul className="cards">
                  {inputs.map((i) => (
                    <li key={i.id}>
                      <button type="button" aria-pressed={d.input === i.id} onClick={() => chooseCard(i.id)}>
                        <span>{deviceLabel(radios, "rx", i.id, i.name)}</span>
                        <Meter db={levels[i.id]} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <h3>{t("wz.hear.q")}</h3>
                <p className="explain">{t("wz.hear.text")}</p>
                <div className="field">{t("wz.hear.in")}
                  <Select wide label={t("wz.hear.in")} value={d.input}
                    options={inputs.map((i): Opt => [i.id, deviceLabel(radios, "rx", i.id, i.name)])}
                    onChange={chooseCard} />
                </div>
                <div className="bigmeter"><Meter db={levels[d.input]} /></div>
                {inVol !== null && (
                  <div className="txlevel">
                    <label htmlFor="wz-invol">{t("rx.volume")}</label>
                    <input id="wz-invol" type="range" min={0} max={100} value={Math.min(100, inVol)} onChange={(e) => setInVol(Number(e.target.value))} />
                    <b>{inVol}%</b>
                  </div>
                )}
                {volFailed && <p className="muted" role="alert">{t("rx.volFailed")}</p>}
                {levelWord(levels[d.input]) === "none" && (
                  <p className="muted">{t("wz.hear.help")}</p>
                )}
              </>
            )}
            {/* stays visible once chosen, so the choice can be seen and changed */}
            {d.input && (
              <div className="field">{t("wz.hear.out")}
                <Select wide label={t("wz.hear.out")} value={d.output} placeholder={t("wz.hear.outPick")}
                  options={outputs.map((o): Opt => [o.id, deviceLabel(radios, "tx", o.id, o.name)])}
                  onChange={(output) => set({ output })} />
              </div>
            )}
          </section>
        )}

        {step === "ptt" && (
          <section>
            <h3>{t("wz.ptt.q")}</h3>
            <div className="pttpick" role="radiogroup" aria-label={t("wz.ptt.q")}>
              {(["cat", "vox"] as const).map((p) => (
                <label key={p} className={d.ptt === p ? "on" : ""}>
                  <input type="radio" name="wzptt" checked={d.ptt === p} onChange={() => set({ ptt: p })} />
                  <span>
                    <b>{t(p === "cat" ? "cat.ptt.cat" : "cat.ptt.audio")}</b>
                    {(kit?.ptt ?? "cat") === p && <em>{t("wz.ptt.rec", { r: d.modelName })}</em>}
                    <small>{t(p === "cat" ? "cat.ptt.catHint" : "cat.ptt.audioHint")}</small>
                  </span>
                </label>
              ))}
            </div>
          </section>
        )}

        {step === "test" && <TxTest d={d} onPassed={setPassed} goTo={(s) => { setPassed(null); setStep(s); }} />}

        {step === "done" && (
          <section>
            <h3>{t("wz.done.q")}</h3>
            <label>{t("wz.done.name")}<input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={d.modelName} /></label>
            <ul className="summary">
              {d.model > 0 && <li className="ok">✔ {t("wz.done.cat", { f: freq })}</li>}
              <li className="ok">✔ {t("wz.done.hear")}</li>
              <li className={d.output ? "ok" : "warn"}>{d.output ? "✔" : "!"} {t(d.output ? "wz.done.out" : "wz.done.noOut")}</li>
              {passed && <li className="ok">✔ {t("wz.done.tx")}</li>}
            </ul>
          </section>
        )}

        <footer>
          <button type="button" className="btn plain link" onClick={onManual}>{t("wz.manual")}</button>
          {/* in every step: when something gets stuck, the report can still go to whoever helps */}
          <button type="button" className="btn plain link" onClick={copyReport}>{t("wz.report")}</button>
          {report && <small className="muted">{report}</small>}
          <span />
          {at > 0 && <button type="button" className="btn plain" onClick={() => go(-1)}>{t("wz.back")}</button>}
          {step === "done"
            ? <button type="button" className="btn go" onClick={finish} disabled={!d.name.trim()}>{t("wz.finish")}</button>
            : <button type="button" className="btn go" onClick={() => go(1)} disabled={!canGo}>{t("wz.next")}</button>}
        </footer>
        {shown && <ReportBox text={shown.text} path={shown.path} onClose={() => setShown(null)} />}
      </div>
    </div>
  );
}
