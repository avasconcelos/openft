/** The longest gap between the two clicks of a double click on a station. */
export const DOUBLE_MS = 500;

/**
 * Two clicks closer than this are one press of a worn mouse button bouncing
 * (seen at 77 and 93 ms), never a double click: a person's is slower.
 */
export const BOUNCE_MS = 120;

export type Click = { key: string; at: number };

/**
 * Whether `now` completes a double click after `prev`. The browser's own
 * double click was seen firing for a single click well after an earlier
 * double click; calling a station is a transmission, so openft checks itself.
 */
export const isDouble = (prev: Click | null, now: Click): boolean =>
  !!prev && prev.key === now.key && now.at - prev.at >= BOUNCE_MS && now.at - prev.at <= DOUBLE_MS;

/**
 * Click handlers for things that call on a double click: `onClick` runs the
 * single click, and `onDoubleClick` runs `call` only when openft saw the two
 * clicks itself. Every click goes to `log`, so a stray call can be traced.
 */
export function doubleClicks(log: (line: string) => void) {
  let clicks: Click[] = [];
  return {
    click(key: string, single: () => void) {
      const at = performance.now();
      const last = clicks.at(-1);
      if (last && last.key === key && at - last.at < BOUNCE_MS) {
        log(`click ${key}: bounce ignored (${Math.round(at - last.at)} ms)`);
        return;
      }
      clicks = [...clicks, { key, at }].slice(-2);
      log(`click ${key}`);
      single();
    },
    double(key: string, call: () => void) {
      const [prev, last] = clicks.length === 2 ? clicks : [null, clicks[0] ?? null];
      const ok = !!last && last.key === key && isDouble(prev, last);
      log(`double click ${key}: ${ok ? "calling" : "ignored"}`);
      if (ok) call();
    },
  };
}
