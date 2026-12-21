import { slotMsOf } from "./bands";

/** Choices, in cycles, for what happens after our RR73 and for the limits of TX and the answer queue. */
export const LISTEN_CHOICES = [0, 1, 2, 3, 4] as const;
export const RESEND_CHOICES = [0, 1, 2, 3, 4, 5] as const;
export const WATCHDOG_CHOICES = [4, 8, 12, 16, 20, 24, 32, 40, 48, 60, 80, 100, 120] as const;
export const QUEUE_KEEP_CHOICES = [2, 4, 6, 8, 12, 16, 20, 24, 32, 40] as const;

/** "6 min", "1 min 30 s", "7,5 s": how long `ms` is, for the hints under the settings. */
export function duration(ms: number, locale?: string): string {
  const s = Math.round(ms / 100) / 10;
  const m = Math.floor(s / 60), r = Math.round((s - m * 60) * 10) / 10;
  const sec = `${r.toLocaleString(locale, { maximumFractionDigits: 1 })} s`;
  return m === 0 ? sec : r === 0 ? `${m} min` : `${m} min ${sec}`;
}

/** How long `n` cycles last in FT8 and in FT4. */
export const cyclesTime = (n: number, locale?: string) =>
  ({ ft8: duration(n * slotMsOf("FT8"), locale), ft4: duration(n * slotMsOf("FT4"), locale) });
