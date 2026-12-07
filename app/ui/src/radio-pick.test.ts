import { describe, expect, it } from "vitest";
import type { Radio } from "./api";
import { pickRadio, probeable } from "./radio-pick";

const radio = (model: number, port: string): Radio => ({ id: "x", name: "", input: "", output: "", rig: { model, port, baud: 19200, ptt: "cat" } });

describe("pickRadio", () => {
  it("active answers → active", () => {
    expect(pickRadio("a", { a: true, b: true })).toEqual({ kind: "active" });
  });
  it("active silent, one other answers → switch", () => {
    expect(pickRadio("a", { a: false, b: true })).toEqual({ kind: "switch", to: "b" });
  });
  it("active silent, several answer → choose", () => {
    expect(pickRadio("a", { a: false, b: true, c: true })).toEqual({ kind: "choose", ids: ["b", "c"] });
  });
  it("nobody answers → none", () => {
    expect(pickRadio("a", { a: false, b: false })).toEqual({ kind: "none" });
  });
  it("active not probeable → active", () => {
    expect(pickRadio("a", { b: false })).toEqual({ kind: "active" });
  });
});

describe("probeable", () => {
  it("only radios with CAT on a serial port", () => {
    expect(probeable(radio(0, ""))).toBe(false);
    expect(probeable(radio(2, "localhost:4532"))).toBe(false);
    expect(probeable(radio(3088, "/dev/ttyUSB0"))).toBe(true);
    expect(probeable(radio(3088, ""))).toBe(false);
  });
});
