import { describe, expect, it } from "vitest";
import type { Radio } from "./api";
import { deviceLabel, takeOver, usedBy } from "./devices";

const radios = [
  { id: "a", name: "IC-7300", input: "in1", output: "out1", rig: { model: 3073, port: "/dev/x", baud: 115200, ptt: "cat" } },
  { id: "b", name: "G90", input: "in2", output: "out2", rig: { model: 3088, port: "", baud: 19200, ptt: "vox" } },
] as Radio[];

describe("which radio uses a device", () => {
  it("a device shows its own name and, in brackets, the radio using it", () => {
    expect(deviceLabel(radios, "rx", "in1", "USB Audio CODEC")).toBe("USB Audio CODEC (IC-7300)");
    expect(deviceLabel(radios, "tx", "out9", "Built-in Audio")).toBe("Built-in Audio");
    expect(deviceLabel(radios, "cat", "/dev/x", "FTDI")).toBe("FTDI (IC-7300)");
  });

  it("used by names the other radio only", () => {
    expect(usedBy(radios, "b", "rx", "in1")).toBe("IC-7300");
    expect(usedBy(radios, "a", "rx", "in1")).toBeNull();
    expect(usedBy(radios, "a", "cat", "")).toBeNull();
  });

  it("taking a device over leaves the other radio without it, and a deleted radio frees its devices", () => {
    const after = takeOver(radios, "b", "rx", "in1");
    expect(after.map((r) => r.input)).toEqual(["", "in1"]);
    expect(takeOver(radios, "b", "cat", "/dev/x").map((r) => r.rig.port)).toEqual(["", "/dev/x"]);
    expect(deviceLabel(radios.filter((r) => r.id !== "a"), "rx", "in1", "USB Audio CODEC")).toBe("USB Audio CODEC");
  });
});
