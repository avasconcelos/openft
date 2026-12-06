import type { Key } from "./i18n";
import type { Meters, Radio } from "./api";

/** What openft knows about a radio model: how it is usually connected. Per model, never per station. */
export interface Kit { model: number; name: string; baud: number; ptt: "cat" | "vox"; intro: Key }

export const KITS: Kit[] = [
  { model: 3073, name: "Icom IC-7300", baud: 115200, ptt: "cat", intro: "kit.ic7300" },
  { model: 3088, name: "Xiegu G90", baud: 19200, ptt: "cat", intro: "kit.g90" },
  { model: 1043, name: "Yaesu FT-897D", baud: 9600, ptt: "vox", intro: "kit.ft897" },
];

export const kitFor = (model: number) => KITS.find((k) => k.model === model);

export type Step = "model" | "find" | "hear" | "ptt" | "test" | "done";

/** The steps for a radio of `model` (0 = no CAT cable: only audio). */
export const stepsFor = (model: number): Step[] =>
  model ? ["model", "find", "hear", "ptt", "test", "done"] : ["model", "hear", "test", "done"];

/** What the assistant has gathered so far. */
export interface Draft { model: number; modelName: string; port: string; baud: number; input: string; output: string; ptt: "cat" | "vox"; name: string }

export function radioFrom(d: Draft, id: string): Radio {
  return {
    id,
    name: d.name.trim(),
    input: d.input,
    output: d.output,
    rig: { model: d.model, port: d.model ? d.port : "", baud: d.baud, ptt: d.model ? d.ptt : "vox" },
  };
}

/** A sound level (WSJT-X dB scale) in words: silence, low, good, too high. */
export function levelWord(db: number | undefined): "none" | "low" | "good" | "high" {
  if (db === undefined || db < 10) return "none";
  if (db < 30) return "low";
  if (db <= 70) return "good";
  return "high";
}

/** Why the test transmission stopped by itself; i18n keys wz.test.stop.* */
export type StopWhy = "swr" | "tooMuch" | "noPtt" | "noPower";

/** Power above this during the 5 W test means the radio was not turned down. */
export const TEST_MAX_W = 15;

/**
 * What the radio's own meters say during the test transmission: stop at once
 * for a bad antenna or too much power; after a moment, stop when the radio is
 * not transmitting or sends no power. Without meters the person tells.
 */
export function testVerdict(m: Meters | null, onAirMs: number, catPtt: boolean): { stop: StopWhy | null; warn: "alc" | null } {
  if (!m) return { stop: null, warn: null };
  if (m.swr !== null && m.swr >= 2.5) return { stop: "swr", warn: null };
  if (m.powerW !== null && m.powerW > TEST_MAX_W) return { stop: "tooMuch", warn: null };
  if (onAirMs < 1500) return { stop: null, warn: null };
  if (catPtt && m.ptt === false) return { stop: "noPtt", warn: null };
  if (m.ptt !== false && m.powerW !== null && m.powerW < 0.5) return { stop: "noPower", warn: null };
  return { stop: null, warn: m.alc !== null && m.alc >= 0.9 ? "alc" : null };
}
