import { describe, expect, it } from "vitest";
import { bandOf, BANDS, bandsFor, dialOf, formatHz } from "./bands";

describe("bands", () => {
  it("finds the band of a radio frequency", () => {
    expect(bandOf(21_074_000)).toBe("15m");
    expect(bandOf(7_074_000)).toBe("40m");
    expect(bandOf(50_313_000)).toBe("6m");
    expect(bandOf(9_000_000)).toBeNull();
    for (const [b, hz] of BANDS) expect(bandOf(hz)).toBe(b);
  });
  it("formats frequencies the way radios show them", () => {
    expect(formatHz(21_074_000)).toBe("21.074.000");
    expect(formatHz(dialOf("160m"))).toBe("1.840.000");
    expect(dialOf("20m", "FT4")).toBe(14_080_000);
    expect(dialOf("40m", "FT4")).toBe(7_047_500);
    expect(dialOf("160m", "FT4")).toBe(0); // no FT4 there
    expect(bandsFor("FT4").map(([b]) => b)).not.toContain("60m");
  });
});
