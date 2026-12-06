import { parse, type Info } from "./message";

export interface Decode {
  snr: number;
  dt: number;
  freq: number;
  message: string;
  /** Country of the sender (cty.dat name). */
  country?: string | null;
  /** Its flag code (flag-icons), e.g. "br". */
  flag?: string | null;
}

export interface Slot {
  /** When the decoding ended (Unix ms); set on decodes from the radio. */
  decodedMs?: number;
  label: string;
  startMs: number;
  decodes: Decode[];
}

export interface Row extends Decode {
  info: Info;
  /** Start of the slot it was heard in, ms. */
  slotMs: number;
  /** Our own transmission. */
  tx?: boolean;
}

/** "new": stations from a country never contacted. */
export type Filter = "all" | "cq" | "me" | "rx" | "new";

/** Slots kept on screen (10 minutes of FT8). */
export const MAX_SLOTS = 40;
/** How far from the Rx frequency a signal still counts as "on your frequency", in Hz. */
export const RX_WINDOW_HZ = 60;

export function addSlot(history: Slot[], slot: Slot): Slot[] {
  return [...history, slot].slice(-MAX_SLOTS);
}

/** Slots with their rows after the filter; slots left empty are dropped. */
export interface ShownSlot {
  label: string;
  startMs: number;
  rows: Row[];
}

export function visible(history: Slot[], filter: Filter, myCall: string, rxHz = 0, isNew: (r: Row) => boolean = () => false): ShownSlot[] {
  const keep = (r: Row) =>
    filter === "all" ||
    (filter === "cq" && r.info.kind === "cq") ||
    (filter === "me" && r.info.kind === "me") ||
    (filter === "rx" && (r.info.kind === "me" || Math.abs(r.freq - rxHz) <= RX_WINDOW_HZ)) ||
    (filter === "new" && isNew(r));
  return history
    .map((s) => ({ label: s.label, startMs: s.startMs, rows: s.decodes.map((d) => ({ ...d, slotMs: s.startMs, info: parse(d.message, myCall) })).filter(keep) }))
    .filter((s) => s.rows.length > 0);
}

/** Drops the decodes of a slot we transmitted in: we only hear ourselves then. */
export function withoutOwnTx(slot: Slot, txSlotsMs: number[]): Slot {
  return txSlotsMs.includes(slot.startMs) ? { ...slot, decodes: [] } : slot;
}

/** Adds our transmissions to a list of slots, in time order. */
export function withSent(slots: ShownSlot[], sent: { slotMs: number; message: string; freq: number }[], myCall: string): ShownSlot[] {
  const own = sent.map((t) => ({
    label: new Date(t.slotMs).toISOString().slice(11, 19).replace(/:/g, ""),
    startMs: t.slotMs,
    rows: [{ snr: 0, dt: 0, freq: t.freq, message: t.message, slotMs: t.slotMs, tx: true, info: parse(t.message, myCall) }],
  }));
  return [...slots, ...own].sort((a, b) => a.startMs - b.startMs);
}
