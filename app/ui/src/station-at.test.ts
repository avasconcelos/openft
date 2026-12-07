import { describe, expect, it } from "vitest";
import { stationAt } from "./station-at";

const row = (call: string | null, freq: number, slotMs = 0) => ({ freq, slotMs, info: { call } });

describe("the station on the RX frequency", () => {
  it("is the one whose signal is there", () => {
    expect(stationAt([row("PY2XYZ", 1000), row("CT2GQA", 1500)], 1500, 50)).toBe("CT2GQA");
  });
  it("allows half a signal either way", () => {
    expect(stationAt([row("CT2GQA", 1500)], 1525, 50)).toBe("CT2GQA");
    expect(stationAt([row("CT2GQA", 1500)], 1526, 50)).toBeNull();
  });
  it("takes the nearest, then the latest heard", () => {
    expect(stationAt([row("A", 1510), row("B", 1502)], 1500, 50)).toBe("B");
    expect(stationAt([row("A", 1500, 0), row("B", 1500, 15_000)], 1500, 50)).toBe("B");
  });
  it("is nobody when nothing is heard there", () => {
    expect(stationAt([row("PY2XYZ", 1000), row(null, 1500)], 1500, 50)).toBeNull();
  });
});
