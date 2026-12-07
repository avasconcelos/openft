// What the loading screen shows while openft opens. Each step has a deadline
// so the loading screen never holds the app: a slow step is left behind and
// remembered for the log.

export type BootPhase = "settings" | "radio" | "audio" | "ready" | "failed";

export interface Boot {
  phase: BootPhase;
  /** When this phase started, ms. */
  since: number;
  /** Phases that ran past their deadline. */
  slow: string[];
  error?: string;
}

export type BootEvent =
  | { kind: "settings" | "radio" | "audio"; ok: boolean; error?: string }
  | { kind: "tick" }
  | { kind: "firstRun" }
  | { kind: "retry" };

export const BOOT_DEADLINE_MS = 10_000;

const NEXT: Partial<Record<BootPhase, BootPhase>> = { settings: "radio", radio: "audio", audio: "ready" };

export const startBoot = (now: number): Boot => ({ phase: "settings", since: now, slow: [] });

export function bootStep(b: Boot, ev: BootEvent, now: number): Boot {
  const next = (slow = b.slow): Boot => ({ phase: NEXT[b.phase] ?? b.phase, since: now, slow });
  switch (ev.kind) {
    case "retry":
      return b.phase === "failed" ? startBoot(now) : b;
    case "firstRun":
      return b.phase === "settings" ? { ...b, phase: "ready", since: now } : b;
    case "tick":
      if (!NEXT[b.phase] || now - b.since <= BOOT_DEADLINE_MS) return b;
      // there is no opening without the settings: say so instead of spinning
      if (b.phase === "settings") return { ...b, phase: "failed", since: now, slow: [...b.slow, "settings"] };
      return next([...b.slow, b.phase]);
    default:
      // a late answer from a phase already left behind
      if (ev.kind !== b.phase) return b;
      if (ev.kind === "settings" && !ev.ok) return { ...b, phase: "failed", since: now, error: ev.error };
      // the radio or the audio failing does not stop opening: the status light shows it
      return next();
  }
}
