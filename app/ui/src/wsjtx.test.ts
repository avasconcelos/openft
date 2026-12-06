import { describe, expect, it } from "vitest";
import type { Settings } from "./api";
import { fromWsjtx, matchDevice, type WsjtxFound } from "./wsjtx";

const INPUTS = [{ id: "pulseaudio:alsa_input.pci-0000_00_1f.3.analog-stereo", name: "Built-in Audio", usb: null }, { id: "alsa:hw:2,0", name: "USB Audio CODEC", usb: null }];
const OUTPUTS = [{ id: "pulseaudio:alsa_output.pci-0000_00_1f.3.analog-stereo", name: "Built-in Audio", usb: null }];
const FOUND: WsjtxFound = {
  callsign: "PY4KS", grid: "GH80AC", rig: "Xiegu G90", rigModel: 3088, port: "/dev/ttyUSB0", baud: 19200, ptt: "vox",
  input: "alsa_input.pci-0000_00_1f.3.analog-stereo", output: "alsa_output.pci-0000_00_1f.3.analog-stereo", log: null,
};
const EMPTY: Settings = {
  callsign: "", grid: "", active: "1", share: { targets: [], acceptReplies: false }, psk: { enabled: true }, omlog: { enabled: false, url: "", key: "" }, names: [],
  radios: [{ id: "1", name: "", input: "", output: "", rig: { model: 0, port: "", baud: 9600, ptt: "vox" } }],
};

describe("taking over from WSJT-X", () => {
  it("matches WSJT-X's device by id, with or without the host prefix, or by name", () => {
    expect(matchDevice(INPUTS, "alsa_input.pci-0000_00_1f.3.analog-stereo")).toBe(INPUTS[0].id);
    expect(matchDevice(INPUTS, "USB Audio CODEC")).toBe("alsa:hw:2,0");
    expect(matchDevice(INPUTS, "Missing")).toBe("");
    expect(matchDevice(INPUTS, "")).toBe("");
  });
  it("fills station, radio and audio of the radio in use", () => {
    const s = fromWsjtx(EMPTY, FOUND, INPUTS, OUTPUTS);
    expect([s.callsign, s.grid]).toEqual(["PY4KS", "GH80AC"]);
    expect(s.radios[0]).toEqual({ id: "1", name: "Xiegu G90", input: INPUTS[0].id, output: OUTPUTS[0].id, rig: { model: 3088, port: "/dev/ttyUSB0", baud: 19200, ptt: "vox" } });
  });
  it("keeps what WSJT-X does not know", () => {
    const mine: Settings = { ...EMPTY, radios: [{ ...EMPTY.radios[0], name: "G90 de casa", input: "alsa:hw:2,0" }] };
    const s = fromWsjtx(mine, { ...FOUND, callsign: "", rigModel: 0, input: "Missing" }, INPUTS, OUTPUTS);
    expect(s.callsign).toBe("");
    expect(s.radios[0].name).toBe("G90 de casa");
    expect(s.radios[0].input).toBe("alsa:hw:2,0");
    expect(s.radios[0].rig.model).toBe(0);
  });
});
