import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as api from "./api";
import { formatHz } from "./bands";
import { t } from "./i18n";
import { Select, type Opt, type OptExtra } from "./Menu";
import { humanError } from "./errors";

const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
export const NO_RIG: api.RigSettings = { model: 0, port: "", baud: 19200, ptt: "vox" };

/** "Radio (CAT)" part of the settings. "Testar" connects with these values. */
export function RigFields({ value, onChange, label, onPorts, find }: {
  value: api.RigSettings; onChange: (r: api.RigSettings) => void;
  /** Text and extra lines for a port (its nickname, USB socket, who else uses it). */
  label?: (p: api.Port) => [string, OptExtra?];
  onPorts?: (ports: api.Port[]) => void;
  /** Shown under the model, for a radio with CAT: "Find the radio". */
  find?: (modelName: string) => ReactNode;
}) {
  const [models, setModels] = useState<{ id: number; maker: string; name: string }[] | null>(null);
  const [ports, setPorts] = useState<api.Port[]>([]);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    api.rigModels().then(setModels).catch((e) => { setModels([]); setTest({ ok: false, text: humanError(e) }); });
    api.rigPorts().then((p) => { setPorts(p); onPorts?.(p); }).catch(() => {});
  }, []);
  const makers = useMemo(() => {
    const by = new Map<string, { id: number; name: string }[]>();
    for (const m of models ?? []) if (m.id > 2) by.set(m.maker, [...(by.get(m.maker) ?? []), m]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [models]);
  const modelOpts = useMemo((): Opt[] => [
    ["0", t("cat.none")],
    ...(models === null ? [["", t("cat.searching")] as Opt] : []),
    ...makers.flatMap(([maker, list]): Opt[] => [{ group: maker }, ...list.map((m): Opt => [String(m.id), `${maker} ${m.name}`])]),
    { group: t("cat.advanced") },
    ["2", t("cat.network")],
  ], [models, makers]);
  const portOpts: Opt[] = [
    ...(ports.length === 0 ? [["", t("cat.noPorts")] as Opt] : []),
    ...(!ports.some((p) => p.path === value.port) && value.port ? [[value.port, value.port] as Opt] : []),
    ...ports.map((p): Opt => (label ? [p.path, ...label(p)] as Opt : [p.path, p.name])),
  ];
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
      setTest({ ok: false, text: humanError(e) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <fieldset className="rig">
      <legend>{t("cat.title")}</legend>
      <div className="field">{t("cat.model")}
        <Select wide search label={t("cat.model")} value={String(value.model)} options={modelOpts}
          onChange={(v) => { const model = Number(v); if (v) set({ model, port: model === 2 ? "localhost:4532" : (value.port || ports[0]?.path || "") }); }} />
      </div>
      {value.model > 2 && find?.(models?.find((m) => m.id === value.model)?.name ?? "")}
      {value.model > 0 && (
        <div className="row2">
          {network ? (
            <label>{t("cat.address")}<input className="mono" value={value.port} onChange={(e) => set({ port: e.target.value })} placeholder="localhost:4532" /></label>
          ) : (
            <>
              <div className="field">{t("cat.port")}
                <Select wide label={t("cat.port")} value={value.port} options={portOpts} onChange={(port) => set({ port })} />
              </div>
              <div className="field baud">{t("cat.baud")}
                <Select wide label={t("cat.baud")} value={String(value.baud)} options={BAUDS.map((b) => [String(b), String(b)])} onChange={(b) => set({ baud: Number(b) })} />
              </div>
            </>
          )}
          <button type="button" className="btn plain" onClick={run} disabled={testing || !value.port}>{testing ? t("cat.testing") : t("cat.test")}</button>
        </div>
      )}
      {test && <span className={test.ok ? "ok" : "err"}>{test.text}</span>}
      {value.model > 0 && (
        <div className="field">{t("cat.ptt")}
          <div className="pttpick" role="radiogroup" aria-label={t("cat.ptt")}>
            {(["cat", "vox"] as const).map((p) => (
              <label key={p} className={ptt === p ? "on" : ""}>
                <input type="radio" name="ptt" checked={ptt === p} onChange={() => set({ ptt: p })} />
                <span>
                  <b>{t(p === "cat" ? "cat.ptt.cat" : "cat.ptt.audio")}</b>
                  {p === "cat" && <em>{t("cat.ptt.recommended")}</em>}
                  <small>{t(p === "cat" ? "cat.ptt.catHint" : "cat.ptt.audioHint")}</small>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
      {value.model > 0 && <p>{t("cat.note")}</p>}
    </fieldset>
  );
}
