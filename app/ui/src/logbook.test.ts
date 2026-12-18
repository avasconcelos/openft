import { describe, expect, it } from "vitest";
import type { Contact } from "./api";
import { applyFilters, choices, keyOf, NO_FILTERS, search, sortBy } from "./logbook";

const c = (call: string, startMs: number, country: string, flag: string, band = "40m"): Contact => ({
  call, grid: null, band, freqHz: 0, mode: "FT8", rstSent: "-10", rstRcvd: "-12", startMs, endMs: startMs,
  myCall: "PY4KS", myGrid: "GH80", country, flag,
});
const LOG = [c("PT7PT", 3, "Brazil", "br"), c("K1ABC", 1, "United States", "us", "20m"), c("JA1XYZ", 2, "Japan", "jp")];

describe("logbook", () => {
  it("finds by call, country in Portuguese or English, and band", () => {
    expect(search(LOG, "k1").map((x) => x.call)).toEqual(["K1ABC"]);
    expect(search(LOG, "japão").map((x) => x.call)).toEqual(["JA1XYZ"]);
    expect(search(LOG, "brazil").map((x) => x.call)).toEqual(["PT7PT"]);
    expect(search(LOG, "20m").map((x) => x.call)).toEqual(["K1ABC"]);
    expect(search(LOG, "  ")).toHaveLength(3);
  });
  it("sorts newest first by default, and by any column", () => {
    expect(sortBy(LOG, "startMs", "desc").map((x) => x.call)).toEqual(["PT7PT", "JA1XYZ", "K1ABC"]);
    expect(sortBy(LOG, "call", "asc").map((x) => x.call)).toEqual(["JA1XYZ", "K1ABC", "PT7PT"]);
    expect(LOG[0].call).toBe("PT7PT"); // the original is untouched
  });
  it("filters by period, band, mode and country", () => {
    const now = Date.UTC(2026, 11, 5, 20, 0);
    const day = 86_400_000;
    const log = [c("A1A", now - 1000, "Brazil", "br"), c("B1B", now - 3 * day, "Japan", "jp", "20m"), c("C1C", now - 40 * day, "Brazil", "br"), c("D1D", new Date(2025, 5, 1, 12).getTime(), "Japan", "jp")];
    const calls = (f: Partial<typeof NO_FILTERS>) => applyFilters(log, { ...NO_FILTERS, ...f }, now).map((x) => x.call);
    expect(calls({})).toEqual(["A1A", "B1B", "C1C", "D1D"]);
    expect(calls({ period: "today" })).toEqual(["A1A"]);
    expect(calls({ period: "7d" })).toEqual(["A1A", "B1B"]);
    expect(calls({ period: "year" })).toEqual(["A1A", "B1B", "C1C"]);
    expect(calls({ period: "range", from: "2025-06-01", to: "2025-06-01" })).toEqual(["D1D"]);
    expect(calls({ band: "20m" })).toEqual(["B1B"]);
    expect(calls({ mode: "ft8", country: "Brazil" })).toEqual(["A1A", "C1C"]);
  });
  it("offers only what the log has, and keys survive a save", () => {
    const ch = choices(LOG);
    expect(ch.bands).toEqual(["40m", "20m"]);
    expect(ch.modes).toEqual(["FT8"]);
    expect(ch.countries.map((x) => x.name)).toEqual(["Brazil", "United States", "Japan"]);
    expect(keyOf({ ...LOG[0] })).toBe(keyOf(LOG[0]));
  });
  it("shows, filters and keys FT4 by its submode, whether logged as MFSK + FT4 or plain FT4", () => {
    const log = [{ ...c("K1ABC", 1, "United States", "us"), mode: "MFSK", submode: "FT4" }, { ...c("W1AW", 2, "United States", "us"), mode: "FT4" }];
    expect(choices(log).modes).toEqual(["FT4"]);
    expect(applyFilters(log, { ...NO_FILTERS, mode: "ft4" })).toHaveLength(2);
    expect(keyOf(log[0])).toBe("K1ABC|40m|FT4|1");
  });
});
