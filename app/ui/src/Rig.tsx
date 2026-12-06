import { useEffect, useMemo, useState } from "react";
import * as api from "./api";
import { formatHz } from "./bands";
import { t } from "./i18n";

const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
export const NO_RIG: api.RigSettings = { model: 0, port: "", baud: 19200, ptt: "vox" };

/** "Radio (CAT)" part of the settings. "Testar" connects with these values. */
export function RigFields({ value, onChange }: { value: api.RigSettings; onChange: (r: api.RigSettings) => void }) {
  const [models, setModels] = useState<{ id: number; maker: string; name: string }[] | null>(null);
  const [ports, setPorts] = useState<{ path: string; name: string }[]>([]);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    api.rigModels().then(setModels).catch((e) => { setModels([]); setTest({ ok: false, text: String(e) }); });
    api.rigPorts().then(setPorts).catch(() => {});
  }, []);
  const makers = useMemo(() => {
    const by = new Map<string, { id: number; name: string }[]>();
    for (const m of models ?? []) if (m.id > 2) by.set(m.maker, [...(by.get(m.maker) ?? []), m]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [models]);
  const set = (r: Partial<api.RigSettings>) => { setTest(null); onChange({ ...value, ...r }); };
  const network = value.model === 2;
  const ptt = value.ptt ?? "vox";
  const run = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.rigConnect(value);
      setTest(r?.kind === "state" ? { ok: true, text: t("cat.answered", { freq: formatHz(r.freqHz), mode: r.mode }) } : null);
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <fieldset className="rig">
      <legend>{t("cat.title")}</legend>
      <label>{t("cat.model")}
        <select value={value.model} onChange={(e) => set({ model: Number(e.target.value), port: Number(e.target.value) === 2 ? "localhost:4532" : (value.port || ports[0]?.path || "") })}>
          <option value={0}>{t("cat.none")}</option>
          {models === null && <option disabled>{t("cat.searching")}</option>}
          {makers.map(([maker, list]) => (
            <optgroup key={maker} label={maker}>{list.map((m) => <option key={m.id} value={m.id}>{maker} {m.name}</option>)}</optgroup>
          ))}
          <optgroup label={t("cat.advanced")}><option value={2}>{t("cat.network")}</option></optgroup>
        </select>
      </label>
      {value.model > 0 && (
        <div className="row2">
          {network ? (
            <label>{t("cat.address")}<input className="mono" value={value.port} onChange={(e) => set({ port: e.target.value })} placeholder="localhost:4532" /></label>
          ) : (
            <>
              <label>{t("cat.port")}
                <select value={value.port} onChange={(e) => set({ port: e.target.value })}>
                  {ports.length === 0 && <option value="">{t("cat.noPorts")}</option>}
                  {!ports.some((p) => p.path === value.port) && value.port && <option value={value.port}>{value.port}</option>}
                  {ports.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                </select>
              </label>
              <label className="baud">{t("cat.baud")}
                <select value={value.baud} onChange={(e) => set({ baud: Number(e.target.value) })}>
                  {BAUDS.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
            </>
          )}
          <button type="button" className="btn plain" onClick={run} disabled={testing || !value.port}>{testing ? t("cat.testing") : t("cat.test")}</button>
        </div>
      )}
      {test && <span className={test.ok ? "ok" : "err"}>{test.text}</span>}
      {value.model > 0 && (
        <div className="field">{t("cat.ptt")}
          <div className="seg" role="group" aria-label={t("cat.ptt")}>
            <button type="button" aria-pressed={ptt === "vox"} onClick={() => set({ ptt: "vox" })}>{t("cat.ptt.audio")}</button>
            <button type="button" aria-pressed={ptt === "cat"} onClick={() => set({ ptt: "cat" })}>{t("cat.ptt.cat")}</button>
            {/* coming later: kept here so it is not forgotten */}
            <button type="button" className="soon" disabled data-tip={t("cat.ptt.soon")}>{t("cat.ptt.serial")}</button>
            <button type="button" className="soon" disabled data-tip={t("cat.ptt.soon")}>flrig</button>
          </div>
          <small>{ptt === "cat" ? t("cat.ptt.catHint") : t("cat.ptt.audioHint")}</small>
        </div>
      )}
      {value.model > 0 && <p>{t("cat.note")}</p>}
    </fieldset>
  );
}
