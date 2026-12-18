import { modeOf, type Contact } from "./api";
import { countryName } from "./country";
import { dayStart, fromLocal } from "./localtime";

export type SortKey = "startMs" | "call" | "country" | "grid" | "band" | "mode";

/** Contacts whose call, country (either language), grid or band contain `q`. */
export function search(list: Contact[], q: string): Contact[] {
  const t = q.trim().toLowerCase();
  if (!t) return list;
  return list.filter((c) =>
    [c.call, c.country, c.country && countryName(c.country, c.flag), c.grid, c.band]
      .some((v) => v?.toLowerCase().includes(t)));
}

export function sortBy(list: Contact[], key: SortKey, dir: "asc" | "desc"): Contact[] {
  const value = (c: Contact) => key === "country" ? (c.country ? countryName(c.country, c.flag) : "") : key === "mode" ? modeOf(c) : (c[key] ?? "");
  const sign = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    const x = value(a), y = value(b);
    return sign * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)));
  });
}

export type Period = "all" | "today" | "7d" | "30d" | "year" | "range";

export interface Filters {
  q: string;
  period: Period;
  /** "YYYY-MM-DD" (local), for period "range"; empty = open. */
  from: string;
  to: string;
  /** Empty = any. */
  band: string;
  mode: string;
  /** cty.dat name; empty = any. */
  country: string;
}

export const NO_FILTERS: Filters = { q: "", period: "all", from: "", to: "", band: "", mode: "", country: "" };

/** Local midnight `n` days before the day of `ms` (DST-safe). */
const daysBack = (ms: number, n: number) => { const d = new Date(dayStart(ms)); d.setDate(d.getDate() - n); return d.getTime(); };

/** [from, to) in ms for a period, in local days like the screen. */
export function periodRange(f: Filters, now = Date.now()): [number, number] {
  switch (f.period) {
    case "today": return [dayStart(now), Infinity];
    case "7d": return [daysBack(now, 6), Infinity];
    case "30d": return [daysBack(now, 29), Infinity];
    case "year": return [new Date(new Date(now).getFullYear(), 0, 1).getTime(), Infinity];
    case "range": return [f.from ? fromLocal(f.from) : -Infinity, f.to ? daysBack(fromLocal(f.to), -1) : Infinity];
    default: return [-Infinity, Infinity];
  }
}

export function applyFilters(list: Contact[], f: Filters, now = Date.now()): Contact[] {
  const [from, to] = periodRange(f, now);
  const mode = f.mode.toUpperCase();
  const narrowed = list.filter((c) =>
    c.startMs >= from && c.startMs < to &&
    (!f.band || c.band === f.band) &&
    (!mode || modeOf(c) === mode) &&
    (!f.country || c.country === f.country));
  return search(narrowed, f.q);
}

/** Stable identity of a contact (survives saving the log). */
export const keyOf = (c: Contact) => `${c.call}|${c.band}|${modeOf(c)}|${c.startMs}`;

/** Bands, modes and countries present in the log, for the filter menus. */
export function choices(list: Contact[]) {
  const bands = new Set<string>(), modes = new Set<string>(), countries = new Map<string, string | null | undefined>();
  for (const c of list) {
    if (c.band) bands.add(c.band);
    if (modeOf(c)) modes.add(modeOf(c));
    if (c.country) countries.set(c.country, c.flag);
  }
  const order = (b: string) => -(Number.parseFloat(b) * (b.endsWith("cm") ? 0.01 : 1) || 0);
  return {
    bands: [...bands].sort((a, b) => order(a) - order(b)),
    modes: [...modes].sort(),
    countries: [...countries].map(([name, flag]) => ({ name, flag, label: countryName(name, flag) })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}
