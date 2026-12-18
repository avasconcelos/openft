import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import { BANDS } from "./bands";
import { countryName } from "./country";
import { getLang, t, type Key } from "./i18n";
import { applyFilters, choices, keyOf, NO_FILTERS, sortBy, type Filters, type Period, type SortKey } from "./logbook";
import { Menu, Select } from "./Menu";
import { humanError } from "./errors";
import { fromLocal, localDay, localHm } from "./localtime";

const COLUMNS: [SortKey | null, Key | null][] = [
  ["startMs", "lv.col.when"], ["call", "lv.col.call"], ["country", "lv.col.country"], ["grid", "lv.col.grid"],
  ["band", "lv.col.band"], ["mode", "lv.col.mode"], [null, "lv.col.sent"], [null, "lv.col.rcvd"], [null, null],
];
const PERIODS: [Period, Key][] = [["all", "lv.p.all"], ["today", "lv.p.today"], ["7d", "lv.p.7d"], ["30d", "lv.p.30d"], ["year", "lv.p.year"], ["range", "lv.p.range"]];
/** Row height in px: the table only draws the rows in view. */
const ROW = 34;
const EXTRA_ROWS = 10;

const date = localDay;
const time = localHm;
const show = (ms: number) => `${getLang() === "en" ? date(ms) : date(ms).split("-").reverse().join("/")} ${time(ms)}`;

const adifFilter = [{ name: "ADIF", extensions: ["adi", "adif", "ADI", "ADIF"] }];

type Busy = "importing" | null;

/** The whole contact log: filter, select, edit, delete, import and export. */
export function LogView({ contacts, onChange, onClose }: { contacts: api.Contact[] | null; onChange: (list: api.Contact[]) => void; onClose: () => void }) {
  const all = useMemo(() => contacts ?? [], [contacts]);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  /** Keys of the contacts the last import added, when the user asked to see only those. */
  const [onlyKeys, setOnlyKeys] = useState<Set<string> | null>(null);
  const [sort, setSort] = useState<[SortKey, "asc" | "desc"]>(["startMs", "desc"]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<number | null>(null);
  const [editing, setEditing] = useState<api.Contact | null>(null);
  const [deleting, setDeleting] = useState<api.Contact | null>(null);
  const [askDeleteSel, setAskDeleteSel] = useState(false);
  /** What "Undo" does: take these out and put those back. */
  const [undo, setUndo] = useState<{ remove: api.Contact[]; add: api.Contact[] } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [report, setReport] = useState<api.ImportReport | null>(null);
  const [askClear, setAskClear] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      if (askClear) setAskClear(false);
      else if (report) setReport(null);
      else if (editing) setEditing(null);
      else if (deleting) setDeleting(null);
      else if (askDeleteSel) setAskDeleteSel(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, deleting, askDeleteSel, report, askClear, busy, onClose]);

  const options = useMemo(() => choices(all), [all]);
  const rows = useMemo(() => {
    const shown = applyFilters(all, filters);
    return sortBy(onlyKeys ? shown.filter((c) => onlyKeys.has(keyOf(c))) : shown, ...sort);
  }, [all, filters, onlyKeys, sort]);
  const filtered = rows.length !== all.length;
  const selectedRows = useMemo(() => all.filter((c) => selected.has(keyOf(c))), [all, selected]);
  const shownSelected = rows.filter((c) => selected.has(keyOf(c))).length;

  // only the rows in view are drawn
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [contacts === null]);
  const first = Math.max(0, Math.floor(view.top / ROW) - EXTRA_ROWS);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + EXTRA_ROWS);

  const setFilter = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); box.current?.scrollTo({ top: 0 }); };
  /** Saves a change: only the contacts taken out and put in travel, not the whole log. */
  const store = (remove: api.Contact[], add: api.Contact[], msg: string | null, then?: (added: api.Contact[]) => void) => {
    setError(null);
    return api.changeLog(remove, add).then((added) => {
      const out = new Set(remove);
      onChange([...all.filter((x) => !out.has(x)), ...added]);
      setNote(msg);
      then?.(added);
    }).catch((e) => setError(humanError(e)));
  };
  const remove = (c: api.Contact) => {
    setDeleting(null);
    store([c], [], t("lv.deleted", { call: c.call }), () => setUndo({ remove: [], add: [c] }));
  };
  const removeSelected = () => {
    setAskDeleteSel(false);
    const gone = all.filter((c) => selected.has(keyOf(c)));
    store(gone, [], t("lv.deletedN", { n: gone.length }), () => setUndo({ remove: [], add: gone }));
    setSelected(new Set());
  };
  const clearAll = async () => {
    setAskClear(false);
    setError(null);
    try {
      const copy = await api.clearLog();
      setUndo({ remove: [], add: all });
      setSelected(new Set());
      onChange([]);
      setNote(t("lv.cleared", { file: copy?.split(/[\\/]/).pop() ?? "" }));
    } catch (e) { setError(humanError(e)); }
  };
  const saveEdit = (old: api.Contact, edited: api.Contact) => {
    setEditing(null);
    setUndo(null);
    store([old], [edited], null);
  };
  const toggle = (c: api.Contact, index: number, shift: boolean) => {
    const next = new Set(selected);
    const on = !next.has(keyOf(c));
    // shift+click: the whole stretch from the last click takes this state
    const [a, b] = shift && lastClicked.current !== null ? [Math.min(lastClicked.current, index), Math.max(lastClicked.current, index)] : [index, index];
    for (const r of rows.slice(a, b + 1)) on ? next.add(keyOf(r)) : next.delete(keyOf(r));
    lastClicked.current = index;
    setSelected(next);
  };
  const toggleAll = () => {
    const next = new Set(selected);
    const on = shownSelected < rows.length;
    for (const r of rows) on ? next.add(keyOf(r)) : next.delete(keyOf(r));
    setSelected(next);
  };
  const [wsjtxLog, setWsjtxLog] = useState<string | null>(null);
  useEffect(() => { api.findWsjtx().then((w) => setWsjtxLog(w?.log ?? null)).catch(() => {}); }, []);
  const importAdif = async (from?: string) => {
    const path = from ?? await open({ multiple: false, filters: adifFilter });
    if (!path) return;
    setError(null);
    setBusy("importing");
    try {
      const r = await api.importLog(path);
      if (r.added.length) onChange(await api.getLog());
      setUndo(null);
      setReport(r);
    } catch (e) { setError(humanError(e)); } finally { setBusy(null); }
  };
  const exportAdif = async (list: api.Contact[] | null) => {
    const path = await save({ defaultPath: "openft.adi", filters: adifFilter });
    if (!path) return;
    setError(null);
    (list ? api.exportContacts(path, list) : api.exportLog(path)).then((n) => setNote(t("lv.exported", { n }))).catch((e) => setError(humanError(e)));
  };
  const head = (key: SortKey | null, label: Key | null, i: number) => {
    const name = label ? t(label) : "";
    if (!key) return <th key={i}>{name}</th>;
    const on = sort[0] === key;
    return (
      <th key={i} aria-sort={on ? (sort[1] === "asc" ? "ascending" : "descending") : "none"}>
        <button onClick={() => setSort([key, on && sort[1] === "desc" ? "asc" : on ? "desc" : key === "startMs" ? "desc" : "asc"])}>
          {name}{on ? (sort[1] === "asc" ? " ▴" : " ▾") : ""}
        </button>
      </th>
    );
  };
  const anyFilter = filtered || onlyKeys !== null;

  return (
    <div className="logview" role="dialog" aria-label={t("lv.title")}>
      <header>
        <h2>{t("lv.title")} <span className="count">{anyFilter ? t("lv.shown", { n: rows.length, total: all.length }) : all.length}</span></h2>
        <div className="spacer" />
        {wsjtxLog && !busy && contacts !== null ? (
          <Menu align="left" label={<>{t("lv.import")}<span className="chev" aria-hidden> ▾</span></>}
            items={[[t("lv.import.file"), () => importAdif()], [t("lv.import.wsjtx"), () => importAdif(wsjtxLog)]]} />
        ) : (
          <button className="ghost" onClick={() => importAdif()} disabled={!!busy || contacts === null}>{t("lv.import")}</button>
        )}
        <Menu label={<>{t("lv.export")} <span className="chev" aria-hidden>▾</span></>} className="ghost" items={[
          [t("lv.exp.all", { n: all.length }), () => exportAdif(null)],
          ...(anyFilter ? [[t("lv.exp.shown", { n: rows.length }), () => exportAdif(rows)] as [string, () => void]] : []),
          ...(selected.size ? [[t("lv.exp.selected", { n: selectedRows.length }), () => exportAdif(selectedRows)] as [string, () => void]] : []),
        ]} />
        <button className="ghost danger" onClick={() => setAskClear(true)} disabled={!all.length || !!busy}>{t("lv.clearAll")}</button>
        <button className="close" onClick={onClose} aria-label={t("lv.close")}>✕</button>
      </header>
      <div className="filters">
        <input type="search" placeholder={t("lv.search")} value={filters.q} onChange={(e) => setFilter({ q: e.target.value })} autoFocus />
        <Select label={t("lv.f.period")} value={filters.period} onChange={(v) => setFilter({ period: v as Period })}
          options={PERIODS.map(([p, k]) => [p, t(k)])} />
        {filters.period === "range" && (
          <>
            <label>{t("lv.f.from")} <input type="date" value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} /></label>
            <label>{t("lv.f.to")} <input type="date" value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} /></label>
          </>
        )}
        <Select label={t("lv.col.band")} value={filters.band} onChange={(band) => setFilter({ band })}
          options={[["", t("lv.f.anyBand")], ...options.bands.map((b): [string, string] => [b, b])]} />
        <Select label={t("lv.col.mode")} value={filters.mode} onChange={(mode) => setFilter({ mode })}
          options={[["", t("lv.f.anyMode")], ...options.modes.map((m): [string, string] => [m, m])]} />
        <Select label={t("lv.col.country")} value={filters.country} onChange={(country) => setFilter({ country })}
          options={[["", t("lv.f.anyCountry")], ...options.countries.map((c): [string, string] => [c.name, c.label])]} />
        {onlyKeys && <button className="chip on" onClick={() => setOnlyKeys(null)}>{t("lv.f.imported")} ✕</button>}
        {anyFilter && <button className="ghost" onClick={() => { setFilters(NO_FILTERS); setOnlyKeys(null); }}>{t("lv.f.clear")}</button>}
      </div>
      {(note || error) && (
        <div className={`note${error ? " bad" : ""}`}>
          {error ?? note}
          {!error && undo && <button className="ghost" onClick={() => { store(undo.remove, undo.add, t("lv.restored")); setUndo(null); }}>{t("lv.undo")}</button>}
        </div>
      )}
      <div className="table" ref={box} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
        {contacts === null ? (
          <div className="empty"><span className="spin" aria-hidden /> {t("lv.loading")}</div>
        ) : all.length === 0 ? (
          <div className="empty">{t("lv.empty")}</div>
        ) : rows.length === 0 ? (
          <div className="empty">{t("lv.notFound", { q: filters.q })}</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th className="sel">
                  <input type="checkbox" aria-label={t("lv.selectAll")} title={t("lv.selectAll")} checked={shownSelected > 0 && shownSelected === rows.length}
                    ref={(el) => { if (el) el.indeterminate = shownSelected > 0 && shownSelected < rows.length; }} onChange={toggleAll} />
                </th>
                {COLUMNS.map(([k, n], i) => head(k, n, i))}
              </tr>
            </thead>
            <tbody>
              {first > 0 && <tr className="pad" style={{ height: first * ROW }} />}
              {rows.slice(first, last).map((c, j) => {
                const i = first + j;
                const key = keyOf(c);
                return c === editing ? (
                  <EditRow key="edit" contact={c} onSave={(e) => saveEdit(c, e)} onCancel={() => setEditing(null)} />
                ) : (
                  <tr key={key} aria-selected={selected.has(key)}>
                    <td className="sel"><input type="checkbox" aria-label={t("lv.select")} checked={selected.has(key)} onChange={() => {}} onClick={(e) => toggle(c, i, e.shiftKey)} /></td>
                    <td className="mono">{show(c.startMs)}</td>
                    <td className="mono call">{c.flag ? <span className={`flag fi fi-${c.flag}`} /> : <span className="flag" />}{c.call}</td>
                    <td>{c.country ? countryName(c.country, c.flag) : ""}</td>
                    <td className="mono">{c.grid ?? ""}</td>
                    <td className="mono">{c.band}</td>
                    <td className="mono">{api.modeOf(c)}</td>
                    <td className="mono">{c.rstSent}</td>
                    <td className="mono">{c.rstRcvd}</td>
                    <td className="acts">
                      {c === deleting ? (
                        <>{t("lv.deleteAsk")} <button className="danger" onClick={() => remove(c)}>{t("lv.yes")}</button><button onClick={() => setDeleting(null)}>{t("lv.no")}</button></>
                      ) : (
                        <><button className="icon" data-tip={t("lv.edit")} aria-label={t("lv.edit")} onClick={() => { setDeleting(null); setEditing(c); }}><EditIcon /></button><button className="icon" data-tip={t("lv.delete")} aria-label={t("lv.delete")} onClick={() => { setEditing(null); setDeleting(c); }}><TrashIcon /></button></>
                      )}
                    </td>
                  </tr>
                );
              })}
              {last < rows.length && <tr className="pad" style={{ height: (rows.length - last) * ROW }} />}
            </tbody>
          </table>
        )}
      </div>
      {selected.size > 0 && (
        <div className="selbar" role="status">
          <span>{selectedRows.length === 1 ? t("lv.sel.one") : t("lv.sel.count", { n: selectedRows.length })}</span>
          {askDeleteSel ? (
            <>{t("lv.sel.deleteAsk", { n: selectedRows.length })} <button className="btn stop" onClick={removeSelected}>{t("lv.yes")}</button><button className="btn plain" onClick={() => setAskDeleteSel(false)}>{t("lv.no")}</button></>
          ) : (
            <>
              <button className="btn go" onClick={() => exportAdif(selectedRows)}>{t("lv.sel.export")}</button>
              <button className="btn plain" onClick={() => setAskDeleteSel(true)}>{t("lv.sel.delete")}</button>
              <button className="btn plain" onClick={() => setSelected(new Set())}>{t("lv.sel.clear")}</button>
            </>
          )}
        </div>
      )}
      {busy && <div className="busy" role="status"><span className="spin" aria-hidden /> {t("lv.importing")}</div>}
      {askClear && (
        <div className="busy" role="alertdialog" aria-label={t("lv.clearAll")}>
          <div className="report">
            <h3>{t("lv.clearAsk", { n: all.length })}</h3>
            <p>{t("lv.clearHint")}</p>
            <div className="acts">
              <button className="btn plain" onClick={() => setAskClear(false)} autoFocus>{t("lv.cancel")}</button>
              <button className="btn stop" onClick={clearAll}>{t("lv.clearAll")}</button>
            </div>
          </div>
        </div>
      )}
      {report && (
        <div className="busy" role="dialog" aria-label={t("lv.rep.title")}>
          <div className="report">
            <h3>{t("lv.rep.title")}</h3>
            {report.added.length + report.duplicates + report.repeated === 0 && !report.noCall && !report.noDate ? (
              <p>{t("lv.rep.nothing")}</p>
            ) : (
              <ul>
                <li className="ok">{t("lv.rep.added", { n: report.added.length })}</li>
                {report.duplicates > 0 && <li>{t("lv.rep.dup", { n: report.duplicates })}</li>}
                {report.repeated > 0 && <li>{t("lv.rep.repeated", { n: report.repeated })}</li>}
                {report.noCall > 0 && <li className="bad">{t("lv.rep.noCall", { n: report.noCall })}</li>}
                {report.noDate > 0 && <li className="bad">{t("lv.rep.noDate", { n: report.noDate })}</li>}
              </ul>
            )}
            <div className="acts">
              {report.added.length > 0 && <button className="btn plain" onClick={() => { setOnlyKeys(new Set(report.added.map(keyOf))); setFilters(NO_FILTERS); setReport(null); }}>{t("lv.rep.show")}</button>}
              <button className="btn go" onClick={() => setReport(null)} autoFocus>{t("lv.rep.ok")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function EditRow({ contact, onSave, onCancel }: { contact: api.Contact; onSave: (c: api.Contact) => void; onCancel: () => void }) {
  const [c, setC] = useState(contact);
  const [day, setDay] = useState(date(contact.startMs));
  const [hm, setHm] = useState(time(contact.startMs));
  const set = (k: keyof api.Contact) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const start = fromLocal(day, hm);
    if (Number.isNaN(start)) return;
    const length = contact.endMs - contact.startMs;
    onSave({ ...c, call: c.call.trim().toUpperCase(), grid: c.grid?.trim().toUpperCase() || null, startMs: start, endMs: start + length });
  };
  const form = "edit-contact";
  return (
    <tr className="editing" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <td><form id={form} onSubmit={submit} /><input form={form} type="date" value={day} onChange={(e) => setDay(e.target.value)} required /><input form={form} type="time" value={hm} onChange={(e) => setHm(e.target.value)} required /></td>
      <td><input form={form} className="mono" value={c.call} onChange={set("call")} required autoFocus size={9} /></td>
      <td className="muted">{t("lv.byCall")}</td>
      <td><input form={form} className="mono" value={c.grid ?? ""} onChange={set("grid")} size={6} pattern="[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?" /></td>
      <td><Select label={t("lv.col.band")} value={c.band} onChange={(band) => setC({ ...c, band })}
        options={[...BANDS.map(([b]): [string, string] => [b, b]), ...(BANDS.some(([b]) => b === c.band) ? [] : [[c.band, c.band] as [string, string]])]} /></td>
      <td><input form={form} className="mono" value={api.modeOf(c)} onChange={(e) => setC({ ...c, mode: e.target.value, submode: null })} size={4} required /></td>
      <td><input form={form} className="mono" value={c.rstSent} onChange={set("rstSent")} size={4} /></td>
      <td><input form={form} className="mono" value={c.rstRcvd} onChange={set("rstRcvd")} size={4} /></td>
      <td className="acts"><button form={form} type="submit" className="primary">{t("lv.save")}</button><button type="button" onClick={onCancel}>{t("lv.cancel")}</button></td>
    </tr>
  );
}

const EditIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" />
  </svg>
);
const TrashIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 7h16" /><path d="M9 7V4.5h6V7" /><path d="M6 7l1 13h10l1-13" /><path d="M10 11v5M14 11v5" />
  </svg>
);
