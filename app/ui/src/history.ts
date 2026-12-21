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

/** Slots kept at most, however quiet the band (10 minutes of FT8). */
export const MAX_SLOTS = 40;
/** Messages kept in the band list unless the person picks another number. */
export const LIST_MAX = 200;
export const LIST_MAX_CHOICES = [100, 200, 500] as const;
/** How far from the Rx frequency a signal still counts as "on your frequency", in Hz. */
export const RX_WINDOW_HZ = 60;

/**
 * Drops the oldest slots until at most `max` messages are left. The list is
 * for the band now, not a history: on a busy band hundreds of rows would only
 * cost memory and drawing. The newest slot always stays whole.
 */
export function capRows(history: Slot[], max: number): Slot[] {
  let total = 0;
  let from = history.length;
  while (from > 0 && (from === history.length || total + history[from - 1].decodes.length <= max)) {
    total += history[from - 1].decodes.length;
    from--;
  }
  return from === 0 ? history : history.slice(from);
}

export function addSlot(history: Slot[], slot: Slot, max = LIST_MAX): Slot[] {
  return capRows([...history, slot].slice(-MAX_SLOTS), max);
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
    (filter === "rx" && Math.abs(r.freq - rxHz) <= RX_WINDOW_HZ) ||
    (filter === "new" && isNew(r));
  return history
    .map((s) => ({ label: s.label, startMs: s.startMs, rows: s.decodes.map((d) => ({ ...d, slotMs: s.startMs, info: parse(d.message, myCall) })).filter(keep) }))
    .filter((s) => s.rows.length > 0);
}

/**
 * What the Rx frequency list shows: what was heard near it, and what the
 * station we are in contact with (or just worked) sent us from anywhere.
 * A partner answering off our frequency still shows, or the contact moves on
 * with only our side on screen.
 */
export function atRx(history: Slot[], myCall: string, rxHz: number, partner: string | null): ShownSlot[] {
  const near = (r: Row) => Math.abs(r.freq - rxHz) <= RX_WINDOW_HZ;
  const fromPartner = (r: Row) => !!partner && !!myCall && r.info.call === partner && r.info.to === myCall;
  return visible(history, "all", myCall)
    .map((s) => ({ ...s, rows: s.rows.filter((r) => near(r) || fromPartner(r)) }))
    .filter((s) => s.rows.length > 0);
}

/** Drops the decodes of a slot we transmitted in: we only hear ourselves then. */
export function withoutOwnTx(slot: Slot, txSlotsMs: number[]): Slot {
  return txSlotsMs.includes(slot.startMs) ? { ...slot, decodes: [] } : slot;
}

/** What we sent that belongs on the Rx frequency: sent there, or to a station heard there. */
export function sentAtRx<T extends { message: string; freq: number }>(sent: T[], heard: ShownSlot[], rxHz: number): T[] {
  const there = new Set(heard.flatMap((s) => s.rows.map((r) => r.info.call)).filter(Boolean));
  return sent.filter((t) => Math.abs(t.freq - rxHz) <= RX_WINDOW_HZ || there.has(t.message.split(" ")[0]));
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

/** Country and flag of `call`, from the newest message it sent that we heard; empty when none. */
export function whereFrom(history: Slot[], call: string): Pick<Decode, "country" | "flag"> {
  for (let i = history.length - 1; i >= 0; i--) {
    for (const d of history[i].decodes) {
      if (d.country && parse(d.message, "").call === call) return { country: d.country, flag: d.flag ?? null };
    }
  }
  return {};
}
