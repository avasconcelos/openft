import type { Key } from "./i18n";
/** Frequency span drawn on the waterfall, in Hz. */
export const F0 = 200;
export const F1 = 3000;

export const xOf = (freq: number, width: number) => ((freq - F0) / (F1 - F0)) * width;
export const freqAt = (x: number, width: number) => F0 + (x / width) * (F1 - F0);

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
