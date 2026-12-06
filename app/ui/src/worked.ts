import type { Contact } from "./api";
import { locale, t } from "./i18n";

/**
 * How a heard station relates to the log:
 * - `country`: its country was never contacted
 * - `call`: the station was never contacted
 * - `band`: contacted, but not on this band and mode (only when marking per band)
 * - `dupe`: already contacted (on this band and mode, or anywhere)
 */
export type WorkedState = "country" | "call" | "band" | "dupe";
/** What counts as already contacted: on any band, or on this band and mode. */
export type WorkedScope = "any" | "band";

export interface WorkedIndex {
  /** Latest contact with each call. */
  calls: Map<string, Contact>;
  /** Latest contact with each call on each band and mode. */
  byBand: Map<string, Contact>;
  countries: Set<string>;
}

const norm = (call: string) => call.replace(/[<>]/g, "").trim().toUpperCase();
const bandKey = (call: string, band: string, mode: string) => `${call}|${band}|${mode.toUpperCase()}`;
const later = (map: Map<string, Contact>, k: string, c: Contact) => {
  const had = map.get(k);
  if (!had || had.startMs < c.startMs) map.set(k, c);
};

export function indexLog(log: Contact[]): WorkedIndex {
  const idx: WorkedIndex = { calls: new Map(), byBand: new Map(), countries: new Set() };
  for (const c of log) {
    const call = norm(c.call);
    later(idx.calls, call, c);
    later(idx.byBand, bandKey(call, c.band, c.mode), c);
    if (c.country) idx.countries.add(c.country);
  }
  return idx;
}

export function workedState(
  idx: WorkedIndex, call: string | null | undefined, country: string | null | undefined,
  band: string, mode: string, scope: WorkedScope,
): { state: WorkedState; last?: Contact } | null {
  if (!call) return null;
  const k = norm(call);
  const here = idx.byBand.get(bandKey(k, band, mode));
  const any = idx.calls.get(k);
  if (scope === "band" && here) return { state: "dupe", last: here };
  if (any) return { state: scope === "band" ? "band" : "dupe", last: any };
  if (country && !idx.countries.has(country)) return { state: "country" };
  return { state: "call" };
}

/** The tooltip for a state: what the colour means, and the last contact. */
export function workedTip(w: { state: WorkedState; last?: Contact }, country: string): string {
  const last = w.last && { band: w.last.band, mode: w.last.mode, date: new Date(w.last.startMs).toLocaleDateString(locale(), { timeZone: "UTC" }) };
  if (w.state === "country") return t("worked.country", { country });
  if (w.state === "call") return t("worked.call");
  if (w.state === "band") return t("worked.band", last ?? {});
  return t("worked.dupe", last ?? {});
}
