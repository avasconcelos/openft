import type { Waiting } from "./answer-queue";

/** Made-up stations calling `myCall`, to see the queue on screen while developing (Ctrl+Shift+F). */
export function demoQueue(myCall: string, nowMs: number): Waiting[] {
  const at = (s: number) => nowMs - s * 1000;
  const rows: [call: string, grid: string, snr: number, ago: number, country: string, flag: string][] = [
    ["LU1XYZ", "GF05", -8, 75, "Argentina", "ar"],
    ["K1ABC", "FN42", -15, 45, "United States", "us"],
    ["JA1XYZ", "PM95", -19, 30, "Japan", "jp"],
    ["EA8ABC", "IL18", -12, 15, "Canary Islands", "ic"],
  ];
  return rows.map(([call, grid, snr, ago, country, flag]) => ({
    call,
    firstMs: at(ago),
    heard: { message: `${myCall} ${call} ${grid}`, snr, freq: 1500, slotMs: at(ago), country, flag },
  }));
}
