/** FT8 dial frequencies, Hz. */
export const BANDS: [band: string, dialHz: number][] = [
  ["160m", 1_840_000], ["80m", 3_573_000], ["60m", 5_357_000], ["40m", 7_074_000],
  ["30m", 10_136_000], ["20m", 14_074_000], ["17m", 18_100_000], ["15m", 21_074_000],
  ["12m", 24_915_000], ["10m", 28_074_000], ["6m", 50_313_000],
];

export const dialOf = (band: string) => BANDS.find(([b]) => b === band)?.[1] ?? 0;

/** Contacts made on the current UTC day (the day loggers use). */
export const isToday = (ms: number, now = Date.now()) => Math.floor(ms / 86_400_000) === Math.floor(now / 86_400_000);
