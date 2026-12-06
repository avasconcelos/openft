import { describe, expect, it } from "vitest";
import type { Contact } from "./api";
import { search, sortBy } from "./logbook";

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
});
