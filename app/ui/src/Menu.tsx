import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "./i18n";

/** A menu entry: [text, action, checked?], or "-" for a separator. */
export type Item = [string, () => void, boolean?] | "-";

/** A button that opens a list of actions, styled with the theme (native menus are not). */
export function Menu({ label, items, align = "right", className = "ghost", title }: { label: ReactNode; items: Item[]; align?: "left" | "right" | "center"; className?: string; title?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    // focus the checked entry (or the first) so arrows and Enter work
    box.current?.querySelector<HTMLButtonElement>('[aria-checked="true"], [role^="menuitem"]')?.focus();
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = [...(box.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
  };
  const hasChecks = items.some((it) => it !== "-" && it[2] !== undefined);
  return (
    <div className={`menu ${align}`} ref={box} onKeyDown={move}>
      <button type="button" className={className} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>{label}</button>
      {open && (
        <div role="menu">
          {items.map((it, i) => it === "-" ? <hr key={i} /> : (
            <button type="button" key={i} role={hasChecks && it[2] !== undefined ? "menuitemradio" : "menuitem"} aria-checked={it[2]} onClick={() => { setOpen(false); it[1](); }}>
              {hasChecks && <span className="check" aria-hidden>{it[2] ? "✓" : ""}</span>}{it[0]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Extra lines of a choice: a grey note on the right, a warning below. */
export interface OptExtra { note?: string; warn?: string }
/** A choice, or a heading that groups the choices after it. */
export type Opt = [value: string, text: string, extra?: OptExtra] | { group: string };
type Choice = Exclude<Opt, { group: string }>;

/** Choices whose text has `q`, with the headings of their groups. */
export function filterOpts(options: Opt[], q: string): Opt[] {
  const needle = q.trim().toLocaleLowerCase();
  if (!needle) return options;
  const out: Opt[] = [];
  let heading: { group: string } | null = null;
  let groupHit = false;
  for (const o of options) {
    if (!Array.isArray(o)) {
      heading = o;
      groupHit = o.group.toLocaleLowerCase().includes(needle);
      continue;
    }
    if (groupHit || o[1].toLocaleLowerCase().includes(needle)) {
      if (heading) { out.push(heading); heading = null; }
      out.push(o);
    }
  }
  return out;
}

/**
 * The drop-down choice used everywhere, styled with the theme (native select
 * popups ignore it). `search` adds a filter box for long lists; `wide` fills
 * the width of a form.
 */
export function Select({ value, options, onChange, label, search = false, wide = false, placeholder }: {
  value: string; options: Opt[]; onChange: (v: string) => void; label: string; search?: boolean; wide?: boolean; placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => filterOpts(options, q), [options, q]);
  const chosen = options.find((o): o is Choice => Array.isArray(o) && o[0] === value);
  const current = chosen?.[1] ?? (value || placeholder || "");
  const close = () => { setOpen(false); setQ(""); };
  // the list floats over everything, so a scrolling form or modal never cuts it;
  // it opens upwards when there is more room above
  const [place, setPlace] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open) return;
    const r = box.current!.querySelector(".pick")!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 260 && r.top > below;
    setPlace({
      position: "fixed", left: r.left, right: "auto", transform: "none", minWidth: r.width, zIndex: 60,
      top: up ? "auto" : r.bottom + 6, bottom: up ? window.innerHeight - r.top + 6 : "auto",
      maxHeight: Math.min(420, (up ? r.top : below) - 16),
    });
    // a scroll or resize elsewhere would leave it floating in the wrong place
    const away = (e: Event) => !(e.target instanceof Node && box.current?.querySelector('[role="menu"]')?.contains(e.target)) && close();
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => { window.removeEventListener("scroll", away, true); window.removeEventListener("resize", away); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (v: string) => { close(); onChange(v); box.current?.querySelector<HTMLButtonElement>(".pick")?.focus(); };
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && close();
    window.addEventListener("mousedown", away);
    const checked = box.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    checked?.scrollIntoView({ block: "center" });
    (search ? box.current?.querySelector<HTMLInputElement>("input.find") : checked ?? box.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]'))?.focus();
    return () => window.removeEventListener("mousedown", away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "Enter" && (e.target as HTMLElement).classList.contains("find")) {
      e.preventDefault();
      const first = shown.find((o): o is Choice => Array.isArray(o));
      if (first) pick(first[0]);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (!open) return setOpen(true);
    const list = [...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[i < 0 ? 0 : (i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
  };
  return (
    <div className={`menu left${wide ? " wide" : ""}`} ref={box} onKeyDown={keys}>
      <button type="button" className="pick select" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${current}`} title={label} onClick={() => (open ? close() : setOpen(true))}>
        <span className="cur">{current}</span>{chosen?.[2]?.note && <small className="note">{chosen[2].note}</small>}<span className="chev" aria-hidden>▾</span>
      </button>
      {open && (
        <div role="menu" aria-label={label} style={place}>
          {search && <input className="find" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("sel.find")} aria-label={t("sel.find")} />}
          {shown.map((o, i) => Array.isArray(o) ? (
            <button type="button" key={i} role="menuitemradio" aria-checked={o[0] === value} onClick={() => pick(o[0])}>
              <span className="check" aria-hidden>{o[0] === value ? "✓" : ""}</span>{o[1]}
              {o[2]?.note && <small className="note">{o[2].note}</small>}
              {o[2]?.warn && <small className="warn">{o[2].warn}</small>}
            </button>
          ) : <div key={i} className="group" role="presentation">{o.group}</div>)}
          {shown.length === 0 && <div className="none">{t("sel.none")}</div>}
        </div>
      )}
    </div>
  );
}
