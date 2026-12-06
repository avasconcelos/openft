import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useState } from "react";
import * as api from "./api";
import { withNames } from "./devices";
import { humanError } from "./errors";
import { t } from "./i18n";
import { Select, type Opt } from "./Menu";
import { KITS, kitFor, levelWord, radioFrom, stepsFor, type Draft, type Step } from "./wizard";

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
export function Wizard({ radios, names, onDone, onManual, onClose }: {
  radios: api.Radio[]; names: api.DeviceName[];
  onDone: (radio: Omit<api.Radio, "id">, names: api.DeviceName[]) => void;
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
  const [ports, setPorts] = useState<api.Port[]>([]);
  const [search, setSearch] = useState<"idle" | "busy" | "found" | "wrong" | "none">("idle");
  const [found, setFound] = useState<api.Found | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [heard, setHeard] = useState<boolean | null>(null);
  const [pickCard, setPickCard] = useState(false);
  const [report, setReport] = useState<string | null>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  useEffect(() => {
    log("opened");
    api.rigModels().then(setModels).catch(() => {});
    api.listInputs().then(setInputs).catch(() => {});
    api.listOutputs().then(setOutputs).catch(() => {});
    api.rigPorts().then(setPorts).catch(() => {});
  }, []);

  const kit = kitFor(d.model);
  const modelOpts = useMemo((): Opt[] => models.filter((m) => m.id > 2).map((m) => [String(m.id), `${m.maker} ${m.name}`]), [models]);
  const chooseModel = (model: number, name: string) => {
    const k = kitFor(model);
    set({ model, modelName: k?.name ?? name, baud: k?.baud ?? 19200, ptt: model ? (k?.ptt ?? "cat") : "vox", name: d.name || (k?.name ?? name) });
    setSearch("idle"); setFound(null);
    log(`model ${model} ${name}`);
  };

  const find = async () => {
    setSearch("busy"); setErr(null);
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

  // the cards to show a meter for: the radio's, or all of them while choosing
  const candidates = pickCard || !d.input ? inputs.map((i) => i.id) : [d.input];
  const levels = useMeter(step === "hear" ? candidates : []);
  const chooseCard = (id: string) => {
    const usb = inputs.find((i) => i.id === id)?.usb;
    const out = usb ? outputs.find((o) => o.usb === usb)?.id : undefined;
    set({ input: id, ...(out ? { output: out } : {}) });
    setPickCard(false); setHeard(null);
    log(`card ${id} (output ${out ?? "?"})`);
  };

  const canGo =
    step === "model" ? d.model >= 0 :
    step === "find" ? search === "found" :
    step === "hear" ? heard === true && !!d.input :
    true;
  const go = (dir: 1 | -1) => {
    const next = steps[at + dir];
    if (!next) return;
    if (dir === 1) log(`${step} -> ${next}`);
    setStep(next);
  };

  const finish = () => {
    const usbOf = (list: { id?: string; path?: string; usb: string | null }[], id: string) =>
      list.find((x) => (x.id ?? x.path) === id)?.usb ?? null;
    const named = withNames(names, d.name.trim(), {
      rx: usbOf(inputs, d.input), tx: usbOf(outputs, d.output), cat: d.model ? usbOf(ports, d.port) : null,
    });
    log(`done ${JSON.stringify(radioFrom(d, ""))}`);
    const { id: _id, ...radio } = radioFrom(d, "");
    onDone(radio, named);
  };
  const copyReport = async () => {
    const summary = `assistant: ${JSON.stringify(radioFrom(d, ""))} heard=${heard}`;
    try {
      const [text] = await api.diagnostics(summary);
      const ok = await navigator.clipboard.writeText(text).then(() => true, () => false);
      setReport(ok ? t("wz.copied") : t("wz.notCopied"));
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

        {step === "model" && (
          <section>
            <h3>{t("wz.model.q")}</h3>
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
            {search === "found" && <p className="ok">✔ {t("wz.find.found", { r: d.modelName, f: freq })}</p>}
            {search === "found" && (
              <div className="acts">
                <button type="button" className="btn plain" onClick={() => { setSearch("wrong"); log("find: not this one"); }}>{t("wz.find.notIt")}</button>
              </div>
            )}
            {(search === "none" || search === "wrong") && (
              <>
                <p className="bad">✖ {search === "wrong" ? t("wz.find.wrong") : t("wz.find.none")}</p>
                {err && <p className="muted">{err}</p>}
                <div className="acts">
                  <button type="button" className="btn plain" onClick={onManual}>{t("wz.manual")}</button>
                  <button type="button" className="btn go" onClick={find}>{t("wz.find.again")}</button>
                </div>
              </>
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
                        <span>{names.find((n) => n.kind === "rx" && n.usb === i.usb)?.name ?? i.name}</span>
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
                <div className="bigmeter"><Meter db={levels[d.input]} /></div>
                {heard === null && (
                  <div className="acts">
                    <button type="button" className="btn plain" onClick={() => { setHeard(false); log("hear: no"); }}>{t("wz.no")}</button>
                    <button type="button" className="btn go" onClick={() => { setHeard(true); log(`hear: yes (${levels[d.input]?.toFixed(0)} dB)`); }}>{t("wz.yes")}</button>
                  </div>
                )}
                {heard === true && <p className="ok">✔ {t("wz.hear.ok")}</p>}
                {heard === false && (
                  <>
                    <p className="bad">{t("wz.hear.help")}</p>
                    <div className="acts">
                      <button type="button" className="btn plain" onClick={() => setPickCard(true)}>{t("wz.hear.other")}</button>
                      <button type="button" className="btn go" onClick={() => setHeard(null)}>{t("wz.hear.retry")}</button>
                    </div>
                  </>
                )}
              </>
            )}
            {d.input && !d.output && (
              <div className="field">{t("wz.hear.out")}
                <Select wide label={t("wz.hear.out")} value={d.output} placeholder={t("wz.hear.outPick")}
                  options={outputs.map((o): Opt => [o.id, names.find((n) => n.kind === "tx" && n.usb === o.usb)?.name ?? o.name])}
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

        {step === "done" && (
          <section>
            <h3>{t("wz.done.q")}</h3>
            <label>{t("wz.done.name")}<input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={d.modelName} /></label>
            <ul className="summary">
              {d.model > 0 && <li className="ok">✔ {t("wz.done.cat", { f: freq })}</li>}
              <li className="ok">✔ {t("wz.done.hear")}</li>
              <li className={d.output ? "ok" : "warn"}>{d.output ? "✔" : "!"} {t(d.output ? "wz.done.out" : "wz.done.noOut")}</li>
            </ul>
            {d.name.trim() && <p className="explain">{t("wz.done.names", { r: d.name.trim() })}</p>}
            <div className="acts">
              <button type="button" className="btn plain" onClick={copyReport}>{t("wz.report")}</button>
              {report && <small>{report}</small>}
            </div>
          </section>
        )}

        <footer>
          <button type="button" className="btn plain link" onClick={onManual}>{t("wz.manual")}</button>
          <span />
          {at > 0 && <button type="button" className="btn plain" onClick={() => go(-1)}>{t("wz.back")}</button>}
          {step === "done"
            ? <button type="button" className="btn go" onClick={finish} disabled={!d.name.trim()}>{t("wz.finish")}</button>
            : <button type="button" className="btn go" onClick={() => go(1)} disabled={!canGo}>{t("wz.next")}</button>}
        </footer>
      </div>
    </div>
  );
}
