import { LIST_MAX_CHOICES } from "./history";
import { useEffect, useRef, useState } from "react";
import * as api from "./api";
import { ask } from "@tauri-apps/plugin-dialog";
import { deviceLabel, takeOver, usedBy } from "./devices";
import { Wizard } from "./Wizard";
import { copyText, ReportBox } from "./Report";
import { LANGS, t, type Key, type Lang } from "./i18n";
import type { CqPolicy } from "./qso";
import { Menu, Select, type Opt } from "./Menu";
import { NO_RIG, RigFields } from "./Rig";
import { PALETTES } from "./waterfall-math";
import { hideTip, showText } from "./Tip";
import type { QueueMode } from "./answer-queue";
import { WorkedLabel } from "./WorkedLabel";
import { applyTextSize, applyTheme } from "./look";
import { indexLog, workedState, workedTip, type WorkedScope } from "./worked";
import { countryName } from "./country";
import { humanError } from "./errors";
import { fromWsjtx, type WsjtxFound } from "./wsjtx";
import { cyclesTime, LISTEN_CHOICES, QUEUE_KEEP_CHOICES, RESEND_CHOICES, WATCHDOG_CHOICES } from "./cycles";

/** Interface preferences, kept in the browser storage. */
export interface Prefs {
  lang: Lang;
  theme: string;
  colors: string;
  advanced: boolean;
  /** Ask before each finished contact goes into the log. */
  confirmQso: boolean;
  /** After our RR73: their cycles to listen to (0: done at once), and how many times to send it again. */
  listenAfterRr73: number;
  resendRr73: number;
  /** TX stops by itself after this many cycles with no click. */
  watchdogCycles: number;
  /** A caller not heard again for this many cycles leaves the answer queue. */
  queueKeepCycles: number;
  policy: CqPolicy;
  holdTx: boolean;
  worked: WorkedScope;
  /** RX and TX drawers open when openft starts (the default). */
  drawersOpen: boolean;
  /** Messages kept in the band list. */
  listMax: number;
  /** Stations that call while we are busy: ignored, offered one click at a time, or answered by themselves. */
  queue: QueueMode;
  /** The log's mark (new country…) on the whole row, with its name, not only a stripe. */
  wholeRow: boolean;
  /** Text size, in percent (TEXT_SIZES). */
  textSize: number;
  /** During a contact or while on the air, clicks on the screen are turned down (the default). */
  lockScreen: boolean;
}

/** Text sizes offered, in percent. */
export const TEXT_SIZES: [number, Key][] = [[100, "set.textSize.normal"], [115, "set.textSize.large"], [130, "set.textSize.larger"]];

export type Tab = "station" | "radios" | "operation" | "programs" | "look";
const TABS: [Tab, Key][] = [["station", "set.tab.station"], ["radios", "set.tab.radios"], ["operation", "set.tab.operation"], ["programs", "set.tab.programs"], ["look", "set.tab.look"]];

const DARK_THEMES: Opt[] = [
  ["darcula", "Darcula"], ["onedark", "One Dark (Atom)"], ["dracula", "Dracula"], ["monokai", "Monokai"],
  ["nord", "Nord"], ["gruvbox", "Gruvbox"], ["tokyonight", "Tokyo Night"], ["catppuccin", "Catppuccin Mocha"],
  ["solarized", "Solarized Dark"], ["nightowl", "Night Owl"], ["material", "Material Ocean"], ["palenight", "Palenight"],
  ["ayudark", "Ayu Dark"], ["ayumirage", "Ayu Mirage"], ["cobalt2", "Cobalt2"], ["shadesofpurple", "Shades of Purple"],
  ["synthwave", "SynthWave '84"], ["andromeda", "Andromeda"], ["rosepine", "Rosé Pine"], ["everforest", "Everforest Dark"],
  ["kanagawa", "Kanagawa"], ["horizon", "Horizon"], ["moonlight", "Moonlight"], ["githubdark", "GitHub Dark"],
  ["monokaipro", "Monokai Pro"],
];
const LIGHT_THEMES: Opt[] = [
  ["solarlight", "Solarized Light"], ["github", "GitHub Light"], ["onelight", "One Light (Atom)"], ["latte", "Catppuccin Latte"],
  ["ayulight", "Ayu Light"], ["rosepinedawn", "Rosé Pine Dawn"],
];
/** The themes, dark ones first, each kind under its heading. */
const themeOptions = (): Opt[] => [{ group: t("set.theme.dark") }, ...DARK_THEMES, { group: t("set.theme.light") }, ...LIGHT_THEMES];

/** Programs offered when adding one, with the port they usually listen on. */
const PROGRAMS: [name: string, port: number][] = [["GridTracker", 2237], ["CQRLOG", 2238], ["JTAlert", 2239], ["", 2240]];

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const radioName = (r: api.Radio, i: number) => r.name.trim() || t("radio.unnamed", { n: i + 1 });
/** A radio ready to listen: it has RX audio. */
export const usable = (s: api.Settings) => s.radios.some((r) => r.id === s.active && r.input);

/** What PSK Reporter is doing, in one line. */
export function pskText(psk: api.PskStatus | null, s: Pick<api.Settings, "callsign" | "grid">): string {
  if (!s.callsign.trim() || s.grid.trim().length < 4) return t("set.psk.need");
  if (!psk) return t("set.psk.waiting");
  return t("set.psk.sent", { n: psk.sent, min: Math.max(0, Math.round((Date.now() - psk.lastMs) / 60000)) });
}

/** The PSK Reporter value for the status list: how many stations went out. */
export function pskValue(psk: api.PskStatus | null, s: Pick<api.Settings, "callsign" | "grid">): string {
  if (!s.callsign.trim() || s.grid.trim().length < 4) return t("hl.psk.need");
  return psk ? t("hl.psk.sent", { n: psk.sent }) : t("hl.psk.wait");
}

export const NO_OMLOG: api.OmlogSettings = { enabled: false, url: "", key: "" };
/** A development build talks to an om-logger on this computer unless told otherwise, so tests never reach the real one. */
const DEV_OMLOG = "http://localhost:8080/api";
const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url.trim());

/** The om-logger line, its short value for the status list, and how its light shows. */
export function omlogText(st: api.OmlogStatus | null, cfg: api.OmlogSettings): { text: string; value: string; state: "ok" | "wait" | "warn" | "bad" } {
  if (!cfg.url.trim() || !cfg.key.trim()) return { text: t("set.om.need"), value: t("hl.om.need"), state: "warn" };
  if (st?.problem === "keyRefused" || st?.problem === "badAddress") return { text: t(`set.om.${st.problem}`), value: t("hl.om.problem"), state: "bad" };
  if (st?.problem) return { text: t(`set.om.${st.problem}`, { detail: st.detail }), value: t("hl.om.problem"), state: "warn" };
  if (!st?.online) return { text: t("set.om.connecting"), value: t("hl.om.wait"), state: "wait" };
  const text = t("set.om.online", { n: st.sent }) + (st.pending ? " " + t("set.om.pending", { n: st.pending }) : "");
  return { text, value: t("hl.om.sent", { n: st.sent }), state: "ok" };
}

interface Props {
  /** Last PSK Reporter send, if any. */
  psk: api.PskStatus | null;
  /** om-logger's link, as last heard. */
  omlog: api.OmlogStatus | null;
  initial: api.Settings;
  prefs: Prefs;
  tab: Tab;
  /** First run: no way back, just "Start listening". */
  firstRun: boolean;
  onSave: (s: api.Settings, p: Prefs) => Promise<void>;
  /** Saves at once without closing (a radio made by the assistant). */
  onKeep: (s: api.Settings) => Promise<void>;
  onCancel: () => void;
}

export function SettingsScreen({ psk, omlog, initial, prefs: initialPrefs, tab: startTab, firstRun, onSave, onKeep, onCancel }: Props) {
  const [s, setS] = useState<api.Settings>(() =>
    initial.radios.length ? initial : { ...initial, share: initial.share ?? { targets: [], acceptReplies: false }, psk: initial.psk ?? { enabled: true } });
  // what is saved, to tell whether closing would lose changes
  const [base, setBase] = useState(() => s);
  const om = s.omlog ?? NO_OMLOG;
  const [diag, setDiag] = useState<string | null>(null);
  const [shown, setShown] = useState<{ text: string; path: string } | null>(null);
  const copyDiag = async () => {
    setDiag(t("set.diagWorking"));
    try {
      const [text, path] = await api.diagnostics(`${navigator.userAgent} ${window.screen.width}x${window.screen.height}`);
      if (await copyText(text)) setDiag(t("set.diagCopied", { path }));
      else { setDiag(null); setShown({ text, path }); }
    } catch (e) {
      setDiag(humanError(e));
    }
  };
  const [ingestion, setIngestion] = useState<api.IngestionFound | null>(null);
  const takeIngestion = (f: api.IngestionFound) => setS({
    ...s,
    callsign: s.callsign.trim() || f.callsign,
    grid: s.grid.trim() || f.grid,
    omlog: { enabled: true, url: f.url, key: f.key },
  });
  const setOm = (patch: Partial<api.OmlogSettings>) => setS({ ...s, omlog: { ...om, ...patch } });
  const [prefs, setPrefs] = useState(initialPrefs);
  // theme and text size show at once; the main screen puts back the saved ones when this closes
  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);
  useEffect(() => applyTextSize(prefs.textSize), [prefs.textSize]);
  const changed = JSON.stringify(s) !== JSON.stringify(base) || JSON.stringify(prefs) !== JSON.stringify(initialPrefs);
  const close = async () => {
    if (changed && !(await ask(t("set.discard"), { title: t("set.title"), kind: "warning", okLabel: t("set.discardOk"), cancelLabel: t("set.keepEditing") }))) return;
    onCancel();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  const [tab, setTab] = useState<Tab>(startTab);
  const [editing, setEditing] = useState(s.active || s.radios[0]?.id);
  const [inputs, setInputs] = useState<api.Input[] | null>(null);
  const [outputs, setOutputs] = useState<api.Input[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wsjtx, setWsjtx] = useState<WsjtxFound | null>(null);
  /** The WSJT-X offer: shown, used (copied), or put aside. */
  const [offer, setOffer] = useState<"open" | "used" | "closed">("open");

  useEffect(() => {
    api.listInputs().then(setInputs).catch((e) => setError(humanError(e)));
    api.listOutputs().then(setOutputs).catch((e) => setError(humanError(e)));
    api.findOmIngestion().then(setIngestion).catch(() => {});
    api.findWsjtx().then((w) => setWsjtx(w && (w.callsign || w.rigModel) ? w : null)).catch(() => {});
    // Escape inside the "new radio" assistant closes only the assistant
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !firstRun && !document.querySelector(".wzback, .reportback") && closeRef.current();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const radio = s.radios.find((r) => r.id === editing) ?? s.radios[0];
  const setRadio = (patch: Partial<api.Radio>) => setS({ ...s, radios: s.radios.map((r) => (r.id === radio.id ? { ...r, ...patch } : r)) });
  /** A device as the lists show it: its own name, and the radio using it in brackets. */
  const device = (kind: api.DeviceKind, id: string, sysName: string): [string] => [deviceLabel(s.radios, kind, id, sysName)];
  /** Picks a device for this radio; one another radio uses is taken from it only if the user agrees. */
  const pick = async (kind: api.DeviceKind, id: string, rest?: Partial<api.Radio>) => {
    const by = usedBy(s.radios, radio.id, kind, id);
    if (by && !(await ask(t(kind === "cat" ? "dev.takePort" : "dev.takeCard", { r: by }), { title: t("dev.takeTitle"), kind: "warning", okLabel: t("dev.takeOk"), cancelLabel: t("set.cancel") }))) return;
    const radios = takeOver(s.radios, radio.id, kind, id);
    setS({ ...s, radios: rest ? radios.map((r) => (r.id === radio.id ? { ...r, ...rest, rig: { ...(rest.rig ?? r.rig), port: r.rig.port } } : r)) : radios });
  };
  const add = (from?: api.Radio) => {
    const id = newId();
    const r: api.Radio = from ? { ...from, id, name: t("set.radio.copy", { name: radioName(from, s.radios.indexOf(from)) }) } : { id, name: "", input: "", output: "", rig: NO_RIG };
    setS({ ...s, radios: [...s.radios, r], active: s.active || id });
    setEditing(id);
  };
  const [wizard, setWizard] = useState(false);
  const fromWizard = (r: Omit<api.Radio, "id">) => {
    const id = newId();
    // the assistant already asked before taking a device from another radio
    let radios = [...s.radios, { ...r, id }];
    radios = takeOver(radios, id, "rx", r.input);
    radios = takeOver(radios, id, "tx", r.output);
    if (r.rig.port) radios = takeOver(radios, id, "cat", r.rig.port);
    setS({ ...s, radios, active: s.active || id });
    setEditing(id);
    setWizard(false);
    // saved at once: closing Settings must not lose what the assistant made
    if (!firstRun) {
      let kept = [...base.radios, { ...r, id }];
      kept = takeOver(kept, id, "rx", r.input);
      kept = takeOver(kept, id, "tx", r.output);
      if (r.rig.port) kept = takeOver(kept, id, "cat", r.rig.port);
      const next = { ...base, radios: kept, active: base.active || id };
      setBase(next);
      onKeep(next).catch((e) => setError(humanError(e)));
    }
  };
  const remove = () => {
    const rest = s.radios.filter((r) => r.id !== radio.id);
    setS({ ...s, radios: rest, active: s.active === radio.id ? rest[0]?.id ?? "" : s.active });
    setEditing(rest[0]?.id);
  };

  const setShare = (share: api.ShareSettings) => setS({ ...s, share });
  const setTarget = (id: string, patch: Partial<api.Target>) =>
    setShare({ ...s.share, targets: s.share.targets.map((g) => (g.id === id ? { ...g, ...patch } : g)) });
  const addTarget = (name: string, port: number) => {
    // the first free port from the program's usual one
    const used = new Set(s.share.targets.map((g) => g.port));
    while (used.has(port)) port++;
    setShare({ ...s.share, targets: [...s.share.targets, { id: newId(), name, host: "127.0.0.1", port, on: true }] });
  };

  const call = s.callsign.trim();
  const ready = !!call && usable(s);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // the button is always there: it says what is missing and opens where to fill it in
    if (!ready) {
      setTab(!call ? "station" : "radios");
      return setError(!call ? t("set.needCall") : s.radios.length ? t("set.needRadio") : t("set.needAnyRadio"));
    }
    try {
      await onSave({ ...s, callsign: call.toUpperCase(), grid: s.grid.trim().toUpperCase() }, prefs);
    } catch (err) {
      setError(humanError(err));
    }
  };

  return (
    <div className="setback">
    <form className="settings" onSubmit={submit} role="dialog" aria-modal="true" aria-label={t("set.title")}>
      <header>
        <h2>{firstRun ? t("set.welcome") : t("set.title")}</h2>
        <div className="spacer" />
        {!firstRun && <button type="button" className="btn plain close" aria-label={t("set.close")} title={t("set.close")} onClick={close}>✕</button>}
      </header>
      <div className="body">
        <nav>
          {TABS.map(([id, key]) => <button type="button" key={id} aria-current={tab === id} onClick={() => setTab(id)}>{t(key)}</button>)}
        </nav>
        <div className="content">
          {tab === "station" && (
            <section>
              {wsjtx && (firstRun ? offer !== "closed" : true) && (
                <div className="wsjtx-offer">
                  {offer === "used" ? <span>{t("set.wsjtx.used")}</span> : (
                    <>
                      <div>
                        <b>{firstRun ? t("set.wsjtx.found") : t("set.wsjtx.copyTitle")}</b>
                        <small className="mono">{[wsjtx.callsign, wsjtx.grid, wsjtx.rig && (wsjtx.port ? t("set.wsjtx.on", { rig: wsjtx.rig, port: wsjtx.port }) : wsjtx.rig)].filter(Boolean).join(" · ")}</small>
                      </div>
                      <div className="acts">
                        {firstRun && <button type="button" className="btn plain" onClick={() => setOffer("closed")}>{t("set.wsjtx.no")}</button>}
                        <button type="button" className="btn go" onClick={() => { setS(fromWsjtx(s, wsjtx, inputs ?? [], outputs ?? [])); setOffer("used"); }}>{firstRun ? t("set.wsjtx.use") : t("set.wsjtx.copy")}</button>
                      </div>
                    </>
                  )}
                </div>
              )}
              <label>{t("set.call")}<input className="mono" value={s.callsign} onChange={(e) => setS({ ...s, callsign: e.target.value })} placeholder="PY2ABC" required autoFocus /><small>{t("set.callHint")}</small></label>
              <label>{t("set.grid")}<input className="mono" value={s.grid} onChange={(e) => setS({ ...s, grid: e.target.value })} placeholder="GG66" pattern="[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?" title={t("set.gridHint")} /><small>{t("set.gridHint")}</small></label>
            </section>
          )}
          {tab === "radios" && !radio && (
            <section>
              {wizard && (
                <Wizard radios={s.radios} onDone={fromWizard}
                  onManual={() => { setWizard(false); add(); }} onClose={() => setWizard(false)} />
              )}
              <p className="muted">{t("set.radio.none")}</p>
              <div className="row-acts">
                <button type="button" className="btn go" onClick={() => setWizard(true)}>{t("set.radio.add")}</button>
                <button type="button" className="btn plain" onClick={() => add()}>{t("wz.manual")}</button>
              </div>
            </section>
          )}
          {tab === "radios" && radio && (
            <section>
              {wizard && (
                <Wizard radios={s.radios} onDone={fromWizard}
                  onManual={() => { setWizard(false); add(); }} onClose={() => setWizard(false)} />
              )}
              <div className="radios">
                {s.radios.map((r, i) => (
                  <button type="button" key={r.id} aria-pressed={r.id === radio.id} onClick={() => setEditing(r.id)}>
                    {radioName(r, i)}{r.id === s.active && <small> · {t("set.radio.inUse")}</small>}
                  </button>
                ))}
                <button type="button" className="add" onClick={() => setWizard(true)}>+ {t("set.radio.add")}</button>
              </div>
              <label>{t("set.radio.name")}<input value={radio.name} onChange={(e) => setRadio({ name: e.target.value })} placeholder={t("set.radio.namePh")} /></label>
              <div className="field">{t("set.radio.rx")}
                <Select wide label={t("set.radio.rx")} value={radio.input} onChange={(input) => pick("rx", input)}
                  placeholder={inputs === null ? t("set.radio.searching") : ""} options={(inputs ?? []).map((d) => [d.id, ...device("rx", d.id, d.name)])} />
              </div>
              <div className="field">{t("set.radio.tx")}
                <Select wide label={t("set.radio.tx")} value={radio.output} onChange={(output) => (output ? pick("tx", output) : setRadio({ output }))}
                  options={[["", outputs === null ? t("set.radio.searching") : t("set.radio.noTx")], ...(outputs ?? []).map((d): [string, string] => [d.id, ...device("tx", d.id, d.name)])]} />
              </div>
              <RigFields value={radio.rig} onChange={(rig) => (rig.port && rig.port !== radio.rig.port ? pick("cat", rig.port, { rig }) : setRadio({ rig }))}
                label={(p) => device("cat", p.path, p.name)} />
              <div className="row-acts">
                <button type="button" className="btn plain" onClick={() => add(radio)}>{t("set.radio.duplicate")}</button>
                <button type="button" className="btn plain" onClick={remove}>{t("set.radio.delete")}</button>
              </div>
            </section>
          )}
          {tab === "operation" && (
            <section>
              <label className="check"><input type="checkbox" checked={prefs.confirmQso} onChange={(e) => setPrefs({ ...prefs, confirmQso: e.target.checked })} /> {t("set.confirmQso")}</label>
              <small>{t("set.confirmQsoHint")}</small>
              <div className="field">{t("set.afterRr73")}
                <div className="cycles">
                  <span>{t("set.listen")}</span>
                  <Select label={t("set.listen")} value={String(prefs.listenAfterRr73)} onChange={(v) => setPrefs({ ...prefs, listenAfterRr73: Number(v) })}
                    options={LISTEN_CHOICES.map((n) => [String(n), String(n)])} />
                  <span>{t("set.cycles")}</span>
                </div>
                <small>{prefs.listenAfterRr73 === 0 ? t("set.listenHint0") : t("set.listenHint")}</small>
                {prefs.listenAfterRr73 > 0 && (
                  <>
                    <div className="cycles">
                      <span>{t("set.resend")}</span>
                      <Select label={t("set.resend")} value={String(prefs.resendRr73)} onChange={(v) => setPrefs({ ...prefs, resendRr73: Number(v) })}
                        options={RESEND_CHOICES.map((n) => [String(n), String(n)])} />
                      <span>{t("set.times")}</span>
                    </div>
                    <small>{t("set.resendHint")}</small>
                  </>
                )}
              </div>
              <div className="field">
                <div className="cycles">
                  <span>{t("set.watchdog")}</span>
                  <Select label={t("set.watchdog")} value={String(prefs.watchdogCycles)} onChange={(v) => setPrefs({ ...prefs, watchdogCycles: Number(v) })}
                    options={WATCHDOG_CHOICES.map((n) => [String(n), String(n)])} />
                  <span>{t("set.watchdogUnit")}</span>
                </div>
                <small>{t("set.cyclesTime", cyclesTime(prefs.watchdogCycles, prefs.lang))} {t("set.watchdogHint")}</small>
              </div>
              <div className="field">{t("set.policy")}
                <Select wide label={t("set.policy")} value={prefs.policy} onChange={(v) => setPrefs({ ...prefs, policy: v as CqPolicy })}
                  options={[["strongest", t("set.policy.strongest")], ["farthest", t("set.policy.farthest")], ["manual", t("set.policy.manual")]]} />
              </div>
              <div className="field">{t("set.worked")}
                <div className="seg" role="group" aria-label={t("set.worked")}>
                  <button type="button" aria-pressed={prefs.worked === "any"} onClick={() => setPrefs({ ...prefs, worked: "any" })}>{t("set.worked.any")}</button>
                  <button type="button" aria-pressed={prefs.worked === "band"} onClick={() => setPrefs({ ...prefs, worked: "band" })}>{t("set.worked.band")}</button>
                </div>
                <WorkedPreview scope={prefs.worked} whole={prefs.wholeRow} />
                <small>{t("set.worked.hint")}</small>
              </div>
              <label className="check"><input type="checkbox" checked={prefs.wholeRow} onChange={(e) => setPrefs({ ...prefs, wholeRow: e.target.checked })} /> {t("set.wholeRow")}</label>
              <small>{t("set.wholeRowHint")}</small>
              <div className="field">{t("set.queue")}
                <div className="seg" role="group" aria-label={t("set.queue")}>
                  {(["off", "click", "auto"] as const).map((m) => <button key={m} type="button" aria-pressed={prefs.queue === m} onClick={() => setPrefs({ ...prefs, queue: m })}>{t(`set.queue.${m}`)}</button>)}
                </div>
                <small>{t(`set.queueHint.${prefs.queue}`)}</small>
                {prefs.queue !== "off" && (
                  <>
                    <div className="cycles">
                      <span>{t("set.queueKeep")}</span>
                      <Select label={t("set.queueKeep")} value={String(prefs.queueKeepCycles)} onChange={(v) => setPrefs({ ...prefs, queueKeepCycles: Number(v) })}
                        options={QUEUE_KEEP_CHOICES.map((n) => [String(n), String(n)])} />
                      <span>{t("set.cycles")}</span>
                    </div>
                    <small>{t("set.cyclesTime", cyclesTime(prefs.queueKeepCycles, prefs.lang))}</small>
                  </>
                )}
              </div>
              <label className="check"><input type="checkbox" checked={prefs.lockScreen} onChange={(e) => setPrefs({ ...prefs, lockScreen: e.target.checked })} /> {t("set.lockScreen")}</label>
              <small>{t("set.lockScreenHint")}</small>
              <label className="check"><input type="checkbox" checked={prefs.holdTx} onChange={(e) => setPrefs({ ...prefs, holdTx: e.target.checked })} /> {t("set.hold")}</label>
              <small>{t("set.holdHint")}</small>
            </section>
          )}
          {tab === "programs" && (
            <section>
              <p className="intro">{t("set.prog.intro")}</p>
              <div className="targets">
                {s.share.targets.length === 0 && <div className="none">{t("set.prog.none")}</div>}
                {s.share.targets.map((g) => (
                  <div key={g.id} className="target">
                    <input type="checkbox" checked={g.on} aria-label={t("set.prog.on")} title={t("set.prog.on")} onChange={(e) => setTarget(g.id, { on: e.target.checked })} />
                    <input className="name" value={g.name} aria-label={t("set.prog.name")} placeholder={t("set.prog.name")} onChange={(e) => setTarget(g.id, { name: e.target.value })} />
                    <input className="mono host" value={g.host} aria-label={t("set.prog.host")} placeholder="127.0.0.1" onChange={(e) => setTarget(g.id, { host: e.target.value.trim() })} />
                    <span className="colon">:</span>
                    <input className="mono port" value={g.port || ""} inputMode="numeric" aria-label={t("set.prog.port")} placeholder="2237" onChange={(e) => setTarget(g.id, { port: Math.min(65535, Number(e.target.value.replace(/\D/g, "")) || 0) })} />
                    <button type="button" className="icon del" aria-label={t("set.prog.remove")} data-tip={t("set.prog.remove")} onClick={() => setShare({ ...s.share, targets: s.share.targets.filter((x) => x.id !== g.id) })}>✕</button>
                  </div>
                ))}
              </div>
              <Menu align="left" className="btn plain add" label={`+ ${t("set.prog.add")}`}
                items={PROGRAMS.map(([name, port]): [string, () => void] => [name || t("set.prog.other"), () => addTarget(name, port)])} />
              <small>{t("set.prog.portHint")}</small>
              <label className="check"><input type="checkbox" checked={s.share.acceptReplies} onChange={(e) => setShare({ ...s.share, acceptReplies: e.target.checked })} /> {t("set.prog.accept")}</label>
              <small>{t("set.prog.acceptHint")}</small>
              <div className="psk-box">
                <h3>PSK Reporter</h3>
                <label className="check"><input type="checkbox" checked={s.psk.enabled} onChange={(e) => setS({ ...s, psk: { enabled: e.target.checked } })} /> {t("set.psk.on")}</label>
                <small>{t("set.psk.hint")}</small>
                {s.psk.enabled && <small className="psk-state">{pskText(psk, s)}</small>}
              </div>
              <div className="psk-box om-box">
                <h3>om-logger</h3>
                {!import.meta.env.DEV && ingestion && (om.url !== ingestion.url || om.key !== ingestion.key) && (
                  <div className="wsjtx-offer">
                    <div>
                      <b>{t("set.om.found")}</b>
                      <small className="mono">{ingestion.url}</small>
                    </div>
                    <div className="acts">
                      <button type="button" className="btn go" onClick={() => takeIngestion(ingestion)}>{t("set.om.use")}</button>
                    </div>
                  </div>
                )}
                <label className="check"><input type="checkbox" checked={om.enabled} onChange={(e) => setOm({ enabled: e.target.checked, url: om.url || (import.meta.env.DEV ? DEV_OMLOG : "") })} /> {t("set.om.on")}</label>
                {import.meta.env.DEV && <small className={isLocal(om.url) || !om.url ? "" : "warn"}>{t("set.om.dev", { url: DEV_OMLOG })}{om.url && !isLocal(om.url) ? ` ${t("set.om.devFar")}` : ""}</small>}
                {om.enabled && <>
                  <label className="field">{t("set.om.url")}
                    <input className="mono" value={om.url} placeholder="https://…/api" spellCheck={false} onChange={(e) => setOm({ url: e.target.value.trim() })} />
                  </label>
                  <label className="field">{t("set.om.key")}
                    <input className="mono" type="password" autoComplete="off" value={om.key} placeholder="omlog_…" onChange={(e) => setOm({ key: e.target.value.trim() })} />
                  </label>
                  <small>{t("set.om.hint")}</small>
                  {om.enabled === initial.omlog?.enabled && om.url === initial.omlog?.url && om.key === initial.omlog?.key
                    ? <small className="psk-state">{omlogText(omlog, om).text}</small>
                    : <small className="psk-state">{t("set.om.saveFirst")}</small>}
                </>}
              </div>
            </section>
          )}
          {tab === "look" && (
            <section>
              <div className="field">{t("set.lang")}
                <Select wide label={t("set.lang")} value={prefs.lang} onChange={(v) => setPrefs({ ...prefs, lang: v as Lang })}
                  options={(Object.keys(LANGS) as Lang[]).map((l) => [l, LANGS[l]["lang.name"]])} />
              </div>
              <div className="field">{t("set.theme")}
                <Select wide label={t("set.theme")} value={prefs.theme} onChange={(theme) => setPrefs({ ...prefs, theme })} options={themeOptions()} />
              </div>
              <div className="field">{t("set.colors")}
                <Select wide label={t("set.colors")} value={prefs.colors} onChange={(colors) => setPrefs({ ...prefs, colors })}
                  options={PALETTES.map((p) => [p.id, t(p.name)])} />
              </div>
              <div className="field">{t("set.mode")}
                <div className="seg" role="group" aria-label={t("set.mode")}>
                  <button type="button" aria-pressed={!prefs.advanced} onClick={() => setPrefs({ ...prefs, advanced: false })}>{t("set.simple")}</button>
                  <button type="button" aria-pressed={prefs.advanced} onClick={() => setPrefs({ ...prefs, advanced: true })}>{t("set.advanced")}</button>
                </div>
                <small>{t("set.modeHint")}</small>
              </div>
              <div className="field">{t("set.textSize")}
                <div className="seg" role="group" aria-label={t("set.textSize")}>
                  {TEXT_SIZES.map(([n, k]) => <button key={n} type="button" aria-pressed={prefs.textSize === n} onClick={() => setPrefs({ ...prefs, textSize: n })}>{t(k)}</button>)}
                </div>
                <small>{t("set.textSizeHint")}</small>
              </div>
              <div className="field">{t("set.listMax")}
                <div className="seg" role="group" aria-label={t("set.listMax")}>
                  {LIST_MAX_CHOICES.map((n) => <button key={n} type="button" aria-pressed={prefs.listMax === n} onClick={() => setPrefs({ ...prefs, listMax: n })}>{n}</button>)}
                </div>
                <small>{t("set.listMaxHint")}</small>
              </div>
              <label className="check"><input type="checkbox" checked={prefs.drawersOpen} onChange={(e) => setPrefs({ ...prefs, drawersOpen: e.target.checked })} /> {t("set.drawersOpen")}</label>
            </section>
          )}
        </div>
      </div>
      <footer>
        <button type="button" className="btn plain link" onClick={copyDiag}>{t("set.diag")}</button>
        {diag && <span className="diag-msg">{diag}</span>}
        <span className="spacer" />
        {error && <span className="err">{error}</span>}
        {!firstRun && <button type="button" className="btn plain" onClick={close}>{t("set.cancel")}</button>}
        <button className="btn go">{firstRun ? t("set.start") : t("set.save")}</button>
      </footer>
      {shown && <ReportBox text={shown.text} path={shown.path} onClose={() => setShown(null)} />}
    </form>
    </div>
  );
}

/** A few stations as the decode list would mark them, on 15m, with this scope. */
const SAMPLE_LOG = indexLog([
  { call: "JA1XYZ", band: "20m", mode: "FT8", country: "Japan", startMs: Date.UTC(2026, 10, 12, 9, 30) },
  { call: "PY2AAA", band: "15m", mode: "FT8", country: "Brazil", startMs: Date.UTC(2026, 11, 1, 13, 5) },
].map((c) => ({ ...c, grid: null, freqHz: 0, rstSent: "", rstRcvd: "", endMs: c.startMs, myCall: "", myGrid: "", flag: "" })));
const SAMPLE: [call: string, country: string, flag: string, grid: string][] = [
  ["JT1CO", "Mongolia", "mn", "ON48"], ["K1ABC", "United States", "us", "FN42"], ["JA1XYZ", "Japan", "jp", "PM95"], ["PY2AAA", "Brazil", "br", "GG66"],
];

function WorkedPreview({ scope, whole }: { scope: WorkedScope; whole: boolean }) {
  return (
    <div className={`worked-preview${whole ? " whole" : ""}`} aria-hidden>
      {SAMPLE.map(([call, country, flag, grid]) => {
        const w = workedState(SAMPLE_LOG, call, country, "15m", "FT8", scope)!;
        const name = countryName(country, flag);
        return (
          <div key={call} className={`row w-${w.state}`}>
            <span className={`flag fi fi-${flag}`} />
            <span className="call"><span className="c" onMouseEnter={(e) => showText(e, workedTip(w, name))} onMouseLeave={hideTip}>{call}</span><span className="where">{name} · {grid}</span></span>
            <span className="text mono k-cq">CQ {call} {grid}</span>
            <WorkedLabel state={w.state} />
          </div>
        );
      })}
    </div>
  );
}
