import { useEffect, useState } from "react";
import * as api from "./api";
import { LANGS, t, type Key, type Lang } from "./i18n";
import type { CqPolicy } from "./qso";
import { NO_RIG, RigFields } from "./Rig";
import { PALETTES } from "./waterfall-math";

/** Interface preferences, kept in the browser storage. */
export interface Prefs {
  lang: Lang;
  theme: string;
  colors: string;
  advanced: boolean;
  wait73: boolean;
  policy: CqPolicy;
  holdTx: boolean;
}

export type Tab = "station" | "radios" | "operation" | "look";
const TABS: [Tab, Key][] = [["station", "set.tab.station"], ["radios", "set.tab.radios"], ["operation", "set.tab.operation"], ["look", "set.tab.look"]];

export const THEMES: [string, string][] = [
  ["darcula", "Darcula"], ["onedark", "One Dark (Atom)"], ["dracula", "Dracula"], ["monokai", "Monokai"],
  ["nord", "Nord"], ["gruvbox", "Gruvbox"], ["tokyonight", "Tokyo Night"], ["catppuccin", "Catppuccin Mocha"],
  ["solarized", "Solarized Dark"], ["solarlight", "Solarized Light"], ["github", "GitHub Light"],
];

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const radioName = (r: api.Radio, i: number) => r.name.trim() || t("radio.unnamed", { n: i + 1 });
/** A radio ready to listen: it has RX audio. */
export const usable = (s: api.Settings) => s.radios.some((r) => r.id === s.active && r.input);

interface Props {
  initial: api.Settings;
  prefs: Prefs;
  tab: Tab;
  /** First run: no way back, just "Start listening". */
  firstRun: boolean;
  onSave: (s: api.Settings, p: Prefs) => Promise<void>;
  onCancel: () => void;
}

export function SettingsScreen({ initial, prefs: initialPrefs, tab: startTab, firstRun, onSave, onCancel }: Props) {
  const [s, setS] = useState<api.Settings>(() =>
    initial.radios.length ? initial : { ...initial, radios: [{ id: "1", name: "", input: "", output: "", rig: NO_RIG }], active: "1" });
  const [prefs, setPrefs] = useState(initialPrefs);
  const [tab, setTab] = useState<Tab>(startTab);
  const [editing, setEditing] = useState(s.active || s.radios[0]?.id);
  const [inputs, setInputs] = useState<api.Input[] | null>(null);
  const [outputs, setOutputs] = useState<api.Input[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listInputs().then(setInputs).catch((e) => setError(String(e)));
    api.listOutputs().then(setOutputs).catch((e) => setError(String(e)));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !firstRun && onCancel();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // a new radio starts on the first sound card, sending back to the same card
  useEffect(() => {
    if (!inputs || !outputs) return;
    setS((cur) => ({
      ...cur,
      radios: cur.radios.map((r) => {
        if (r.input) return r;
        const input = inputs[0]?.id ?? "";
        const output = r.output || (outputs.find((o) => o.id === input.replace("alsa_input", "alsa_output")) ?? outputs[0])?.id || "";
        return { ...r, input, output };
      }),
    }));
  }, [inputs, outputs, s.radios.length]);

  const radio = s.radios.find((r) => r.id === editing) ?? s.radios[0];
  const setRadio = (patch: Partial<api.Radio>) => setS({ ...s, radios: s.radios.map((r) => (r.id === radio.id ? { ...r, ...patch } : r)) });
  const add = (from?: api.Radio) => {
    const id = newId();
    const r: api.Radio = from ? { ...from, id, name: t("set.radio.copy", { name: radioName(from, s.radios.indexOf(from)) }) } : { id, name: "", input: "", output: "", rig: NO_RIG };
    setS({ ...s, radios: [...s.radios, r] });
    setEditing(id);
  };
  const remove = () => {
    const rest = s.radios.filter((r) => r.id !== radio.id);
    setS({ ...s, radios: rest, active: s.active === radio.id ? rest[0].id : s.active });
    setEditing(rest[0].id);
  };

  const call = s.callsign.trim();
  const ready = !!call && usable(s);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return setError(!call ? t("set.callHint") : t("set.needRadio"));
    try {
      await onSave({ ...s, callsign: call.toUpperCase(), grid: s.grid.trim().toUpperCase() }, prefs);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <form className="settings" onSubmit={submit} role="dialog" aria-label={t("set.title")}>
      <header>
        <h2>{firstRun ? t("set.welcome") : t("set.title")}</h2>
        <div className="spacer" />
        {error && <span className="err">{error}</span>}
        {!firstRun && <button type="button" className="btn plain" onClick={onCancel}>{t("set.cancel")}</button>}
        <button className="btn go" disabled={!ready}>{firstRun ? t("set.start") : t("set.save")}</button>
      </header>
      <div className="body">
        <nav>
          {TABS.map(([id, key]) => <button type="button" key={id} aria-current={tab === id} onClick={() => setTab(id)}>{t(key)}</button>)}
        </nav>
        <div className="content">
          {tab === "station" && (
            <section>
              <label>{t("set.call")}<input className="mono" value={s.callsign} onChange={(e) => setS({ ...s, callsign: e.target.value })} placeholder="PY2ABC" required autoFocus /><small>{t("set.callHint")}</small></label>
              <label>{t("set.grid")}<input className="mono" value={s.grid} onChange={(e) => setS({ ...s, grid: e.target.value })} placeholder="GG66" pattern="[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?" title={t("set.gridHint")} /><small>{t("set.gridHint")}</small></label>
            </section>
          )}
          {tab === "radios" && radio && (
            <section>
              <div className="radios">
                {s.radios.map((r, i) => (
                  <button type="button" key={r.id} aria-pressed={r.id === radio.id} onClick={() => setEditing(r.id)}>
                    {radioName(r, i)}{r.id === s.active && <small> · {t("set.radio.inUse")}</small>}
                  </button>
                ))}
                <button type="button" className="add" onClick={() => add()}>+ {t("set.radio.add")}</button>
              </div>
              <label>{t("set.radio.name")}<input value={radio.name} onChange={(e) => setRadio({ name: e.target.value })} placeholder={t("set.radio.namePh")} /></label>
              <label>{t("set.radio.rx")}
                <select value={radio.input} onChange={(e) => setRadio({ input: e.target.value })} required>
                  {inputs === null && <option>{t("set.radio.searching")}</option>}
                  {inputs?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>
              <label>{t("set.radio.tx")}
                <select value={radio.output} onChange={(e) => setRadio({ output: e.target.value })}>
                  {outputs === null && <option>{t("set.radio.searching")}</option>}
                  <option value="">{t("set.radio.noTx")}</option>
                  {outputs?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>
              <RigFields value={radio.rig} onChange={(rig) => setRadio({ rig })} />
              <div className="row-acts">
                <button type="button" className="btn plain" onClick={() => add(radio)}>{t("set.radio.duplicate")}</button>
                <button type="button" className="btn plain" onClick={remove} disabled={s.radios.length < 2}>{t("set.radio.delete")}</button>
              </div>
            </section>
          )}
          {tab === "operation" && (
            <section>
              <label className="check"><input type="checkbox" checked={prefs.wait73} onChange={(e) => setPrefs({ ...prefs, wait73: e.target.checked })} /> {t("set.wait73")}</label>
              <small>{t("set.wait73Hint")}</small>
              <label>{t("set.policy")}
                <select value={prefs.policy} onChange={(e) => setPrefs({ ...prefs, policy: e.target.value as CqPolicy })}>
                  <option value="strongest">{t("set.policy.strongest")}</option>
                  <option value="farthest">{t("set.policy.farthest")}</option>
                  <option value="manual">{t("set.policy.manual")}</option>
                </select>
              </label>
              <label className="check"><input type="checkbox" checked={prefs.holdTx} onChange={(e) => setPrefs({ ...prefs, holdTx: e.target.checked })} /> {t("set.hold")}</label>
              <small>{t("set.holdHint")}</small>
            </section>
          )}
          {tab === "look" && (
            <section>
              <label>{t("set.lang")}
                <select value={prefs.lang} onChange={(e) => setPrefs({ ...prefs, lang: e.target.value as Lang })}>
                  {(Object.keys(LANGS) as Lang[]).map((l) => <option key={l} value={l}>{LANGS[l]["lang.name"]}</option>)}
                </select>
              </label>
              <label>{t("set.theme")}
                <select value={prefs.theme} onChange={(e) => setPrefs({ ...prefs, theme: e.target.value })}>
                  {THEMES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label>{t("set.colors")}
                <select value={prefs.colors} onChange={(e) => setPrefs({ ...prefs, colors: e.target.value })}>
                  {PALETTES.map((p) => <option key={p.id} value={p.id}>{t(p.name)}</option>)}
                </select>
              </label>
              <div className="field">{t("set.mode")}
                <div className="seg" role="group" aria-label={t("set.mode")}>
                  <button type="button" aria-pressed={!prefs.advanced} onClick={() => setPrefs({ ...prefs, advanced: false })}>{t("set.simple")}</button>
                  <button type="button" aria-pressed={prefs.advanced} onClick={() => setPrefs({ ...prefs, advanced: true })}>{t("set.advanced")}</button>
                </div>
                <small>{t("set.modeHint")}</small>
              </div>
            </section>
          )}
        </div>
      </div>
    </form>
  );
}
