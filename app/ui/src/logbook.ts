import type { Contact } from "./api";
import { countryName } from "./country";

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
  const value = (c: Contact) => key === "country" ? (c.country ? countryName(c.country, c.flag) : "") : (c[key] ?? "");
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
  /** "YYYY-MM-DD" (UTC), for period "range"; empty = open. */
  from: string;
  to: string;
  /** Empty = any. */
  band: string;
  mode: string;
  /** cty.dat name; empty = any. */
  country: string;
}

export const NO_FILTERS: Filters = { q: "", period: "all", from: "", to: "", band: "", mode: "", country: "" };

const DAY = 86_400_000;

/** [from, to) in ms for a period, UTC days like the log. */
export function periodRange(f: Filters, now = Date.now()): [number, number] {
  const today = Math.floor(now / DAY) * DAY;
  switch (f.period) {
    case "today": return [today, Infinity];
    case "7d": return [today - 6 * DAY, Infinity];
    case "30d": return [today - 29 * DAY, Infinity];
    case "year": return [Date.UTC(new Date(now).getUTCFullYear(), 0, 1), Infinity];
    case "range": return [f.from ? Date.parse(`${f.from}T00:00:00Z`) : -Infinity, f.to ? Date.parse(`${f.to}T00:00:00Z`) + DAY : Infinity];
    default: return [-Infinity, Infinity];
  }
}

export function applyFilters(list: Contact[], f: Filters, now = Date.now()): Contact[] {
  const [from, to] = periodRange(f, now);
  const mode = f.mode.toUpperCase();
  const narrowed = list.filter((c) =>
    c.startMs >= from && c.startMs < to &&
    (!f.band || c.band === f.band) &&
    (!mode || c.mode.toUpperCase() === mode) &&
    (!f.country || c.country === f.country));
  return search(narrowed, f.q);
}

/** Stable identity of a contact (survives saving the log). */
export const keyOf = (c: Contact) => `${c.call}|${c.band}|${c.mode.toUpperCase()}|${c.startMs}`;

/** Bands, modes and countries present in the log, for the filter menus. */
export function choices(list: Contact[]) {
  const bands = new Set<string>(), modes = new Set<string>(), countries = new Map<string, string | null | undefined>();
  for (const c of list) {
    if (c.band) bands.add(c.band);
    if (c.mode) modes.add(c.mode.toUpperCase());
    if (c.country) countries.set(c.country, c.flag);
  }
  const order = (b: string) => -(Number.parseFloat(b) * (b.endsWith("cm") ? 0.01 : 1) || 0);
  return {
    bands: [...bands].sort((a, b) => order(a) - order(b)),
    modes: [...modes].sort(),
    countries: [...countries].map(([name, flag]) => ({ name, flag, label: countryName(name, flag) })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}
