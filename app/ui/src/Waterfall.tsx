import { t } from "./i18n";
import { memo, useEffect, useRef, useState } from "react";
import type { Row } from "./history";
import { hideTip, showText } from "./Tip";
import type { WorkedState } from "./worked";
import { blur, freqAt, level, lineTags, median, packed, palette, PALETTES, resample, smooth, SPANS, startAt, xOf, type LineTag, type Span } from "./waterfall-math";

/** Fine tuning of the picture, kept between runs (advanced mode). */
interface Tune {
  /** Rows drawn per spectrum line: slow merges two lines into one row, fast draws two rows. */
  speed: "slow" | "normal" | "fast";
  /** dB above the noise floor that reach the strongest colour. */
  contrast: number;
  /** dB added to every value: lifts or lowers the noise floor. */
  brightness: number;
  /** Index in SPANS. */
  span: number;
}
const TUNE: Tune = { speed: "normal", contrast: 18, brightness: 0, span: 0 };
const loadTune = (): Tune => {
  try {
    return { ...TUNE, ...JSON.parse(localStorage.getItem("openft-wf-tune") ?? "{}") };
  } catch {
    return TUNE;
  }
};
/** How much of the last line each new one keeps: steadier noise, same signals. */
const KEEP = 0.6;

interface Props {
  /** Shows the fine-tuning controls. */
  advanced: boolean;
  /** Slot length, s (15 FT8, 7.5 FT4). */
  slotS: number;
  /** How wide a signal is, Hz: the RX and TX bands are drawn this wide. */
  bw: number;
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
  /** A click moves the TX line; a right click the RX; Shift+click both; dragging a tag moves its line, or both. */
  onPick: (freq: number, which: LineTag["which"]) => void;
  // a click on a call heard on the band: RX goes to it and it becomes the station picked
  onMarker: (call: string, freq: number) => void;
  /** A contact is running: clicks are turned down (App says why). */
  locked: boolean;
}

/** One line drawn this often: lines arrive two at a time, 4 times a second (session.rs), and are drawn one by one so the picture moves smoothly. */
const DRAW_EVERY_MS = 125;

// memo: the level and the radio's readings change every second and do not touch the waterfall
export const Waterfall = memo(function Waterfall({ advanced, slotS, bw, subscribe, theme, colors, rxHz, txHz, markers, worked, onPick, onMarker, locked }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(1000);
  const [tune, setTune] = useState(loadTune);
  const [tuning, setTuning] = useState(false);
  const tuneRef = useRef(tune);
  tuneRef.current = tune;
  const span: Span = SPANS[tune.span] ?? SPANS[0];
  const change = (patch: Partial<Tune>) => {
    const next = { ...tune, ...patch };
    setTune(next);
    if (patch === TUNE) localStorage.removeItem("openft-wf-tune");
    else localStorage.setItem("openft-wf-tune", JSON.stringify(next));
  };
  const repaint = useRef<() => void>(undefined);
  // new contrast or brightness recolours the whole picture at once, not only the lines to come
  useEffect(() => repaint.current?.(), [tune.contrast, tune.brightness]);

  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    const css = getComputedStyle(document.documentElement);
    const chosen = PALETTES.find((p) => p.id === colors)?.stops ?? [];
    const pal = palette(chosen.length ? chosen : ["--wf0", "--wf1", "--wf2"].map((v) => css.getPropertyValue(v).trim()));
    const pal32 = packed(pal);
    const resize = () => {
      // draw at the screen's real resolution, not stretched CSS pixels
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(cv.clientWidth * dpr);
      cv.height = Math.round(cv.clientHeight * dpr);
      setWidth(cv.clientWidth);
      history.length = 0;
      ctx.fillStyle = `rgb(${pal[0].join(",")})`;
      ctx.fillRect(0, 0, cv.width, cv.height);
    };
    /** Lines on screen, newest first, kept to recolour them when the tuning changes. */
    const history: { v: Float32Array; floor: number; rows: number }[] = [];
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    let last: Float32Array | null = null;
    let floor: number | null = null;
    let pending: Float32Array | null = null;
    /** Paints `lines`, newest at the top, into `img`. */
    const paint = (img: ImageData, lines: typeof history) => {
      const { contrast, brightness } = tuneRef.current;
      const w = img.width;
      const px = new Uint32Array(img.data.buffer);
      let y = 0;
      for (const { v, floor: fl, rows } of lines) {
        for (let x = 0; x < w; x++) {
          const c = pal32[level(v[x], fl, contrast, brightness)];
          for (let r = 0; r < rows && y + r < img.height; r++) px[(y + r) * w + x] = c;
        }
        y += rows;
        if (y >= img.height) break;
      }
    };
    /** Lines heard since the last draw, oldest first. */
    let queued: typeof history = [];
    const row = (v: Float32Array, rows: number) => {
      queued.push({ v, floor: floor ?? 0, rows });
    };
    // one line per tick, or all at once if they piled up (the window was hidden): never falls behind
    const draw = () => {
      if (!queued.length) return;
      const w = cv.width;
      const take = queued.length > 4 ? queued.length : 1;
      // newest first, as on screen; lines made for a width the window no longer has are dropped
      const fresh = queued.splice(0, take).reverse().filter((e) => e.v.length === w);
      if (!fresh.length) return;
      const rows = Math.min(cv.height, fresh.reduce((n, e) => n + e.rows, 0));
      history.unshift(...fresh);
      let total = 0;
      const keepN = history.findIndex((h) => (total += h.rows) >= cv.height);
      if (keepN >= 0) history.length = keepN + 1;
      ctx.drawImage(cv, 0, 0, w, cv.height - rows, 0, rows, w, cv.height - rows);
      const lines = ctx.createImageData(w, rows);
      paint(lines, fresh);
      ctx.putImageData(lines, 0, 0);
    };
    const drawing = setInterval(draw, DRAW_EVERY_MS);
    repaint.current = () => {
      if (!history.length) return;
      const img = ctx.getImageData(0, 0, cv.width, cv.height);
      paint(img, history);
      ctx.putImageData(img, 0, 0);
    };
    const unsubscribe = subscribe((binHz, bins) => {
      const t = tuneRef.current;
      const px = smooth(last, resample(blur(bins), binHz, cv.width, SPANS[t.span] ?? SPANS[0]), KEEP);
      last = px;
      // a steady floor: no light and dark stripes from line to line
      const f = median(px);
      floor = floor === null ? f : floor * 0.9 + f * 0.1;
      if (t.speed === "slow") {
        if (!pending) return void (pending = px);
        const both = px.map((v, i) => (v + pending![i]) / 2);
        pending = null;
        return row(both, 1);
      }
      row(px, t.speed === "fast" ? 2 : 1);
    });
    return () => {
      clearInterval(drawing);
      ro.disconnect();
      unsubscribe();
      repaint.current = undefined;
    };
  }, [subscribe, theme, colors, tune.span]);


  const freqAtX = (clientX: number) => {
    const r = canvas.current!.getBoundingClientRect();
    // the middle of the signal goes where the pointer is
    return startAt(freqAt(clientX - r.left, r.width, span), bw, span);
  };
  const pick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    onPick(freqAtX(e.clientX), e.shiftKey ? "both" : e.button === 2 ? "rx" : "tx");
  };
  const drag = (which: LineTag["which"]) => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) => onPick(freqAtX(ev.clientX), which);
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; el.onpointerup = null; };
  };

  return (
    <div className={`wf-wrap${locked ? " locked" : ""}`}>
      <canvas className="wf" ref={canvas} onPointerDown={pick} onContextMenu={(e) => e.preventDefault()} aria-label={t("wf.label")} />
      {markers.map((m) => {
        const w = worked(m);
        return (
          <button key={m.info.call! + m.freq} className={`marker k-${m.info.kind}${w ? ` w-${w.state}` : ""}`} style={{ left: xOf(m.freq + bw / 2, width, span) }} onClick={() => onMarker(m.info.call!, m.freq)}
            onMouseEnter={w ? (e) => showText(e, w.tip) : undefined} onMouseLeave={hideTip}>
            {m.info.call}
          </button>
        );
      })}
      {/* where each signal goes: from its frequency up, as wide as an FT8/FT4 signal */}
      {([["rx", rxHz], ["tx", txHz]] as const).map(([k, hz]) => (
        <div key={k} className={`fband ${k}`} style={{ left: xOf(hz, width, span), width: Math.max(2, xOf(hz + bw, width, span) - xOf(hz, width, span)) }} />
      ))}
      {lineTags(rxHz, txHz, width, span, bw).map((tag) => (
        <button type="button" key={tag.which} className={`ftag ${tag.which}`} style={{ left: tag.x }} onPointerDown={drag(tag.which)}
          onContextMenu={(e) => e.preventDefault()} data-tip={t("wf.dragTag")} aria-label={t("wf.dragTag")}>
          {tag.which === "both" ? "RX/TX" : tag.which.toUpperCase()}
        </button>
      ))}
      {advanced && (
        <div className="wf-tune">
          <button type="button" className="gear" aria-expanded={tuning} aria-label={t("wf.tune")} data-tip={t("wf.tune")} onClick={() => setTuning(!tuning)}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" />
            </svg>
          </button>
          {tuning && <TunePanel tune={tune} onChange={change} onClose={() => setTuning(false)} />}
        </div>
      )}
      <SlotClock slotS={slotS} />
      <div className="wf-scale mono" style={{ position: "relative", height: 16 }}>
        {ticks(span).map((f) => (
          <span key={f} style={{ position: "absolute", left: xOf(f, width, span), transform: "translateX(-50%)" }}>
            {f}
          </span>
        ))}
      </div>
    </div>
  );
});

/** Scale marks inside the span: every 500 Hz, or 250 Hz when zoomed in. */
function ticks([f0, f1]: Span): number[] {
  const step = f1 - f0 > 1500 ? 500 : 250;
  const out: number[] = [];
  for (let f = Math.ceil((f0 + 1) / step) * step; f < f1; f += step) out.push(f);
  return out;
}

function TunePanel({ tune, onChange, onClose }: { tune: Tune; onChange: (p: Partial<Tune>) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.parentElement?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), onClose());
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [onClose]);
  const seg = <T extends string | number>(value: T, options: [T, string][], set: (v: T) => void, label: string) => (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => <button type="button" key={String(v)} aria-pressed={v === value} onClick={() => set(v)}>{text}</button>)}
    </div>
  );
  return (
    <div className="tune-panel" ref={box} role="dialog" aria-label={t("wf.tune")}>
      <span>{t("wf.speed")}</span>
      {seg(tune.speed, [["slow", t("wf.slow")], ["normal", t("wf.normal")], ["fast", t("wf.fast")]], (speed) => onChange({ speed }), t("wf.speed"))}
      <span>{t("wf.contrast")}</span>
      <div className="range"><input type="range" min={8} max={45} value={tune.contrast} onChange={(e) => onChange({ contrast: Number(e.target.value) })} aria-label={t("wf.contrast")} /><span className="mono">{tune.contrast} dB</span></div>
      <span>{t("wf.brightness")}</span>
      <div className="range"><input type="range" min={-10} max={15} value={tune.brightness} onChange={(e) => onChange({ brightness: Number(e.target.value) })} aria-label={t("wf.brightness")} /><span className="mono">{tune.brightness > 0 ? "+" : ""}{tune.brightness} dB</span></div>
      <span>{t("wf.span")}</span>
      {seg(tune.span, SPANS.map((sp, i): [number, string] => [i, `${sp[0]}–${sp[1]}`]), (span) => onChange({ span }), t("wf.span"))}
      <button type="button" className="reset" onClick={() => onChange(TUNE)}>{t("wf.reset")}</button>
    </div>
  );
}

/** Time left in the slot. Its own component: ticking 4 times a second redraws only this. */
function SlotClock({ slotS }: { slotS: number }) {
  const [left, setLeft] = useState(slotS);
  useEffect(() => {
    const id = setInterval(() => setLeft(slotS - ((Date.now() / 1000) % slotS)), 250);
    return () => clearInterval(id);
  }, [slotS]);
  return (
    <div className="clock" title={t("wf.clock")}>
      <svg viewBox="0 0 36 36">
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--line)" strokeWidth="3" />
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--accent)" strokeWidth="3" strokeDasharray="94.25" strokeDashoffset={(94.25 * (1 - left / slotS)).toFixed(2)} />
      </svg>
      <span className="t">{Math.ceil(left)}</span>
    </div>
  );
}
