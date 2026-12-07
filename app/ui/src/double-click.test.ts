import { describe, expect, it, vi } from "vitest";
import { BOUNCE_MS, DOUBLE_MS, doubleClicks, isDouble } from "./double-click";

describe("a double click on a station", () => {
  it("is two clicks on the same station within half a second", () => {
    expect(isDouble({ key: "a", at: 1000 }, { key: "a", at: 1000 + DOUBLE_MS })).toBe(true);
  });
  it("not when the clicks are further apart", () => {
    expect(isDouble({ key: "a", at: 1000 }, { key: "a", at: 1000 + DOUBLE_MS + 1 })).toBe(false);
    expect(isDouble({ key: "a", at: 1000 }, { key: "a", at: 14_000 })).toBe(false);
  });
  it("not on two different stations", () => {
    expect(isDouble({ key: "a", at: 1000 }, { key: "b", at: 1100 })).toBe(false);
  });
  it("not without a first click", () => {
    expect(isDouble(null, { key: "a", at: 1000 })).toBe(false);
  });
});

describe("a mouse button that bounces", () => {
  it("two clicks under 120 ms are one click, never a double click", () => {
    expect(BOUNCE_MS).toBe(120);
    expect(isDouble({ key: "a", at: 1000 }, { key: "a", at: 1000 + 77 })).toBe(false);
    expect(isDouble({ key: "a", at: 1000 }, { key: "a", at: 1000 + BOUNCE_MS })).toBe(true);
  });

  it("the bounced click is not passed on", () => {
    const lines: string[] = [];
    const c = doubleClicks((l) => lines.push(l));
    let singles = 0, calls = 0;
    const now = vi.spyOn(performance, "now");
    now.mockReturnValue(1000);
    c.click("EA3GCT", () => singles++);
    now.mockReturnValue(1093);
    c.click("EA3GCT", () => singles++);
    c.double("EA3GCT", () => calls++);
    expect(singles).toBe(1);
    expect(calls).toBe(0);
    now.mockReturnValue(1300);
    c.click("EA3GCT", () => singles++);
    c.double("EA3GCT", () => calls++);
    expect(calls).toBe(1);
    now.mockRestore();
  });
});
