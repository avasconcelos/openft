import { describe, expect, it } from "vitest";
import { addSlot, atRx, capRows, MAX_SLOTS, visible, whereFrom, withoutOwnTx, sentAtRx, withSent, type Slot } from "./history";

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
  it("near the Rx frequency only, even a call to me elsewhere", () => {
    const h = [slot("1", [["CQ K1ABC FN42", 900], ["PY4KS W1SD FN42", 2400], ["W1SD PS8RV GI84", 1530]])];
    expect(visible(h, "rx", "PY4KS", 1500).flatMap((s) => s.rows.map((r) => r.info.call))).toEqual(["PS8RV"]);
  });
  it("the partner of the contact shows at the Rx frequency wherever it answers; others calling elsewhere do not", () => {
    const h = [slot("1", [["PY4KS ON5LM -06", 1800], ["PY4KS W1SD FN42", 2400], ["ON5LM K1ABC R-10", 1830], ["CQ PS8RV GI84", 1030]])];
    const calls = (partner: string | null) => atRx(h, "PY4KS", 1025, partner).flatMap((s) => s.rows.map((r) => r.message));
    expect(calls("ON5LM")).toEqual(["PY4KS ON5LM -06", "CQ PS8RV GI84"]);
    expect(calls(null)).toEqual(["CQ PS8RV GI84"]);
  });
});

describe("own transmissions", () => {
  it("slots we transmitted in are not decoded (we would hear ourselves)", () => {
    const s = (startMs: number): Slot => ({ label: "x", startMs, decodes: [{ snr: 27, dt: 0.1, freq: 1084, message: "CQ PY4KS GH80" }] });
    expect(withoutOwnTx(s(15_000), [15_000, 45_000]).decodes).toEqual([]);
    expect(withoutOwnTx(s(30_000), [15_000, 45_000]).decodes.length).toBe(1);
  });
});

describe("sentAtRx", () => {
  const sent = [
    { slotMs: 0, message: "CQ PY4KS GH80", freq: 1100 },
    { slotMs: 30_000, message: "NP3DM PY4KS R-10", freq: 1225 },
    { slotMs: 60_000, message: "W0LV PY4KS GH80", freq: 2000 },
  ];
  it("keeps what we sent on the Rx frequency, or to a station heard there", () => {
    const heard = visible([slot("1", [["PY2TCA W0LV DM16", 1494]])], "rx", "PY4KS", 1494);
    expect(sentAtRx(sent, heard, 1494).map((s) => s.message)).toEqual(["W0LV PY4KS GH80"]);
    expect(sentAtRx(sent, [], 1100).map((s) => s.message)).toEqual(["CQ PY4KS GH80"]);
  });
});

describe("withSent", () => {
  it("interleaves our transmissions with what we heard, by time", () => {
    const heard = visible([{ label: "000015", startMs: 15_000, decodes: [{ snr: -4, dt: 0.2, freq: 1834, message: "PY4KS PT7PT HI03" }] }], "all", "PY4KS");
    const all = withSent(heard, [{ slotMs: 0, message: "CQ PY4KS GH80", freq: 1500 }, { slotMs: 30_000, message: "PT7PT PY4KS -04", freq: 1500 }], "PY4KS");
    expect(all.map((s) => s.label)).toEqual(["000000", "000015", "000030"]);
    expect(all[0].rows[0]).toMatchObject({ tx: true, message: "CQ PY4KS GH80", info: { kind: "cq", call: "PY4KS" } });
    expect(all[1].rows[0].tx).toBeUndefined();
  });
});

describe("capRows", () => {
  const slot = (startMs: number, n: number): Slot => ({ label: "", startMs, decodes: Array.from({ length: n }, (_, i) => ({ snr: 0, dt: 0, freq: 100 + i, message: "CQ PY2XYZ GG66" })) });

  it("keeps newest slots within max", () => {
    const h = capRows([slot(1, 100), slot(2, 100), slot(3, 100)], 200);
    expect(h.map((s) => s.startMs)).toEqual([2, 3]);
  });

  it("keeps the newest slot even when it alone exceeds max", () => {
    expect(capRows([slot(1, 300)], 200).map((s) => s.startMs)).toEqual([1]);
  });

  it("leaves a small history untouched", () => {
    expect(capRows([slot(1, 10), slot(2, 10)], 200).map((s) => s.startMs)).toEqual([1, 2]);
  });
  it("finds the country of a station from what it sent, newest first", () => {
    const at = (message: string, country: string, flag: string) => ({ snr: -10, dt: 0, freq: 1000, message, country, flag });
    const h: Slot[] = [
      { label: "1", startMs: 0, decodes: [at("CQ ON5LM JO20", "Belgium", "be")] },
      { label: "2", startMs: 1, decodes: [at("PY4KS ON5LM R-12", "Belgium (new)", "be"), at("ON5LM PY4KS -07", "Brazil", "br")] },
    ];
    expect(whereFrom(h, "ON5LM")).toEqual({ country: "Belgium (new)", flag: "be" });
    expect(whereFrom(h, "K1ABC")).toEqual({});
  });
});
