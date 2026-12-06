import { describe, expect, it } from "vitest";
import { isToday } from "./bands";
import { dayStart, fromLocal, localDay, localHm, localHms } from "./localtime";

describe("local time on screen", () => {
  it("shows the local clock", () => {
    const ms = new Date(2026, 11, 6, 21, 5, 9).getTime();
    expect(localDay(ms)).toBe("2026-12-06");
    expect(localHm(ms)).toBe("21:05");
    expect(localHms(ms)).toBe("21:05:09");
    expect(fromLocal("2026-12-06", "21:05")).toBe(new Date(2026, 11, 6, 21, 5).getTime());
  });
  it("today follows the local day, not the UTC one", () => {
    const late = new Date(2026, 11, 6, 23, 30).getTime();
    expect(isToday(late, new Date(2026, 11, 6, 8, 0).getTime())).toBe(true);
    expect(isToday(late, new Date(2026, 11, 7, 0, 10).getTime())).toBe(false);
    expect(dayStart(late)).toBe(new Date(2026, 11, 6).getTime());
  });
});
