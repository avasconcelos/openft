import { describe, expect, it } from "vitest";
import { addSlot, MAX_SLOTS, visible, withoutOwnTx, withSent, type Slot } from "./history";

const slot = (label: string, msgs: [string, number][]): Slot => ({
  label,
  startMs: 0,
  decodes: msgs.map(([message, freq]) => ({ snr: -10, dt: 0.1, freq, message })),
});

describe("history", () => {
  it("appends and caps", () => {
    let h: Slot[] = [];
    for (let i = 0; i < MAX_SLOTS + 3; i++) h = addSlot(h, slot(String(i), [["CQ K1ABC FN42", 1000]]));
    expect(h.length).toBe(MAX_SLOTS);
    expect(h[0].label).toBe("3");
  });
  it("filters by kind, keeps slot order, drops empty slots", () => {
    const h = [slot("1", [["CQ K1ABC FN42", 900], ["PY4KS W1SD FN42", 1200]]), slot("2", [["W1SD PS8RV GI84", 600]])];
    expect(visible(h, "all", "PY4KS").map((s) => s.rows.length)).toEqual([2, 1]);
    expect(visible(h, "cq", "PY4KS").map((s) => s.rows.map((r) => r.info.call))).toEqual([["K1ABC"]]);
    expect(visible(h, "me", "PY4KS").map((s) => s.label)).toEqual(["1"]);
    expect(visible(h, "new", "PY4KS", 0, (r) => r.info.call === "K1ABC").flatMap((s) => s.rows.map((r) => r.info.call))).toEqual(["K1ABC"]);
    expect(visible(h, "new", "PY4KS")).toEqual([]);
  });
  it("near the Rx frequency or to me", () => {
    const h = [slot("1", [["CQ K1ABC FN42", 900], ["PY4KS W1SD FN42", 2400], ["W1SD PS8RV GI84", 1530]])];
    expect(visible(h, "rx", "PY4KS", 1500).flatMap((s) => s.rows.map((r) => r.info.call))).toEqual(["W1SD", "PS8RV"]);
  });
});

describe("own transmissions", () => {
  it("slots we transmitted in are not decoded (we would hear ourselves)", () => {
    const s = (startMs: number): Slot => ({ label: "x", startMs, decodes: [{ snr: 27, dt: 0.1, freq: 1084, message: "CQ PY4KS GH80" }] });
    expect(withoutOwnTx(s(15_000), [15_000, 45_000]).decodes).toEqual([]);
    expect(withoutOwnTx(s(30_000), [15_000, 45_000]).decodes.length).toBe(1);
  });
});

describe("withSent", () => {
  it("interleaves our transmissions with what we heard, by time", () => {
    const heard = visible([{ label: "000015", startMs: 15_000, decodes: [{ snr: -4, dt: 0.2, freq: 1834, message: "PY4KS PT7PT HI03" }] }], "rx", "PY4KS", 1500);
    const all = withSent(heard, [{ slotMs: 0, message: "CQ PY4KS GH80", freq: 1500 }, { slotMs: 30_000, message: "PT7PT PY4KS -04", freq: 1500 }], "PY4KS");
    expect(all.map((s) => s.label)).toEqual(["000000", "000015", "000030"]);
    expect(all[0].rows[0]).toMatchObject({ tx: true, message: "CQ PY4KS GH80", info: { kind: "cq", call: "PY4KS" } });
    expect(all[1].rows[0].tx).toBeUndefined();
  });
});
