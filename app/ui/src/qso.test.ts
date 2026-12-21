import { describe, expect, it } from "vitest";
import { advance, callCq, message, pills, replyTo, sent, type Pill, type Qso, isEvenSlot } from "./qso";

const ME = { call: "PY4KS", grid: "GH80AC" };
const row = (msg: string, snr = -12, slotMs = 15_000) => ({ message: msg, snr, freq: 1200, slotMs });

describe("qso", () => {
  it("CQ message uses 4-character grid", () => {
    const q = callCq(1500, true);
    expect(message(q, ME)).toBe("CQ PY4KS GH80");
    expect(q.side).toBe("cq");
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
    // our RR73 closes it: their 73 after it is a courtesy, not waited for
    q = sent(q, "K1ABC PY4KS RR73");
    expect(q.done).toBe(true);
  });

  it("answering: never done before their RR73 or RRR (or their own 73)", () => {
    let q: Qso = replyTo(row("CQ K1ABC FN42"), ME)!;
    q = advance(q, [row("PY4KS K1ABC -09")], ME);
    q = sent(q, "K1ABC PY4KS R-12");
    expect(q.done).toBe(false);
    // they missed our R-report and send the report again: keep confirming, still not done
    q = advance(q, [row("PY4KS K1ABC -09")], ME);
    expect(q).toMatchObject({ step: "rreport", done: false });
    expect(advance(q, [row("PY4KS K1ABC RRR")], ME)).toMatchObject({ step: "73", done: false });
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

describe("after our RR73", () => {
  const AFTER = { listen: 1, resend: 3 };
  const THEIRS = { theirs: true, resend: 3 };
  const atRr73 = () => replyTo(row("PY4KS K1ABC R-08"), ME)!;
  it("listens to their next cycle; nothing from them counts the contact", () => {
    const q = sent(atRr73(), "K1ABC PY4KS RR73", AFTER);
    expect(q).toMatchObject({ step: "check", done: false });
    expect(message(q, ME)).toBe("");
    // our own cycle does not count
    expect(advance(q, [], ME, { theirs: false, resend: 3 })).toEqual(q);
    expect(advance(q, [], ME, THEIRS)).toMatchObject({ done: true });
  });
  it("their 73 counts it at once", () => {
    const q = sent(atRr73(), "K1ABC PY4KS RR73", { listen: 3, resend: 3 });
    expect(advance(q, [row("PY4KS K1ABC 73")], ME, THEIRS)).toMatchObject({ done: true });
  });
  it("their R-report again: they missed it, send RR73 again, up to the limit", () => {
    let q = sent(atRr73(), "K1ABC PY4KS RR73", AFTER);
    for (let i = 1; i <= 3; i++) {
      q = advance(q, [row("PY4KS K1ABC R-08")], ME, THEIRS);
      expect(q).toMatchObject({ step: "rr73", resent: i, done: false });
      expect(message(q, ME)).toBe("K1ABC PY4KS RR73");
      q = sent(q, "K1ABC PY4KS RR73", AFTER);
    }
    q = advance(q, [row("PY4KS K1ABC R-08")], ME, THEIRS);
    expect(q).toMatchObject({ done: true, unconfirmed: true });
  });
  it("resend 0: the first repeat ends it, not confirmed", () => {
    const q = sent(atRr73(), "K1ABC PY4KS RR73", AFTER);
    expect(advance(q, [row("PY4KS K1ABC R-08")], ME, { theirs: true, resend: 0 })).toMatchObject({ done: true, unconfirmed: true });
  });
  it("listen 0: done as soon as the RR73 is out", () => {
    expect(sent(atRr73(), "K1ABC PY4KS RR73", { listen: 0, resend: 3 })).toMatchObject({ done: true });
  });
});

describe("calling CQ", () => {
  it("contact ends as soon as our RR73 is sent", () => {
    const q = replyTo(row("PY4KS K1ABC R-08"), ME)!;
    expect(sent(q, "K1ABC PY4KS RR73").done).toBe(true);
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

const states = (q: Qso) => pills(q, ME).map((p: Pill) => `${p.state}${p.ours ? ">" : "<"}`).join(" ");

describe("steps in the footer", () => {
  it("calling CQ: ours are CQ, report and RR73; their 73 is optional", () => {
    let q: Qso = callCq(1500, true);
    expect(states(q)).toBe("send> wait< todo> todo< todo> todo<");
    q = sent(q, "CQ PY4KS GH80");
    q = sent(q, "CQ PY4KS GH80");
    expect(pills(q, ME)[0]).toMatchObject({ times: 2, text: "CQ PY4KS GH80" });
    // K1ABC answers: we keep what we said
    const a = replyTo(row("PY4KS K1ABC FN42"), ME)!;
    q = { ...a, said: [0, 1, 2, 3, 4, 5].map((i) => a.said?.[i] ?? q.said?.[i]), times: q.times };
    expect(q.side).toBe("cq");
    expect(states(q)).toBe("done> done< send> wait< todo> todo<");
    q = advance(sent(q, "K1ABC PY4KS -12"), [row("PY4KS K1ABC R-08")], ME);
    expect(states(q)).toBe("done> done< done> done< send> wait<");
    expect(pills(q, ME)[5].optional).toBe(true);
    q = sent(q, "K1ABC PY4KS RR73", { listen: 1, resend: 3 });
    expect(states(q)).toBe("done> done< done> done< done> wait<");
    // they missed it: RR73 again, counted
    q = sent(advance(q, [row("PY4KS K1ABC R-08")], ME, { theirs: true, resend: 3 }), "K1ABC PY4KS RR73", { listen: 1, resend: 3 });
    expect(pills(q, ME)[4]).toMatchObject({ state: "done", times: 2 });
  });

  it("answering: ours are grid, R-report and 73; their CQ we reacted to is done", () => {
    let q: Qso = replyTo(row("CQ K1ABC FN42"), ME)!;
    expect(q.side).toBe("answer");
    expect(states(q)).toBe("done< send> wait< todo> todo< todo>");
    q = advance(sent(q, "K1ABC PY4KS GH80"), [row("PY4KS K1ABC -09")], ME);
    expect(states(q)).toBe("done< done> done< send> wait< todo>");
    q = advance(sent(q, "K1ABC PY4KS R-12"), [row("PY4KS K1ABC RR73")], ME);
    expect(states(q)).toBe("done< done> done< done> done< send>");
    expect(pills(q, ME).some((p) => p.optional)).toBe(false);
  });

  it("the side comes from what they sent when we join halfway", () => {
    expect(replyTo(row("PY4KS K1ABC FN42"), ME)!.side).toBe("cq");
    expect(replyTo(row("PY4KS K1ABC R-05"), ME)!.side).toBe("cq");
    expect(replyTo(row("PY4KS K1ABC -05"), ME)!.side).toBe("answer");
    expect(replyTo(row("PY4KS K1ABC RR73"), ME)!.side).toBe("answer");
    expect(replyTo(row("W1XYZ K1ABC FN42"), ME)!.side).toBe("answer");
    // they sent their report straight away: our grid never went out
    expect(states(replyTo(row("PY4KS K1ABC -05"), ME)!)).toBe("skip< skip> done< send> wait< todo>");
  });
});
