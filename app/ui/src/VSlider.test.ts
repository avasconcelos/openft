import { describe, expect, it } from "vitest";
import { valueAfterKey, valueAt } from "./VSlider";

describe("VSlider", () => {
  it("the top is 100, the bottom 0, and beyond is clamped", () => {
    expect(valueAt(100, 100, 300)).toBe(100);
    expect(valueAt(300, 100, 300)).toBe(0);
    expect(valueAt(200, 100, 300)).toBe(50);
    expect(valueAt(20, 100, 300)).toBe(100);
    expect(valueAt(999, 100, 300)).toBe(0);
  });
  it("a track with no height gives 0, not NaN", () => {
    expect(valueAt(10, 50, 50)).toBe(0);
  });
  it("keys move it within 0–100", () => {
    expect(valueAfterKey(50, "ArrowUp")).toBe(51);
    expect(valueAfterKey(50, "PageDown")).toBe(40);
    expect(valueAfterKey(95, "PageUp")).toBe(100);
    expect(valueAfterKey(3, "PageDown")).toBe(0);
    expect(valueAfterKey(50, "End")).toBe(100);
    expect(valueAfterKey(50, "a")).toBeNull();
  });
});
