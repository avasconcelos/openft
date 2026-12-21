import { slotMsOf, type FtMode } from "./bands";
/**
 * Contact sequence (WSJT-X standard messages), driven by the decodes.
 *
 * Calling CQ:     CQ ME GRID → (you pick who answered) → report → RR73
 * Answering:      DX ME GRID → R+report → 73
 */
import { bare, isCall } from "./message";

/** "check": our RR73 went out, and we listen whether they got it (see {@link AfterRr73}). */
export type Step = "cq" | "grid" | "report" | "rreport" | "rr73" | "73" | "check";

/**
 * What happens after our RR73, as the WSJT-X guide asks ("log a QSO when you send RR73 if you are
 * reasonably confident it will be copied... watch for any indication that it was not"). Both come from Settings.
 */
export interface AfterRr73 {
  /** Their cycles to listen to before the contact counts; 0 ends it as soon as the RR73 is out. */
  listen: number;
  /** RR73 sent again at most this many times when they repeat their R-report (they did not copy it). */
  resend: number;
}

/** Which side of the standard exchange we are on: we called CQ, or we answered someone's. */
export type Side = "cq" | "answer";

export interface Qso {
  step: Step;
  /** Unknown only in contacts made before this was kept: then taken as "cq" when calling CQ. */
  side?: Side;
  /** The six messages of the exchange (CQ, grid, report, R-report, RR73/RRR, 73) as they went out or came in. */
  said?: (string | undefined)[];
  /** How many times each of our messages went out. */
  times?: number[];
  /** The other station; null while calling CQ. */
  dx: string | null;
  /** Report we send them, e.g. "-07". */
  report: string;
  /** Transmit in even periods (second 00/30) or odd ones (15/45). */
  even: boolean;
  /** Audio frequency we transmit on, Hz. */
  freq: number;
  done: boolean;
  /** While checking: their cycles still to listen to. */
  left?: number;
  /** Times our RR73 was sent again. */
  resent?: number;
  /** Ended without them copying our RR73: not a contact, nothing goes into the log. */
  unconfirmed?: boolean;
  /** Their grid, when they sent it. */
  grid?: string;
  /** Report they gave us, e.g. "-09". */
  rcvd?: string;
  /** When the contact started, ms. */
  startMs?: number;
}

export interface Me {
  call: string;
  grid: string;
}

export interface Heard {
  message: string;
  snr: number;
  freq: number;
  /** Start of the slot it was heard in, ms. */
  slotMs: number;
}

const GRID = /^[A-R]{2}\d{2}$/;

export const formatReport = (snr: number) => {
  const n = Math.max(-30, Math.min(49, Math.round(snr)));
  return (n < 0 ? "-" : "+") + String(Math.abs(n)).padStart(2, "0");
};

export const isEvenSlot = (slotMs: number, mode: FtMode = "FT8") => Math.floor(slotMs / slotMsOf(mode)) % 2 === 0;

/** While a contact or a CQ runs, or anything is on the air (TUNE too), RX, TX and the station picked stay put:
 * the transmission keeps its frequency, so moving a line would show something that is not happening. */
export const locks = (q: Qso | null, onAir: boolean) => (!!q && !q.done) || onAir;

export function callCq(freq: number, even: boolean): Qso {
  return { step: "cq", side: "cq", dx: null, report: "", even, freq, done: false };
}

/** Which of the six messages of the exchange `msg` is: 0 CQ, 1 grid, 2 report, 3 R-report, 4 RR73/RRR, 5 73. */
export function msgIndex(msg: string): number | null {
  const t = words(msg);
  if (t[0] === "CQ") return 0;
  const x = t[2] ?? "";
  if (x === "RR73" || x === "RRR") return 4;
  if (x === "73") return 5;
  if (/^R[+-]\d+$/.test(x)) return 3;
  if (/^[+-]\d+$/.test(x)) return 2;
  if (GRID.test(x) || x === "") return 1;
  return null;
}

/** `q` with `msg` noted as said; `ours` also counts how many times it went out. */
function noted(q: Qso, msg: string, ours: boolean): Qso {
  const i = msgIndex(msg);
  if (i === null) return q;
  const said = [...(q.said ?? [])];
  said[i] = msg;
  if (!ours) return { ...q, said };
  const times = [...(q.times ?? [])];
  times[i] = (times[i] ?? 0) + 1;
  return { ...q, said, times };
}

/** The message to send now. */
export function message(q: Qso, me: Me): string {
  const grid = me.grid.slice(0, 4).toUpperCase();
  const head = `${q.dx} ${me.call}`;
  switch (q.step) {
    case "cq": return `CQ ${me.call} ${grid}`;
    case "grid": return `${head} ${grid}`;
    case "report": return `${head} ${q.report}`;
    case "rreport": return `${head} R${q.report}`;
    case "rr73": return `${head} RR73`;
    case "73": return `${head} 73`;
    case "check": return ""; // nothing goes out while we listen
  }
}

/** What to send after hearing `extra` from the other station (addressed to me). */
function nextStep(extra: string): Step | "done" | null {
  // RR73 first: it also looks like a grid square
  if (extra === "RR73" || extra === "RRR") return "73";
  if (extra === "73") return "done";
  if (GRID.test(extra) || extra === "") return "report";
  if (/^[+-]\d+$/.test(extra)) return "rreport";
  if (/^R[+-]\d+$/.test(extra)) return "rr73";
  return null;
}

/** What a message's last word tells us for the log: their grid or the report they gave us. */
function learned(extra: string): Pick<Qso, "grid" | "rcvd"> {
  if (GRID.test(extra) && extra !== "RR73") return { grid: extra };
  const r = /^R?([+-]\d+)$/.exec(extra);
  return r ? { rcvd: r[1] } : {};
}

/** The words of a received message, special calls without their brackets (see `bare`), so they match the station we work. */
function words(msg: string): string[] {
  return msg.trim().split(/\s+/).map(bare);
}

/** Double-click on a decode: start (or continue) a contact with its sender. */
export function replyTo(h: Heard, me: Me, mode: FtMode = "FT8"): Qso | null {
  const t = words(h.message);
  const base = { report: formatReport(h.snr), even: !isEvenSlot(h.slotMs, mode), freq: Math.round(h.freq), done: false };
  if (t[0] === "CQ") {
    const dx = t.length >= 4 ? t[2] : t[1];
    return dx ? noted({ ...base, ...learned(t.length >= 3 ? t.at(-1)! : ""), step: "grid", side: "answer", dx }, h.message, false) : null;
  }
  if (!isCall(t[0]) || !isCall(t[1])) return null;
  const known = { ...base, ...learned(t[2] ?? ""), dx: t[1] };
  if (t[0] === me.call) {
    const s = nextStep(t[2] ?? "");
    if (!s) return null;
    // what they sent tells the side: the one who called CQ sends the report and the RR73
    const side: Side = s === "rreport" || s === "73" ? "answer" : "cq";
    return noted(s === "done" ? { ...known, side, step: "73", done: true } : { ...known, side, step: s }, h.message, false);
  }
  return { ...known, step: "grid", side: "answer", rcvd: undefined };
}

/**
 * New decodes arrived: move on if the other station answered us. While checking after our RR73,
 * only their cycles count (`theirs`: the decodes are from a cycle they transmit in).
 */
export function advance(q: Qso, heard: Heard[], me: Me, check: { theirs: boolean; resend: number } = { theirs: true, resend: 0 }): Qso {
  if (q.done || !q.dx) return q;
  if (q.step === "check") {
    if (!check.theirs) return q;
    const said = heard.map((h) => words(h.message)).filter((t) => t[0] === me.call && t[1] === q.dx).map((t) => t[2] ?? "");
    const bye = heard.find((h) => { const t = words(h.message); return t[0] === me.call && t[1] === q.dx && ["73", "RR73", "RRR"].includes(t[2] ?? ""); });
    if (bye) return noted({ ...q, done: true }, bye.message, false);
    if (said.some((x) => /^R[+-]\d+$/.test(x))) {
      const resent = q.resent ?? 0;
      return resent < check.resend ? { ...q, step: "rr73", resent: resent + 1 } : { ...q, done: true, unconfirmed: true };
    }
    const left = (q.left ?? 1) - 1;
    return left <= 0 ? { ...q, done: true } : { ...q, left };
  }
  for (const h of heard) {
    const t = words(h.message);
    if (t[0] !== me.call || t[1] !== q.dx) continue;
    const s = nextStep(t[2] ?? "");
    if (!s) continue;
    const got = learned(t[2] ?? "");
    if (s === "done") return noted({ ...q, ...got, done: true }, h.message, false);
    // their grid again means they did not get our report yet: keep sending it
    if (s === "report" && q.step !== "grid") continue;
    const report = q.step === "grid" ? formatReport(h.snr) : q.report;
    if (s !== q.step) return noted({ ...q, ...got, step: s, report }, h.message, false);
  }
  return q;
}

/** A transmission ended. Our 73 (answering) closes the contact: their RR73 or RRR came first.
 * Our RR73 (calling CQ) closes it too, or starts listening whether they copied it (`after.listen`). */
export function sent(q: Qso, msg: string, after: AfterRr73 = { listen: 0, resend: 0 }): Qso {
  const last = msg.trim().split(/\s+/).at(-1);
  q = noted(q, msg, true);
  if (!q.dx) return q;
  if (last === "RR73") return after.listen > 0 ? { ...q, step: "check", left: after.listen } : { ...q, done: true };
  return last === "73" ? { ...q, done: true } : q;
}

/** The six messages of the exchange, named for the steps in the footer. */
export const PILLS = ["cq", "grid", "report", "confirm", "got", "73"] as const;

export interface Pill {
  key: (typeof PILLS)[number];
  /** We send this one (else they do). */
  ours: boolean;
  /** done: went out or came in; send: ours now; wait: theirs, listened for now; skip: passed without it; todo: later. */
  state: "done" | "send" | "wait" | "skip" | "todo";
  /** The message as it went out or came in (or will go out, for ours now). */
  text?: string;
  /** How many times ours went out, when more than once. */
  times?: number;
  /** Their 73 after our RR73: a courtesy the exchange does not need. */
  optional: boolean;
}

/** The footer's steps: the six messages, who sends each, and where the contact stands. */
export function pills(q: Qso, me: Me): Pill[] {
  const side = q.side ?? "cq";
  const said = q.said ?? [];
  // the one going out now; while checking, ours (RR73) is out and their 73 is listened for
  const now = q.step === "check" ? 5 : msgIndex(message(q, me)) ?? 0;
  return PILLS.map((key, i) => {
    const ours = side === "cq" ? i % 2 === 0 : i % 2 === 1;
    const state: Pill["state"] =
      q.step === "check" ? (i < 5 ? (said[i] ? "done" : "skip") : "wait")
      : i < now ? (said[i] ? "done" : "skip")
      : i === now ? (ours ? "send" : "wait")
      : i === now + 1 ? "wait"
      : "todo";
    const times = ours ? q.times?.[i] : undefined;
    return {
      key, ours, state,
      text: said[i] ?? (state === "send" ? message(q, me) : undefined),
      ...(times && times > 1 ? { times } : {}),
      optional: side === "cq" && i === 5,
    };
  });
}

/** Who to answer when several stations reply to our CQ. */
export type CqPolicy = "strongest" | "farthest" | "manual";

/** Centre of a 4-character Maidenhead grid square, in degrees. */
function gridCentre(grid: string): [number, number] | null {
  const g = grid.toUpperCase();
  if (!/^[A-R]{2}\d{2}/.test(g)) return null;
  const lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2 + 1;
  const lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]) + 0.5;
  return [lat, lon];
}

/** Great-circle distance between two grid squares, km; null if either is invalid. */
export function distanceKm(a: string, b: string): number | null {
  const p = gridCentre(a), q = gridCentre(b);
  if (!p || !q) return null;
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [p[0] * rad, p[1] * rad, q[0] * rad, q[1] * rad];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}

/** While calling CQ: the answer to take up under `policy`, or null to keep calling. */
export function pickAnswer(q: Qso, heard: Heard[], me: Me, policy: CqPolicy): Heard | null {
  if (q.step !== "cq" || policy === "manual") return null;
  const answers = heard.filter((h) => {
    const t = words(h.message);
    return t[0] === me.call && isCall(t[1]);
  });
  if (!answers.length) return null;
  const score = (h: Heard) => {
    if (policy === "strongest") return h.snr;
    const grid = words(h.message)[2] ?? "";
    return distanceKm(me.grid, grid) ?? -1;
  };
  return answers.reduce((best, h) => (score(h) > score(best) ? h : best));
}
