import { describe, expect, it } from "vitest";
import { newlyBad, worst, type Status } from "./health-state";

const s = (id: string, state: Status["state"]): Status => ({ id, state, label: id, value: state, text: id });

describe("health", () => {
  it("shows the worst state", () => {
    expect(worst([])).toBe("ok");
    expect(worst([s("clock", "ok"), s("audio", "wait")])).toBe("wait");
    expect(worst([s("clock", "warn"), s("audio", "wait")])).toBe("warn");
    expect(worst([s("clock", "ok"), s("radio", "bad"), s("audio", "warn")])).toBe("bad");
  });
  it("finds only what just went bad", () => {
    expect(newlyBad([s("radio", "ok")], [s("radio", "bad")])).toEqual(["radio"]);
    expect(newlyBad([s("radio", "bad")], [s("radio", "bad")])).toEqual([]);
    expect(newlyBad([], [s("audio", "bad")])).toEqual(["audio"]);
    expect(newlyBad([s("radio", "bad")], [s("radio", "ok"), s("clock", "warn")])).toEqual([]);
  });
});

import { clockOffset } from "./health-state";

describe("clock offset", () => {
  it("is how far the PC's clock is off, signed, in the person's number format", () => {
    // offsetS > 0: the PC is behind the time server
    expect(clockOffset(0.2, "pt-BR")).toBe("-0,2 s");
    expect(clockOffset(-0.5, "en")).toBe("+0.5 s");
    expect(clockOffset(0, "es")).toBe("0,0 s");
  });
});
