import { describe, expect, it } from "vitest";
import type { Contact } from "./api";
import { indexLog, workedState } from "./worked";

const DAY = 86_400_000;
const c = (call: string, band: string, country: string, startMs: number, mode = "FT8"): Contact => ({
  call, grid: null, band, freqHz: 0, mode, rstSent: "-10", rstRcvd: "-12", startMs, endMs: startMs,
  myCall: "PY4KS", myGrid: "GH80", country, flag: "",
});
const LOG = [
  c("JA1XYZ", "20m", "Japan", 10 * DAY),
  c("PY2AAA", "15m", "Brazil", 20 * DAY),
  c("PY2AAA", "15m", "Brazil", 30 * DAY), // the latest is the one quoted
  c("DL5ZZ", "40m", "Fed. Rep. of Germany", 5 * DAY, "SSB"),
];
const idx = indexLog(LOG);

describe("workedState", () => {
  it("a country never contacted is a new country", () => {
    expect(workedState(idx, "JT1CO", "Mongolia", "15m", "FT8", "band")?.state).toBe("country");
  });
  it("a call never contacted, from a contacted country, is a new call", () => {
    expect(workedState(idx, "JA2ABC", "Japan", "15m", "FT8", "band")?.state).toBe("call");
  });
  it("per band: worked on another band is new on this band", () => {
    const w = workedState(idx, "JA1XYZ", "Japan", "15m", "FT8", "band");
    expect(w?.state).toBe("band");
    expect(w?.last?.band).toBe("20m");
  });
  it("per band: the same band and mode is a repeat, quoting the latest contact", () => {
    const w = workedState(idx, "py2aaa", "Brazil", "15m", "FT8", "band");
    expect(w?.state).toBe("dupe");
    expect(w?.last?.startMs).toBe(30 * DAY);
  });
  it("per band: another mode on the same band is not a repeat", () => {
    expect(workedState(idx, "DL5ZZ", "Fed. Rep. of Germany", "40m", "FT8", "band")?.state).toBe("band");
  });
  it("an FT4 contact logged as MFSK + FT4 is a repeat on FT4, as is one logged before as plain FT4", () => {
    const ft4 = indexLog([
      { ...c("K1ABC", "20m", "United States", DAY), mode: "MFSK", submode: "FT4" },
      c("W1AW", "20m", "United States", DAY, "ft4"),
    ]);
    const k = workedState(ft4, "K1ABC", "United States", "20m", "FT4", "band");
    expect(k?.state).toBe("dupe");
    expect(workedState(ft4, "W1AW", "United States", "20m", "FT4", "band")?.state).toBe("dupe");
    expect(workedState(ft4, "K1ABC", "United States", "20m", "FT8", "band")?.state).toBe("band");
  });
  it("any band: worked anywhere is a repeat", () => {
    expect(workedState(idx, "JA1XYZ", "Japan", "15m", "FT8", "any")?.state).toBe("dupe");
    expect(workedState(idx, "JA2ABC", "Japan", "15m", "FT8", "any")?.state).toBe("call");
  });
  it("a hashed call (<CALL>) matches the logged call", () => {
    expect(workedState(idx, "<JA1XYZ>", "Japan", "20m", "FT8", "band")?.state).toBe("dupe");
  });
  it("no call, no state", () => {
    expect(workedState(idx, null, "Japan", "20m", "FT8", "band")).toBeNull();
  });
  it("an empty log makes every country new", () => {
    expect(workedState(indexLog([]), "K1ABC", "United States", "20m", "FT8", "band")?.state).toBe("country");
  });
});
