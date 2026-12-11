import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { newlyBad, worst, type Status } from "./health-state";

/**
 * One status light for the whole station: its color is the worst of all.
 * Hover or focus shows each item; when something fails, the list opens by
 * itself once so the person sees what it was.
 */
export function Health({ items }: { items: Status[] }) {
  const [open, setOpen] = useState(false);
  const before = useRef<Status[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const state = worst(items);

  useEffect(() => {
    if (newlyBad(before.current, items).length) setOpen(true);
    if (state !== "bad") setOpen(false);
    before.current = items;
  }, [items, state]);

  // a click elsewhere or Esc closes the list opened by a failure
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);

  const summary = items.filter((s) => s.state !== "ok").map((s) => s.text).join(". ") || t("health.ok");
  return (
    <div className={`health ${state}${open ? " open" : ""}`} ref={box} role="status" aria-label={summary} tabIndex={0}>
      <i />
      <ul className="pop" aria-hidden>
        {items.map((s) => (
          <li key={s.id} className={s.state}>
            <i /><span className="k">{s.label}</span><span className="v">{s.value}</span>
            {/* what went wrong and what to do, only when something is wrong */}
            {(s.state === "warn" || s.state === "bad") && <small>{s.text}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}
