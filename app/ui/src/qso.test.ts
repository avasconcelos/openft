import { describe, expect, it } from "vitest";
import { advance, callCq, message, replyTo, sent, stepLabel, type Qso, isEvenSlot } from "./qso";

const ME = { call: "PY4KS", grid: "GH80AC" };
const row = (msg: string, snr = -12, slotMs = 15_000) => ({ message: msg, snr, freq: 1200, slotMs });

describe("qso", () => {
  it("CQ message uses 4-character grid", () => {
    const q = callCq(1500, true);
    expect(message(q, ME)).toBe("CQ PY4KS GH80");
    expect(stepLabel(q)).toBe("cq");
  });

  it("replying to a CQ sends my grid in the opposite period", () => {
    // FT4 slots are 7.5 s: 7_500 is odd, 15_000 even
    expect(replyTo(row("CQ K1ABC FN42", -7, 7_500), ME, "FT4")!.even).toBe(true);
    expect(replyTo(row("CQ K1ABC FN42", -7, 15_000), ME, "FT4")!.even).toBe(false);
    expect(isEvenSlot(22_500, "FT4")).toBe(false);
    const q = replyTo(row("CQ K1ABC FN42", -7, 15_000), ME)!; // odd slot
    expect(q).toMatchObject({ dx: "K1ABC", step: "grid", report: "-07", even: true, freq: 1200 });
    expect(message(q, ME)).toBe("K1ABC PY4KS GH80");
  });

  it("replying to someone who called me continues their sequence", () => {
    expect(replyTo(row("PY4KS K1ABC FN42", 3, 0), ME)).toMatchObject({ step: "report", report: "+03", even: false });
    expect(message(replyTo(row("PY4KS K1ABC -10"), ME)!, ME)).toBe("K1ABC PY4KS R-12");
    expect(message(replyTo(row("PY4KS K1ABC R-10"), ME)!, ME)).toBe("K1ABC PY4KS RR73");
    expect(message(replyTo(row("PY4KS K1ABC RR73"), ME)!, ME)).toBe("K1ABC PY4KS 73");
    expect(replyTo(row("TNX 73 GL"), ME)).toBeNull();
  });

  it("answering a CQ: full sequence", () => {
    let q: Qso = replyTo(row("CQ K1ABC FN42"), ME)!;
    q = advance(q, [row("PY4KS K1ABC -09")], ME);
    expect(message(q, ME)).toBe("K1ABC PY4KS R-12");
    q = advance(q, [row("PY4KS K1ABC RR73")], ME);
    expect(message(q, ME)).toBe("K1ABC PY4KS 73");
    q = sent(q, "K1ABC PY4KS 73");
    expect(q.done).toBe(true);
  });

  it("my CQ answered: full sequence ends after RR73 is sent", () => {
    let q: Qso = replyTo(row("PY4KS K1ABC FN42", -15), ME)!;
    expect(message(q, ME)).toBe("K1ABC PY4KS -15");
    q = advance(q, [row("PY4KS K1ABC R-08")], ME);
    expect(message(q, ME)).toBe("K1ABC PY4KS RR73");
    expect(sent(q, "K1ABC PY4KS R-15").done).toBe(false);
    // after RR73 we wait for their 73
    q = sent(q, "K1ABC PY4KS RR73");
    expect(q).toMatchObject({ step: "wait73", done: false });
    expect(stepLabel(q)).toBe("73");
    expect(advance(q, [row("PY4KS K1ABC 73")], ME).done).toBe(true);
  });

  it("remembers their grid and the report they gave us, for the log", () => {
    let q: Qso = replyTo(row("CQ K1ABC FN42"), ME)!;
    expect(q.grid).toBe("FN42");
    q = advance(q, [row("PY4KS K1ABC -09")], ME);
    expect(q).toMatchObject({ grid: "FN42", rcvd: "-09", report: "-12" });
    let mine: Qso = replyTo(row("PY4KS W1XYZ EM10"), ME)!;
    expect(mine.grid).toBe("EM10");
    mine = advance(mine, [row("PY4KS W1XYZ R+03")], ME);
    expect(mine.rcvd).toBe("+03");
    expect(replyTo(row("PY4KS W1XYZ R-05"), ME)!.rcvd).toBe("-05");
    expect(replyTo(row("CQ W1XYZ"), ME)!.grid).toBeUndefined();
  });

  it("ignores messages from other stations or to others", () => {
    const q = replyTo(row("CQ K1ABC FN42"), ME)!;
    expect(advance(q, [row("PY4KS W1XYZ -09"), row("PU2ABC K1ABC -05")], ME)).toEqual(q);
  });

  it("CQ never moves on by itself: you choose who to answer", () => {
    const q = callCq(1500, true);
    expect(advance(q, [row("PY4KS K1ABC FN42")], ME)).toEqual(q);
  });
});

import { distanceKm, pickAnswer } from "./qso";

describe("answers to my CQ", () => {
  const cq = callCq(1500, true);
  const heard = [row("PY4KS K1ABC FN42", -15), row("PY4KS JA1XYZ PM95", -20), row("PY4KS PY2AAA GG66", -3), row("W1SD PS8RV GI84", 5)];

  it("strongest", () => {
    expect(pickAnswer(cq, heard, ME, "strongest")?.message).toBe("PY4KS PY2AAA GG66");
  });
  it("farthest by grid", () => {
    expect(pickAnswer(cq, heard, ME, "farthest")?.message).toBe("PY4KS JA1XYZ PM95");
  });
  it("manual never picks; nothing when nobody answered or not calling CQ", () => {
    expect(pickAnswer(cq, heard, ME, "manual")).toBeNull();
    expect(pickAnswer(cq, [row("W1SD PS8RV GI84")], ME, "strongest")).toBeNull();
    expect(pickAnswer(replyTo(row("CQ K1ABC FN42"), ME)!, heard, ME, "strongest")).toBeNull();
  });
  it("distance between grids", () => {
    expect(distanceKm("GH80", "GG66")).toBeGreaterThan(400);
    expect(distanceKm("GH80", "GG66")).toBeLessThan(800);
    expect(distanceKm("FN42", "FN42")).toBe(0);
    expect(distanceKm("GH80", "XX")).toBeNull();
  });
});

describe("waiting for 73", () => {
  it("gives up waiting after 4 slots: the contact already counts", () => {
    let q: Qso = sent(replyTo(row("PY4KS K1ABC R-08"), ME)!, "K1ABC PY4KS RR73");
    for (let i = 0; i < 3; i++) {
      q = advance(q, [], ME);
      expect(q.done).toBe(false);
    }
    expect(advance(q, [], ME).done).toBe(true);
  });
});

describe("not waiting for 73", () => {
  it("contact ends as soon as RR73 is sent", () => {
    const q = replyTo(row("PY4KS K1ABC R-08"), ME)!;
    expect(sent(q, "K1ABC PY4KS RR73", false).done).toBe(true);
  });
});

import { locks } from "./qso";
describe("locks", () => {
  it("while a contact or CQ runs, or anything is on the air, frequencies and stations stay put", () => {
    expect(locks(null, false)).toBe(false);
    expect(locks(callCq(1500, true), false)).toBe(true);
    expect(locks({ ...callCq(1500, true), done: true }, false)).toBe(false);
    expect(locks(null, true)).toBe(true);
  });
});

describe("special calls sent as a hash, shown as <CALL>", () => {
  it("their answer moves the contact on, though the decoder shows the call in brackets", () => {
    let q = replyTo(row("CQ AM150H"), ME)!;
    expect(q.dx).toBe("AM150H");
    q = advance(q, [row("PY4KS <AM150H> -10")], ME);
    expect(q.step).toBe("rreport");
    expect(q.rcvd).toBe("-10");
    q = advance(sent(q, message(q, ME)), [row("PY4KS <AM150H> RR73")], ME);
    expect(q.step).toBe("73");
    expect(message(q, ME)).toBe("AM150H PY4KS 73");
    expect(sent(q, message(q, ME)).done).toBe(true);
  });

  it("answering a row with a bracketed call keeps the call itself", () => {
    expect(replyTo(row("PY4KS <AM150H> -10"), ME)!.dx).toBe("AM150H");
    expect(replyTo(row("CQ <AM150H> IN80"), ME)!.dx).toBe("AM150H");
  });
});
