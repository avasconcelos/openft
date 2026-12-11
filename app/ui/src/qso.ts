import { slotMsOf, type FtMode } from "./bands";
/**
 * Contact sequence (WSJT-X standard messages), driven by the decodes.
 *
 * Calling CQ:     CQ ME GRID → (you pick who answered) → report → RR73
 * Answering:      DX ME GRID → R+report → 73
 */
import { bare, isCall } from "./message";

export type Step = "cq" | "grid" | "report" | "rreport" | "rr73" | "73" | "wait73";

/** Slots to wait for their 73 after our RR73 (one minute). */
export const WAIT_73_SLOTS = 4;

export interface Qso {
  step: Step;
  /** The other station; null while calling CQ. */
  dx: string | null;
  /** Report we send them, e.g. "-07". */
  report: string;
  /** Transmit in even periods (second 00/30) or odd ones (15/45). */
  even: boolean;
  /** Audio frequency we transmit on, Hz. */
  freq: number;
  done: boolean;
  /** Slots already waited for their 73. */
  waited?: number;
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
  return { step: "cq", dx: null, report: "", even, freq, done: false };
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
    case "wait73": return "";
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
    return dx ? { ...base, ...learned(t.length >= 3 ? t.at(-1)! : ""), step: "grid", dx } : null;
  }
  if (!isCall(t[0]) || !isCall(t[1])) return null;
  const known = { ...base, ...learned(t[2] ?? ""), dx: t[1] };
  if (t[0] === me.call) {
    const s = nextStep(t[2] ?? "");
    if (!s) return null;
    return s === "done" ? { ...known, step: "73", done: true } : { ...known, step: s };
  }
  return { ...known, step: "grid", rcvd: undefined };
}

/** New decodes arrived: move on if the other station answered us. */
export function advance(q: Qso, heard: Heard[], me: Me): Qso {
  if (q.done || !q.dx) return q;
  if (q.step === "wait73") {
    const got73 = heard.some((h) => words(h.message).join(" ") === `${me.call} ${q.dx} 73`);
    const waited = (q.waited ?? 0) + 1;
    return got73 || waited >= WAIT_73_SLOTS ? { ...q, done: true } : { ...q, waited };
  }
  for (const h of heard) {
    const t = words(h.message);
    if (t[0] !== me.call || t[1] !== q.dx) continue;
    const s = nextStep(t[2] ?? "");
    if (!s) continue;
    const got = learned(t[2] ?? "");
    if (s === "done") return { ...q, ...got, done: true };
    // their grid again means they did not get our report yet: keep sending it
    if (s === "report" && q.step !== "grid") continue;
    const report = q.step === "grid" ? formatReport(h.snr) : q.report;
    if (s !== q.step) return { ...q, ...got, step: s, report };
  }
  return q;
}

/** A transmission ended: after RR73 we wait for their 73 (when `wait73`); our 73 closes the contact. */
export function sent(q: Qso, msg: string, wait73 = true): Qso {
  const last = msg.trim().split(/\s+/).at(-1);
  if (!q.dx) return q;
  if (last === "RR73") return wait73 ? { ...q, step: "wait73", waited: 0 } : { ...q, done: true };
  return last === "73" ? { ...q, done: true } : q;
}

/** Name of the step shown in the footer. */
export function stepLabel(q: Qso): "cq" | "report" | "confirm" | "bye" | "73" {
  switch (q.step) {
    case "cq":
    case "grid": return "cq";
    case "report": return "report";
    case "rreport": return "confirm";
    case "wait73": return "73";
    default: return "bye";
  }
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
