import { describe, expect, it } from "vitest";
import { barShows, menuItem, type UpdState } from "./update-state";

describe("update bar", () => {
  it("an automatic check shows the bar only when there is a new version", () => {
    expect(barShows({ kind: "checking", manual: false }, false)).toBe(false);
    expect(barShows({ kind: "latest", manual: false }, false)).toBe(false);
    expect(barShows({ kind: "failed", why: "x", manual: false }, false)).toBe(false);
    expect(barShows({ kind: "found", version: "0.1.5" }, false)).toBe(true);
  });

  it("a check by hand always answers in the bar", () => {
    for (const s of [{ kind: "checking", manual: true }, { kind: "latest", manual: true }, { kind: "failed", why: "x", manual: true }] as UpdState[])
      expect(barShows(s, false)).toBe(true);
  });

  it("later hides a found version from the bar, not from the menu", () => {
    const s: UpdState = { kind: "found", version: "0.1.5" };
    expect(barShows(s, true)).toBe(false);
    expect(menuItem(s)).toEqual({ key: "upd.menuInstall", v: "0.1.5" });
  });

  it("without a new version the menu offers to check", () => {
    expect(menuItem({ kind: "idle" })).toEqual({ key: "upd.menuCheck" });
    expect(menuItem({ kind: "failed", why: "x", manual: false })).toEqual({ key: "upd.menuCheck" });
  });
});
