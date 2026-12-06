import { useEffect, useRef, useState, type ReactNode } from "react";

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
      <button className={className} aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>{label}</button>
      {open && (
        <div role="menu">
          {items.map((it, i) => it === "-" ? <hr key={i} /> : (
            <button key={it[0]} role={hasChecks && it[2] !== undefined ? "menuitemradio" : "menuitem"} aria-checked={it[2]} onClick={() => { setOpen(false); it[1](); }}>
              {hasChecks && <span className="check" aria-hidden>{it[2] ? "✓" : ""}</span>}{it[0]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A themed drop-down choice (native select popups ignore the theme). */
export function Select({ value, options, onChange, label }: { value: string; options: [value: string, text: string][]; onChange: (v: string) => void; label: string }) {
  const current = options.find(([v]) => v === value)?.[1] ?? value;
  return (
    <Menu align="left" className="pick select" title={label}
      label={<><span className="cur">{current}</span><span className="chev" aria-hidden>▾</span></>}
      items={options.map(([v, text]): Item => [text, () => onChange(v), v === value])} />
  );
}
