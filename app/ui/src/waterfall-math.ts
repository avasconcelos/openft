import type { Key } from "./i18n";
/** Frequency span drawn on the waterfall, in Hz. */
export const F0 = 200;
export const F1 = 3000;

/** A frequency span, Hz: what the waterfall shows from left to right. */
export type Span = [f0: number, f1: number];
/** Spans offered as zoom, widest first. */
export const SPANS: Span[] = [[F0, F1], [500, 2500], [1000, 2000]];

export const xOf = (freq: number, width: number, [f0, f1]: Span = [F0, F1]) => ((freq - f0) / (f1 - f0)) * width;
export const freqAt = (x: number, width: number, [f0, f1]: Span = [F0, F1]) => f0 + (x / width) * (f1 - f0);

/**
 * One value per pixel from a spectrum line (`bins` every `binHz` from 0 Hz):
 * blended between neighbouring bins so nothing looks blocky, or the strongest
 * bin when a pixel covers several, so narrow signals never vanish.
 */
export function resample(bins: ArrayLike<number>, binHz: number, width: number, [f0, f1]: Span): Float32Array {
  const out = new Float32Array(width);
  const hzPerPx = width > 1 ? (f1 - f0) / (width - 1) : f1 - f0;
  const last = bins.length - 1;
  for (let x = 0; x < width; x++) {
    const f = f0 + x * hzPerPx;
    if (hzPerPx > binHz) {
      const a = Math.max(0, Math.ceil((f - hzPerPx / 2) / binHz));
      const b = Math.min(last, Math.floor((f + hzPerPx / 2) / binHz));
      let m = -Infinity;
      for (let i = a; i <= b; i++) m = Math.max(m, bins[i]);
      out[x] = m === -Infinity ? bins[Math.min(last, Math.round(f / binHz))] : m;
    } else {
      const pos = Math.min(last, Math.max(0, f / binHz));
      const i = Math.min(last - 1, Math.floor(pos));
      const t = pos - i;
      out[x] = bins[i] * (1 - t) + bins[i + 1] * t;
    }
  }
  return out;
}

/** Each value moves `keep`-weighted toward the new line: steadier noise, signals still show at once. */
export function smooth(prev: Float32Array | null, next: Float32Array, keep: number): Float32Array {
  if (!prev || prev.length !== next.length) return next;
  const out = new Float32Array(next.length);
  for (let i = 0; i < next.length; i++) out[i] = prev[i] * keep + next[i] * (1 - keep);
  return out;
}

/** Where the noise floor sits on the palette: a calm mid colour, as in WSJT-X, not black. */
const FLOOR_AT = 0.18;
/** dB below the floor that fade to the darkest colour. */
const BELOW_DB = 8;

/**
 * Colour index (0–255) of `v` dB. The floor sits at FLOOR_AT; `rangeDb` above it
 * reaches the top (contrast); `offsetDb` lifts everything (brightness).
 */
export function level(v: number, floor: number, rangeDb: number, offsetDb: number): number {
  const d = v - floor + offsetDb;
  const t = d >= 0 ? FLOOR_AT + (d / rangeDb) * (1 - FLOOR_AT) : FLOOR_AT * (1 + d / BELOW_DB);
  return Math.round(Math.pow(Math.max(0, Math.min(1, t)), 0.85) * 255);
}

/** A light 1-2-1 blur across frequency: single-bin noise softens, signals (≈50 Hz wide) keep their height. */
export function blur(v: ArrayLike<number>): Float32Array {
  const n = v.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (v[Math.max(0, i - 1)] + 2 * v[i] + v[Math.min(n - 1, i + 1)]) / 4;
  return out;
}

/** The middle value: the noise floor of a line. */
export function median(v: ArrayLike<number>): number {
  // a typed array sorts by number natively, with no comparator to call
  const s = Float64Array.from(v).sort();
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** The palette as one 32-bit RGBA word per colour, to write a pixel in one go. */
export function packed(pal: [number, number, number][]): Uint32Array {
  const out = new Uint32Array(pal.length);
  const bytes = new Uint8Array(out.buffer);
  pal.forEach(([r, g, b], i) => bytes.set([r, g, b, 255], i * 4));
  return out;
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

/** 256 colours blending the given stops evenly, weakest first. */
export function palette(stops: string[]): Rgb[] {
  const c = stops.map(rgb);
  return Array.from({ length: 256 }, (_, k) => {
    const x = (k / 255) * (c.length - 1);
    const i = Math.min(c.length - 2, Math.floor(x));
    const t = x - i;
    return c[i].map((v, j) => Math.round(v + (c[i + 1][j] - v) * t)) as Rgb;
  });
}

export interface WaterfallPalette {
  id: string;
  /** i18n key of the name. */
  name: Key;
  /** Colour stops, weakest signal first; empty means "use the theme's colours". */
  stops: string[];
}

export const PALETTES: WaterfallPalette[] = [
  { id: "classic", name: "pal.classic", stops: ["#000000", "#00105a", "#0040e0", "#00d8ff", "#ffff40", "#ff3000"] },
  { id: "gray", name: "pal.gray", stops: ["#000000", "#ffffff"] },
  { id: "fire", name: "pal.fire", stops: ["#000000", "#5a0000", "#d02000", "#ff9000", "#ffff90"] },
  { id: "viridis", name: "pal.viridis", stops: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"] },
  { id: "theme", name: "pal.theme", stops: [] },
];

/** Closer than this, in pixels, the RX and TX tags would overlap: one "RX/TX" tag. */
export const TAG_MIN_PX = 36;

export type LineTag = { which: "rx" | "tx" | "both"; x: number };

/** The tags of the RX and TX lines, over the middle of the signal (`bw` Hz wide), merged when the lines are together. */
export function lineTags(rxHz: number, txHz: number, width: number, span: Span, bw: number): LineTag[] {
  const rx = xOf(rxHz + bw / 2, width, span);
  const tx = xOf(txHz + bw / 2, width, span);
  if (Math.abs(rx - tx) < TAG_MIN_PX) return [{ which: "both", x: rx }];
  return [{ which: "rx", x: rx }, { which: "tx", x: tx }];
}

/**
 * How wide a signal is, Hz: a frequency names its lowest tone and the signal
 * goes up from there (FT8: 8 tones 6.25 Hz apart; FT4: 4 tones 20.83 Hz apart).
 */
export const signalHz = (mode: "FT8" | "FT4"): number => (mode === "FT4" ? 4 * 20.833 : 8 * 6.25);

/** The frequency to set when the person clicks `clickHz`: the middle of the signal goes there. */
export function startAt(clickHz: number, bw: number, [f0, f1]: Span): number {
  return Math.max(f0, Math.min(f1 - bw, Math.round(clickHz - bw / 2)));
}
