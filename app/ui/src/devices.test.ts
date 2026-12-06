import { describe, expect, it } from "vitest";
import type { DeviceName, Radio } from "./api";
import { deviceLabel, nickname, usedBy, withNames } from "./devices";

describe("device names", () => {
  it("a nickname follows the USB port, not the system name", () => {
    const names = [{ kind: "rx", usb: "u:3.1", name: "IC-7300 RX" }] as DeviceName[];
    expect(nickname(names, "rx", "u:3.1")).toBe("IC-7300 RX");
    expect(nickname(names, "tx", "u:3.1")).toBeNull();
    expect(nickname(names, "rx", null)).toBeNull();
  });

  it("a named device keeps its real name in brackets", () => {
    const names = [{ kind: "rx", usb: "u:3.1", name: "IC-7300 RX" }] as DeviceName[];
    expect(deviceLabel(names, "rx", "u:3.1", "USB Audio CODEC")).toBe("IC-7300 RX (USB Audio CODEC)");
    expect(deviceLabel(names, "rx", null, "Built-in Audio")).toBe("Built-in Audio");
  });

  it("used by names the other radio only", () => {
    const radios = [
      { id: "a", name: "IC-7300", input: "in1", output: "out1", rig: { port: "/dev/x" } },
      { id: "b", name: "G90", input: "in2", output: "out1", rig: { port: "" } },
    ] as Radio[];
    expect(usedBy(radios, "b", "rx", "in1")).toBe("IC-7300");
    expect(usedBy(radios, "a", "rx", "in1")).toBeNull();
    expect(usedBy(radios, "b", "tx", "out1")).toBe("IC-7300");
    expect(usedBy(radios, "b", "cat", "/dev/x")).toBe("IC-7300");
    expect(usedBy(radios, "a", "cat", "")).toBeNull();
  });

  it("naming twice replaces, and devices without USB are skipped", () => {
    let n = withNames([], "IC-7300", { rx: "u:3.1", tx: "u:3.1", cat: null });
    n = withNames(n, "IC-7300 Pai", { rx: "u:3.1" });
    expect(n).toEqual([
      { kind: "tx", usb: "u:3.1", name: "IC-7300 TX" },
      { kind: "rx", usb: "u:3.1", name: "IC-7300 Pai RX" },
    ]);
  });
});
