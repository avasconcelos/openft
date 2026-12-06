import { dayStart } from "./localtime";
/** FT8 dial frequencies, Hz. */
export const BANDS: [band: string, dialHz: number][] = [
  ["160m", 1_840_000], ["80m", 3_573_000], ["60m", 5_357_000], ["40m", 7_074_000],
  ["30m", 10_136_000], ["20m", 14_074_000], ["17m", 18_100_000], ["15m", 21_074_000],
  ["12m", 24_915_000], ["10m", 28_074_000], ["6m", 50_313_000],
];

/** FT4 dial frequencies, Hz (no FT4 on 160 m and 60 m). */
export const FT4_BANDS: [band: string, dialHz: number][] = [
  ["80m", 3_575_000], ["40m", 7_047_500], ["30m", 10_140_000], ["20m", 14_080_000], ["17m", 18_104_000],
  ["15m", 21_140_000], ["12m", 24_919_000], ["10m", 28_180_000], ["6m", 50_318_000],
];

export type FtMode = "FT8" | "FT4";
export const bandsFor = (mode: FtMode = "FT8") => (mode === "FT4" ? FT4_BANDS : BANDS);
/** Where the radio sits for `mode` on `band`, Hz; 0 when that mode is not used there. */
export const dialOf = (band: string, mode: FtMode = "FT8") => bandsFor(mode).find(([b]) => b === band)?.[1] ?? 0;
/** Slot length, ms. */
export const slotMsOf = (mode: FtMode = "FT8") => (mode === "FT4" ? 7_500 : 15_000);

/** Contacts made today, on the local clock (the screen shows local time). */
export const isToday = (ms: number, now = Date.now()) => dayStart(ms) === dayStart(now);

/** Amateur band edges, Hz (widest of the three ITU regions). */
const EDGES: [band: string, lo: number, hi: number][] = [
  ["160m", 1_800_000, 2_000_000], ["80m", 3_500_000, 4_000_000], ["60m", 5_250_000, 5_450_000],
  ["40m", 7_000_000, 7_300_000], ["30m", 10_100_000, 10_150_000], ["20m", 14_000_000, 14_350_000],
  ["17m", 18_068_000, 18_168_000], ["15m", 21_000_000, 21_450_000], ["12m", 24_890_000, 24_990_000],
  ["10m", 28_000_000, 29_700_000], ["6m", 50_000_000, 54_000_000],
];

/** Band of a radio frequency, or null outside the amateur bands. */
export const bandOf = (hz: number) => EDGES.find(([, lo, hi]) => hz >= lo && hz <= hi)?.[0] ?? null;

/** "21074000" -> "21.074.000" */
export const formatHz = (hz: number) => Math.round(hz).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
