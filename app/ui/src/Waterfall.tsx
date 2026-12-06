import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Row } from "./history";
import { hideTip, showText } from "./Tip";
import type { WorkedState } from "./worked";
import { F0, F1, freqAt, palette, PALETTES, xOf } from "./waterfall-math";

/** dB above the line's noise floor that maps to the strongest colour. */
const RANGE_DB = 25;

interface Props {
  /** Slot length, s (15 FT8, 7.5 FT4). */
  slotS: number;
  /** Latest spectrum line is pushed here by the parent. */
  subscribe: (draw: (binHz: number, bins: number[]) => void) => () => void;
  theme: string;
  /** Waterfall palette id (see PALETTES). */
  colors: string;
  rxHz: number;
  txHz: number;
  markers: Row[];
  /** How each marked station relates to the log (a stripe, explained on hover). */
  worked: (r: Row) => { state: WorkedState; tip: string } | null;
  onPick: (freq: number, shift: boolean) => void;
  onMarker: (call: string) => void;
}

export function Waterfall({ slotS, subscribe, theme, colors, rxHz, txHz, markers, worked, onPick, onMarker }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(1000);
  const [left, setLeft] = useState(slotS);

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    const css = getComputedStyle(document.documentElement);
    const chosen = PALETTES.find((p) => p.id === colors)?.stops ?? [];
    const pal = palette(chosen.length ? chosen : ["--wf0", "--wf1", "--wf2"].map((v) => css.getPropertyValue(v).trim()));
    const resize = () => {
      // draw at the screen's real resolution, not stretched CSS pixels
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(cv.clientWidth * dpr);
      cv.height = Math.round(cv.clientHeight * dpr);
      setWidth(cv.clientWidth);
      ctx.fillStyle = `rgb(${pal[0].join(",")})`;
      ctx.fillRect(0, 0, cv.width, cv.height);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    const unsubscribe = subscribe((binHz, bins) => {
      const w = cv.width;
      ctx.drawImage(cv, 0, 0, w, cv.height - 1, 0, 1, w, cv.height - 1);
      const floor = [...bins].sort((a, b) => a - b)[Math.floor(bins.length / 2)];
      const line = ctx.createImageData(w, 1);
      for (let x = 0; x < w; x++) {
        const v = bins[Math.min(bins.length - 1, Math.round(freqAt(x, w) / binHz))] - floor;
        const c = pal[Math.max(0, Math.min(255, Math.round((v / RANGE_DB) * 255)))];
        line.data.set([c[0], c[1], c[2], 255], x * 4);
      }
      ctx.putImageData(line, 0, 0);
    });
    return () => {
      ro.disconnect();
      unsubscribe();
    };
  }, [subscribe, theme, colors]);

  useEffect(() => {
    const id = setInterval(() => setLeft(slotS - ((Date.now() / 1000) % slotS)), 250);
    return () => clearInterval(id);
  }, [slotS]);

  const pick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.round(freqAt(e.clientX - r.left, r.width));
    onPick(Math.max(F0, Math.min(F1, f)), e.shiftKey);
  };

  return (
    <div className="wf-wrap">
      <canvas className="wf" ref={canvas} onPointerDown={pick} aria-label={t("wf.label")} />
      {markers.map((m) => {
        const w = worked(m);
        return (
          <button key={m.info.call! + m.freq} className={`marker k-${m.info.kind}${w ? ` w-${w.state}` : ""}`} style={{ left: xOf(m.freq, width) }} onClick={() => onMarker(m.info.call!)}
            onMouseEnter={w ? (e) => showText(e, w.tip) : undefined} onMouseLeave={hideTip}>
            {m.info.call}
          </button>
        );
      })}
      <div className="fline rx" style={{ left: xOf(rxHz, width) }} />
      <div className="fline tx" style={{ left: xOf(txHz, width) }} />
      <div className="clock" title={t("wf.clock")}>
        <svg viewBox="0 0 36 36">
          <circle cx="18" cy="18" r="15" fill="none" stroke="var(--line)" strokeWidth="3" />
          <circle cx="18" cy="18" r="15" fill="none" stroke="var(--accent)" strokeWidth="3" strokeDasharray="94.25" strokeDashoffset={(94.25 * (1 - left / slotS)).toFixed(2)} />
        </svg>
        <span className="t">{Math.ceil(left)}</span>
      </div>
      <div className="wf-scale mono" style={{ position: "relative", height: 16 }}>
        {[500, 1000, 1500, 2000, 2500].map((f) => (
          <span key={f} style={{ position: "absolute", left: xOf(f, width), transform: "translateX(-50%)" }}>
            {f}
          </span>
        ))}
      </div>
    </div>
  );
}
