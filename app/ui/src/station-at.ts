/**
 * Who is heard where the RX line was put: the station whose signal starts
 * within half a signal (`bw` Hz) of `rxHz`, the nearest, and the latest heard
 * among equals. null: nobody there.
 */
export function stationAt(rows: { freq: number; slotMs: number; info: { call?: string | null } }[], rxHz: number, bw: number): string | null {
  let best: (typeof rows)[number] | null = null;
  for (const r of rows) {
    const d = Math.abs(r.freq - rxHz);
    if (!r.info.call || d > bw / 2) continue;
    const bd = best ? Math.abs(best.freq - rxHz) : Infinity;
    if (d < bd || (d === bd && r.slotMs >= best!.slotMs)) best = r;
  }
  return best?.info.call ?? null;
}
