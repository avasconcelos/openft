/** Frequency span drawn on the waterfall, in Hz. */
export const F0 = 200;
export const F1 = 3000;

export const xOf = (freq: number, width: number) => ((freq - F0) / (F1 - F0)) * width;
export const freqAt = (x: number, width: number) => F0 + (x / width) * (F1 - F0);

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

/** 256 colours blending the theme's three waterfall colours (quiet, signal, strong). */
export function palette(colors: [string, string, string]): Rgb[] {
  const [c0, c1, c2] = colors.map(rgb);
  return Array.from({ length: 256 }, (_, k) => {
    const v = k / 255;
    const [a, b, t] = v < 0.5 ? [c0, c1, v * 2] : [c1, c2, (v - 0.5) * 2];
    return a.map((x, i) => Math.round(x + (b[i] - x) * t)) as Rgb;
  });
}
