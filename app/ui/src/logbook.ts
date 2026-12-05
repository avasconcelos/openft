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
