/**
 * Contact sequence (WSJT-X standard messages), driven by the decodes.
 *
 * Calling CQ:     CQ ME GRID → (you pick who answered) → report → RR73
 * Answering:      DX ME GRID → R+report → 73
 */
import { isCall } from "./message";

export type Step = "cq" | "grid" | "report" | "rreport" | "rr73" | "73";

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

export const isEvenSlot = (slotMs: number) => Math.floor(slotMs / 15_000) % 2 === 0;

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

/** Double-click on a decode: start (or continue) a contact with its sender. */
export function replyTo(h: Heard, me: Me): Qso | null {
  const t = h.message.trim().split(/\s+/);
  const base = { report: formatReport(h.snr), even: !isEvenSlot(h.slotMs), freq: Math.round(h.freq), done: false };
  if (t[0] === "CQ") {
    const dx = t.length >= 4 ? t[2] : t[1];
    return dx ? { ...base, step: "grid", dx } : null;
  }
  if (!isCall(t[0]) || !isCall(t[1])) return null;
  if (t[0] === me.call) {
    const s = nextStep(t[2] ?? "");
    if (!s) return null;
    return s === "done" ? { ...base, step: "73", dx: t[1], done: true } : { ...base, step: s, dx: t[1] };
  }
  return { ...base, step: "grid", dx: t[1] };
}

/** New decodes arrived: move on if the other station answered us. */
export function advance(q: Qso, heard: Heard[], me: Me): Qso {
  if (q.done || !q.dx) return q;
  for (const h of heard) {
    const t = h.message.trim().split(/\s+/);
    if (t[0] !== me.call || t[1] !== q.dx) continue;
    const s = nextStep(t[2] ?? "");
    if (!s) continue;
    if (s === "done") return { ...q, done: true };
    // their grid again means they did not get our report yet: keep sending it
    if (s === "report" && q.step !== "grid") continue;
    const report = q.step === "grid" ? formatReport(h.snr) : q.report;
    if (s !== q.step) return { ...q, step: s, report };
  }
  return q;
}

/** A transmission ended: RR73 or 73 close the contact. */
export function sent(q: Qso, msg: string): Qso {
  const last = msg.trim().split(/\s+/).at(-1);
  return q.dx && (last === "RR73" || last === "73") ? { ...q, done: true } : q;
}

/** Name of the step shown in the footer. */
export function stepLabel(q: Qso): "CQ" | "Sinal" | "Confirmar" | "Despedir" {
  switch (q.step) {
    case "cq":
    case "grid": return "CQ";
    case "report": return "Sinal";
    case "rreport": return "Confirmar";
    default: return "Despedir";
  }
}
