import { describe, expect, it } from "vitest";
import { F0, F1, freqAt, palette, xOf } from "./waterfall";

describe("waterfall", () => {
  it("maps frequency to x and back", () => {
    expect(xOf(F0, 1000)).toBe(0);
    expect(xOf(F1, 1000)).toBe(1000);
    expect(freqAt(xOf(1500, 700), 700)).toBeCloseTo(1500);
  });
  it("palette goes through the three theme colours", () => {
    const p = palette(["#000000", "#0000ff", "#ffffff"]);
    expect(p.length).toBe(256);
    expect(p[0]).toEqual([0, 0, 0]);
    expect(p[255]).toEqual([255, 255, 255]);
    expect(p[128][2]).toBeGreaterThan(250);
  });
});
