import { describe, expect, it } from "vitest";
import { F0, F1, freqAt, palette, PALETTES, xOf } from "./waterfall-math";

describe("waterfall", () => {
  it("maps frequency to x and back", () => {
    expect(xOf(F0, 1000)).toBe(0);
    expect(xOf(F1, 1000)).toBe(1000);
    expect(freqAt(xOf(1500, 700), 700)).toBeCloseTo(1500);
  });
  it("palette blends any number of stops", () => {
    const p = palette(["#000000", "#ff0000", "#00ff00", "#0000ff", "#ffffff"]);
    expect(p[0]).toEqual([0, 0, 0]);
    expect(p[64][0]).toBeGreaterThan(250);
    expect(p[64][1] + p[64][2]).toBeLessThan(5);
    expect(p[255]).toEqual([255, 255, 255]);
  });
  it("named palettes have an id, a name and colours", () => {
    expect(PALETTES[0].id).toBe("classic");
    expect(PALETTES.map((p) => p.id)).toEqual(["classic", "gray", "fire", "viridis", "theme"]);
    for (const p of PALETTES.slice(0, -1)) expect(p.stops.length).toBeGreaterThanOrEqual(2);
  });
  it("palette goes through the three theme colours", () => {
    const p = palette(["#000000", "#0000ff", "#ffffff"]);
    expect(p.length).toBe(256);
    expect(p[0]).toEqual([0, 0, 0]);
    expect(p[255]).toEqual([255, 255, 255]);
    expect(p[128][2]).toBeGreaterThan(250);
  });
});
