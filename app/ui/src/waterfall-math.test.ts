import { describe, expect, it } from "vitest";
import { blur, F0, F1, freqAt, level, palette, PALETTES, resample, smooth, xOf, lineTags, signalHz, startAt } from "./waterfall-math";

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

describe("waterfall drawing", () => {
  it("a zoomed span maps its own edges", () => {
    const span: [number, number] = [1000, 2000];
    expect(xOf(1000, 500, span)).toBe(0);
    expect(xOf(1500, 500, span)).toBe(250);
    expect(freqAt(500, 500, span)).toBe(2000);
  });
  it("between bins the value is blended, not blocky", () => {
    // bins every 10 Hz: 0 dB at 1000 Hz, 10 dB at 1010 Hz
    const bins = Array.from({ length: 301 }, (_, i) => (i === 101 ? 10 : 0));
    const px = resample(bins, 10, 21, [1000, 1020]); // 1 Hz per pixel
    expect(px[0]).toBeCloseTo(0);
    expect(px[5]).toBeCloseTo(5); // 1005 Hz: halfway
    expect(px[10]).toBeCloseTo(10);
    expect(px[15]).toBeCloseTo(5);
  });
  it("a pixel covering several bins keeps the strongest, so narrow signals never vanish", () => {
    const bins = Array.from({ length: 301 }, (_, i) => (i === 157 ? 30 : 0)); // 1570 Hz
    const px = resample(bins, 10, 28, [200, 3000]); // 100 Hz per pixel
    expect(Math.max(...px)).toBe(30);
  });
  it("smoothing over time steadies the noise without hiding a new signal", () => {
    const a = smooth(null, Float32Array.from([0, 0]), 0.5);
    expect([...a]).toEqual([0, 0]);
    const b = smooth(a, Float32Array.from([10, 0]), 0.5);
    expect(b[0]).toBe(5);
    const c = smooth(b, Float32Array.from([10, 0]), 0.5);
    expect(c[0]).toBe(7.5);
  });
  it("level maps dB above the floor to a colour index, with contrast and brightness", () => {
    // the noise floor is a calm mid colour, like WSJT-X, not black speckles
    expect(level(0, 0, 25, 0)).toBeGreaterThan(50);
    expect(level(0, 0, 25, 0)).toBeLessThan(110);
    expect(level(-10, 0, 25, 0)).toBe(0);
    expect(level(25, 0, 25, 0)).toBe(255);
    expect(level(40, 0, 25, 0)).toBe(255);
    expect(level(10, 0, 10, 0)).toBe(255); // more contrast: weaker signals reach the top
    expect(level(0, 0, 25, 5)).toBeGreaterThan(0); // brighter: the floor lifts
  });
  it("blur softens single-bin noise but keeps a wide signal's height", () => {
    const spike = blur(Float32Array.from([0, 0, 12, 0, 0]));
    expect(spike[2]).toBeLessThan(12);
    expect(spike[1]).toBeGreaterThan(0);
    const wide = blur(Float32Array.from([10, 10, 10, 10, 10]));
    expect(Array.from(wide)).toEqual([10, 10, 10, 10, 10]);
  });
});

describe("lineTags", () => {
  const span: [number, number] = [0, 3000];
  it("one tag per line, over the middle of the signal, when they are apart", () => {
    expect(lineTags(1000, 2000, 1000, span, 50)).toEqual([
      { which: "rx", x: xOf(1025, 1000, span) },
      { which: "tx", x: xOf(2025, 1000, span) },
    ]);
  });

  it("one RX/TX tag when the lines are on top of each other", () => {
    expect(lineTags(1500, 1520, 1000, span, 50)).toEqual([{ which: "both", x: xOf(1525, 1000, span) }]);
  });
});

describe("signal width", () => {
  it("is 8 tones of 6.25 Hz in FT8 and 4 of 20.8 Hz in FT4", () => {
    expect(signalHz("FT8")).toBe(50);
    expect(signalHz("FT4")).toBeCloseTo(83.3, 1);
  });

  it("a click on the middle of a signal puts the line at its start", () => {
    expect(startAt(1525, 50, [200, 3000])).toBe(1500);
    expect(startAt(210, 50, [200, 3000])).toBe(200);
    expect(startAt(2990, 50, [200, 3000])).toBe(2950);
  });
});

import { median, packed } from "./waterfall-math";

describe("packed colours", () => {
  it("packs each colour as one RGBA pixel, red in the lowest byte", () => {
    const p = packed([[1, 2, 3], [255, 0, 128]]);
    expect([...new Uint8Array(p.buffer)]).toEqual([1, 2, 3, 255, 255, 0, 128, 255]);
  });
});

describe("median", () => {
  it("is the middle value, whatever the order", () => {
    expect(median([5, 1, 4, 2, 3])).toBe(3);
    expect(median(new Float32Array([-1, -3, -2, -4]))).toBe(-2);
    expect(median([])).toBe(0);
  });
});
