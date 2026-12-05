import { useEffect, useRef, useState } from "react";

/** The ☰ menu in the top bar. */
export function Menu({ label, items }: { label: string; items: [string, () => void][] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="menu" ref={box}>
      <button className="ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{label} <span aria-hidden>☰</span></button>
      {open && (
        <div role="menu">
          {items.map(([name, act]) => <button key={name} role="menuitem" onClick={() => { setOpen(false); act(); }}>{name}</button>)}
        </div>
      )}
    </div>
  );
}
