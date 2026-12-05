import { useEffect, useMemo, useState } from "react";
import * as api from "./api";
import { formatHz } from "./bands";

const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
export const NO_RIG: api.RigSettings = { model: 0, port: "", baud: 19200 };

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
  const run = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.rigConnect(value);
      setTest(r?.kind === "state" ? { ok: true, text: `Rádio respondeu: ${formatHz(r.freqHz)} Hz, ${r.mode}` } : null);
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <fieldset className="rig">
      <legend>Rádio (CAT)</legend>
      <label>Modelo
        <select value={value.model} onChange={(e) => set({ model: Number(e.target.value), port: Number(e.target.value) === 2 ? "localhost:4532" : (value.port || ports[0]?.path || "") })}>
          <option value={0}>Sem CAT (escolho a banda na mão)</option>
          {models === null && <option disabled>Procurando…</option>}
          {makers.map(([maker, list]) => (
            <optgroup key={maker} label={maker}>{list.map((m) => <option key={m.id} value={m.id}>{maker} {m.name}</option>)}</optgroup>
          ))}
          <optgroup label="Avançado"><option value={2}>Outro programa já abriu o rigctld (rede)</option></optgroup>
        </select>
      </label>
      {value.model > 0 && (
        <div className="row2">
          {network ? (
            <label>Endereço<input className="mono" value={value.port} onChange={(e) => set({ port: e.target.value })} placeholder="localhost:4532" /></label>
          ) : (
            <>
              <label>Porta
                <select value={value.port} onChange={(e) => set({ port: e.target.value })}>
                  {ports.length === 0 && <option value="">Nenhuma porta serial encontrada</option>}
                  {!ports.some((p) => p.path === value.port) && value.port && <option value={value.port}>{value.port}</option>}
                  {ports.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                </select>
              </label>
              <label className="baud">Velocidade
                <select value={value.baud} onChange={(e) => set({ baud: Number(e.target.value) })}>
                  {BAUDS.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
            </>
          )}
          <button type="button" className="btn plain" onClick={run} disabled={testing || !value.port}>{testing ? "Testando…" : "Testar"}</button>
        </div>
      )}
      {test && <span className={test.ok ? "ok" : "err"}>{test.text}</span>}
      {value.model > 0 && <p>O openft só lê e muda a frequência. Transmitir continua pelo VOX. Feche o WSJT-X antes: os dois não usam a porta juntos.</p>}
    </fieldset>
  );
}
