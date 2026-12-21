import { bare, isCall } from "./message";
import type { Heard, Me } from "./qso";

/** What to do with stations that call while we are busy: nothing, offer the next one, or go on to it by ourselves. */
export type QueueMode = "off" | "click" | "auto";

/** A decode as the band list has it: with the sender's country and flag when known. */
export type Caller = Heard & { country?: string | null; flag?: string | null };

/** A station waiting for us. */
export interface Waiting {
  call: string;
  /** Its latest call to us, to answer from where it is. */
  heard: Caller;
  /** When it first called, ms: the queue is in arrival order. */
  firstMs: number;
}

/** Someone not heard calling for this long has given up: two minutes of FT8. */
export const QUEUE_KEEP_MS = 120_000;

/** Their call when `h` is a station calling us, not one saying goodbye. */
function caller(h: Heard, me: Me): string | null {
  const t = h.message.trim().split(/\s+/).map(bare);
  if (t[0] !== me.call || !isCall(t[1])) return null;
  const last = t.at(-1) ?? "";
  return last === "73" || last === "RR73" || last === "RRR" ? null : t[1];
}

/**
 * The queue after a slot: new callers go to the end, known ones keep their place with their latest message,
 * and whoever is in `skip` (the station in contact, the one just worked) or was not heard for
 * `keepMs` (set in cycles in Settings) leaves. `nowMs` is the slot's start, so the queue follows the band's time.
 */
export function updateQueue(queue: Waiting[], heard: Caller[], me: Me, skip: (string | null)[], nowMs: number, keepMs = QUEUE_KEEP_MS): Waiting[] {
  const out = queue.map((w) => ({ ...w }));
  for (const h of heard) {
    const call = caller(h, me);
    if (!call) continue;
    const known = out.find((w) => w.call === call);
    if (known) known.heard = h;
    else out.push({ call, heard: h, firstMs: h.slotMs });
  }
  return out.filter((w) => !skip.includes(w.call) && nowMs - w.heard.slotMs < keepMs);
}

export const withoutCall = (queue: Waiting[], call: string) => queue.filter((w) => w.call !== call);
