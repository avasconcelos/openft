/** One thing the station depends on (clock, audio, radio, online services) and how it is doing. */
export type Light = "ok" | "wait" | "warn" | "bad";
/**
 * `label` and `value` are the short line in the list ("Clock", "ok, -0.2 s");
 * `text` is the full sentence, read aloud and shown under the line when something is wrong.
 */
export type Status = { id: string; state: Light; label: string; value: string; text: string };

const RANK: Record<Light, number> = { ok: 0, wait: 1, warn: 2, bad: 3 };

/** The single light shows the worst state of all. */
export const worst = (all: Status[]): Light =>
  all.reduce<Light>((w, s) => (RANK[s.state] > RANK[w] ? s.state : w), "ok");

/** Ids that just went bad: the list opens by itself once for each new failure. */
export const newlyBad = (before: Status[], now: Status[]): string[] =>
  now.filter((s) => s.state === "bad" && before.find((b) => b.id === s.id)?.state !== "bad").map((s) => s.id);

/** How far the PC's clock is off (`offsetS` > 0: behind the server), signed: "-0.2 s". */
export function clockOffset(offsetS: number, loc: string): string {
  const pc = offsetS === 0 ? 0 : -offsetS;
  const n = new Intl.NumberFormat(loc, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(pc);
  return `${n} s`;
}
