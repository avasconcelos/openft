import { useRef } from "react";

/** The value (0–100) at height `y` of a track running from `top` to `bottom`; up is more. */
export function valueAt(y: number, top: number, bottom: number): number {
  if (bottom <= top) return 0;
  return Math.round(Math.min(100, Math.max(0, ((bottom - y) / (bottom - top)) * 100)));
}

/** The value after a key press, or null for keys the slider ignores. */
export function valueAfterKey(v: number, key: string): number | null {
  const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[key];
  if (step !== undefined) return Math.min(100, Math.max(0, v + step));
  if (key === "Home") return 0;
  if (key === "End") return 100;
  return null;
}

/**
 * A vertical 0–100 slider drawn by hand: WebKitGTK's vertical range input
 * depends on its version (older ones draw it sideways and it can't be moved).
 */
export function VSlider({ value, onChange, label, className = "" }: { value: number; onChange: (v: number) => void; label: string; className?: string }) {
  const track = useRef<HTMLDivElement>(null);
  const set = (y: number) => {
    const r = track.current?.getBoundingClientRect();
    if (r) onChange(valueAt(y, r.top, r.bottom));
  };
  return (
    <div className={`vslider ${className}`} role="slider" tabIndex={0} aria-label={label} aria-orientation="vertical"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}%`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); set(e.clientY); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) set(e.clientY); }}
      onKeyDown={(e) => { const v = valueAfterKey(value, e.key); if (v !== null) { e.preventDefault(); onChange(v); } }}
      // the wheel only moves it once clicked: scrolling past it must not change the TX level
      onWheel={(e) => document.activeElement === e.currentTarget && onChange(Math.min(100, Math.max(0, value + (e.deltaY < 0 ? 1 : -1))))}>
      <div className="track" ref={track}>
        <div className="fill" style={{ height: `${value}%` }} />
        <div className="thumb" style={{ bottom: `${value}%` }} />
      </div>
    </div>
  );
}
