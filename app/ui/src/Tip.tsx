import { useState } from "react";
import { describe, type Info } from "./message";

type Tip = { text: string; cls: string; x: number; y: number } | null;
let setTipGlobal: (t: Tip) => void = () => {};

export function showTip(e: React.MouseEvent, info: Info) {
  const r = e.currentTarget.getBoundingClientRect();
  setTipGlobal({ text: describe(info), cls: `tag k-${info.kind}`, x: r.left, y: r.bottom + 6 });
}
/** A plain tooltip, menu-style. */
export function showText(e: React.MouseEvent, text: string) {
  const r = e.currentTarget.getBoundingClientRect();
  setTipGlobal({ text, cls: "plain", x: r.left, y: r.bottom + 6 });
}
export function hideTip() {
  setTipGlobal(null);
}

/** One tooltip for the whole window, in the theme's colours. */
export function TipLayer() {
  const [tip, setTip] = useState<Tip>(null);
  setTipGlobal = setTip;
  if (!tip) return null;
  const x = Math.min(tip.x, window.innerWidth - 340);
  const below = tip.y + 80 < window.innerHeight;
  return (
    <span className={`tip ${tip.cls}`} role="tooltip" style={below ? { left: x, top: tip.y } : { left: x, bottom: window.innerHeight - tip.y + 30 }}>
      {tip.text}
    </span>
  );
}
