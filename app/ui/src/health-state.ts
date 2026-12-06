/** One thing the station depends on (clock, audio, radio, online services) and how it is doing. */
export type Light = "ok" | "wait" | "warn" | "bad";
export type Status = { id: string; state: Light; text: string };

const RANK: Record<Light, number> = { ok: 0, wait: 1, warn: 2, bad: 3 };

/** The single light shows the worst state of all. */
export const worst = (all: Status[]): Light =>
  all.reduce<Light>((w, s) => (RANK[s.state] > RANK[w] ? s.state : w), "ok");

/** Ids that just went bad: the list opens by itself once for each new failure. */
export const newlyBad = (before: Status[], now: Status[]): string[] =>
  now.filter((s) => s.state === "bad" && before.find((b) => b.id === s.id)?.state !== "bad").map((s) => s.id);
