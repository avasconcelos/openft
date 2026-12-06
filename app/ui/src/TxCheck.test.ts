import { describe, expect, it } from "vitest";
import { checkRows } from "./TxCheck";
import { setLang } from "./i18n";

describe("checkRows", () => {
  setLang("en");
  const ui = { volume: 80, clockOk: true, grid: "GH80" };

  it("keeps the radio's answers and adds openft's own settings", () => {
    const rows = checkRows([{ id: "output", ok: true, detail: "48000 Hz" }, { id: "cat", ok: true, detail: "14074000 Hz, PKTUSB" }], ui);
    expect(rows.map((r) => [r.id, r.ok])).toEqual([["output", true], ["cat", true], ["volume", true], ["clock", true], ["grid", true]]);
    expect(rows[1].text).toContain("14074000 Hz, PKTUSB");
  });

  it("a voice mode is advice, a silent volume and a missing grid are problems", () => {
    const rows = checkRows([{ id: "mode", ok: null, detail: "USB" }], { volume: 0, clockOk: null, grid: "" });
    expect(rows.map((r) => [r.id, r.ok])).toEqual([["mode", null], ["volume", false], ["clock", null], ["grid", false]]);
    expect(rows[0].text).toContain("USB");
  });

  it("every item the radio side can send has a text in every outcome", () => {
    for (const id of ["output", "cat", "mode", "ptt", "pttKeyed", "power", "vox"] as const)
      for (const ok of [true, false, null])
        expect(checkRows([{ id, ok, detail: "x" }], ui)[0].text).not.toMatch(/^chk\./);
  });
});
