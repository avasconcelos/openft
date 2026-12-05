import { useEffect, useMemo, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import { BANDS } from "./bands";
import { countryName } from "./country";
import { search, sortBy, type SortKey } from "./logbook";

const COLUMNS: [SortKey | null, string][] = [
  ["startMs", "Data e hora (UTC)"], ["call", "Indicativo"], ["country", "País"], ["grid", "Grid"],
  ["band", "Banda"], ["mode", "Modo"], [null, "Env"], [null, "Rec"], [null, ""],
];

const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const show = (ms: number) => `${date(ms).split("-").reverse().join("/")} ${time(ms)}`;

/** The whole contact log: search, sort, edit, delete, import and export. */
export function LogView({ contacts, onChange, onClose }: { contacts: api.Contact[]; onChange: (list: api.Contact[]) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<[SortKey, "asc" | "desc"]>(["startMs", "desc"]);
  const [editing, setEditing] = useState<api.Contact | null>(null);
  const [deleting, setDeleting] = useState<api.Contact | null>(null);
  const [undo, setUndo] = useState<api.Contact[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) setEditing(null);
      else if (deleting) setDeleting(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, deleting, onClose]);

  const rows = useMemo(() => sortBy(search(contacts, q), ...sort), [contacts, q, sort]);

  const store = (list: api.Contact[], msg: string | null) => {
    setError(null);
    return api.saveLog(list).then((saved) => { onChange(saved); setNote(msg); }).catch((e) => setError(String(e)));
  };
  const remove = (c: api.Contact) => {
    setDeleting(null);
    setUndo(contacts);
    store(contacts.filter((x) => x !== c), `Contato com ${c.call} apagado.`);
  };
  const saveEdit = (old: api.Contact, edited: api.Contact) => {
    setEditing(null);
    setUndo(null);
    store(contacts.map((x) => (x === old ? edited : x)), null);
  };
  const importAdif = async () => {
    const path = await open({ multiple: false, filters: [{ name: "ADIF", extensions: ["adi", "adif", "ADI", "ADIF"] }] });
    if (!path) return;
    setError(null);
    try {
      const r = await api.importLog(path);
      onChange(await api.getLog());
      setUndo(null);
      setNote(`${r.added} ${r.added === 1 ? "contato importado" : "contatos importados"}${r.skipped ? `, ${r.skipped} já estavam no log` : ""}.`);
    } catch (e) { setError(String(e)); }
  };
  const exportAdif = async () => {
    const path = await save({ defaultPath: "openft.adi", filters: [{ name: "ADIF", extensions: ["adi"] }] });
    if (!path) return;
    api.exportLog(path).then((n) => setNote(`${n} contatos exportados.`)).catch((e) => setError(String(e)));
  };
  const head = (key: SortKey | null, name: string) => {
    if (!key) return <th key={name}>{name}</th>;
    const on = sort[0] === key;
    return (
      <th key={name} aria-sort={on ? (sort[1] === "asc" ? "ascending" : "descending") : "none"}>
        <button onClick={() => setSort([key, on && sort[1] === "desc" ? "asc" : on ? "desc" : key === "startMs" ? "desc" : "asc"])}>
          {name}{on ? (sort[1] === "asc" ? " ▴" : " ▾") : ""}
        </button>
      </th>
    );
  };

  return (
    <div className="logview" role="dialog" aria-label="Log de contatos">
      <header>
        <h2>Log de contatos <span className="count">{contacts.length}</span></h2>
        <input type="search" placeholder="Buscar indicativo, país, banda…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="spacer" />
        <button className="ghost" onClick={importAdif}>Importar ADIF</button>
        <button className="ghost" onClick={exportAdif} disabled={contacts.length === 0}>Exportar ADIF</button>
        <button className="close" onClick={onClose} aria-label="Fechar">✕</button>
      </header>
      {(note || error) && (
        <div className={`note${error ? " bad" : ""}`}>
          {error ?? note}
          {!error && undo && <button className="ghost" onClick={() => { store(undo, "Contato de volta no log."); setUndo(null); }}>Desfazer</button>}
        </div>
      )}
      <div className="table">
        {contacts.length === 0 ? (
          <div className="empty">Nenhum contato ainda. Os contatos feitos aqui entram sozinhos, e você pode trazer os antigos com Importar ADIF.</div>
        ) : rows.length === 0 ? (
          <div className="empty">Nada encontrado para “{q}”.</div>
        ) : (
          <table>
            <thead><tr>{COLUMNS.map(([k, n]) => head(k, n))}</tr></thead>
            <tbody>
              {rows.map((c) => c === editing ? (
                <EditRow key="edit" contact={c} onSave={(e) => saveEdit(c, e)} onCancel={() => setEditing(null)} />
              ) : (
                <tr key={`${c.startMs}${c.call}${c.band}`}>
                  <td className="mono">{show(c.startMs)}</td>
                  <td className="mono call">{c.flag ? <span className={`flag fi fi-${c.flag}`} /> : <span className="flag" />}{c.call}</td>
                  <td>{c.country ? countryName(c.country, c.flag) : ""}</td>
                  <td className="mono">{c.grid ?? ""}</td>
                  <td className="mono">{c.band}</td>
                  <td className="mono">{c.mode}</td>
                  <td className="mono">{c.rstSent}</td>
                  <td className="mono">{c.rstRcvd}</td>
                  <td className="acts">
                    {c === deleting ? (
                      <>Apagar? <button className="danger" onClick={() => remove(c)}>Sim</button><button onClick={() => setDeleting(null)}>Não</button></>
                    ) : (
                      <><button onClick={() => { setDeleting(null); setEditing(c); }}>Editar</button><button onClick={() => { setEditing(null); setDeleting(c); }}>Apagar</button></>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function EditRow({ contact, onSave, onCancel }: { contact: api.Contact; onSave: (c: api.Contact) => void; onCancel: () => void }) {
  const [c, setC] = useState(contact);
  const [day, setDay] = useState(date(contact.startMs));
  const [hm, setHm] = useState(time(contact.startMs));
  const set = (k: keyof api.Contact) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setC({ ...c, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const start = Date.parse(`${day}T${hm}:00Z`);
    if (Number.isNaN(start)) return;
    const length = contact.endMs - contact.startMs;
    onSave({ ...c, call: c.call.trim().toUpperCase(), grid: c.grid?.trim().toUpperCase() || null, startMs: start, endMs: start + length });
  };
  const form = "edit-contact";
  return (
    <tr className="editing" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <td><form id={form} onSubmit={submit} /><input form={form} type="date" value={day} onChange={(e) => setDay(e.target.value)} required /><input form={form} type="time" value={hm} onChange={(e) => setHm(e.target.value)} required /></td>
      <td><input form={form} className="mono" value={c.call} onChange={set("call")} required autoFocus size={9} /></td>
      <td className="muted">pelo indicativo</td>
      <td><input form={form} className="mono" value={c.grid ?? ""} onChange={set("grid")} size={6} pattern="[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?" /></td>
      <td><select form={form} value={c.band} onChange={set("band")}>{BANDS.map(([b]) => <option key={b}>{b}</option>)}{!BANDS.some(([b]) => b === c.band) && <option>{c.band}</option>}</select></td>
      <td><input form={form} className="mono" value={c.mode} onChange={set("mode")} size={4} required /></td>
      <td><input form={form} className="mono" value={c.rstSent} onChange={set("rstSent")} size={4} /></td>
      <td><input form={form} className="mono" value={c.rstRcvd} onChange={set("rstRcvd")} size={4} /></td>
      <td className="acts"><button form={form} type="submit" className="primary">Salvar</button><button type="button" onClick={onCancel}>Cancelar</button></td>
    </tr>
  );
}
