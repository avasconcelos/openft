// Times are kept and sent in UTC (the log, ADIF, om-logger); the screen shows
// the person's own clock.

const two = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" on the local clock. */
export const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** "HH:MM" on the local clock. */
export const localHm = (ms: number) => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
/** "HH:MM:SS" on the local clock. */
export const localHms = (ms: number) => `${localHm(ms)}:${two(new Date(ms).getSeconds())}`;
/** Local midnight that starts the day of `ms`. */
export const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
/** Ms of a local "YYYY-MM-DD" and "HH:MM" (NaN when invalid). */
export const fromLocal = (day: string, hm = "00:00") => Date.parse(`${day}T${hm}:00`);
