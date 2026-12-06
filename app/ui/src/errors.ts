import { t, type Key } from "./i18n";

/** Messages from the Rust side (always English) that the screen can say in the user's language. */
const KNOWN: [RegExp, Key, (m: RegExpMatchArray) => Record<string, string>][] = [
  [/^Hamlib \(rigctld\) is not installed$/, "err.noHamlib", () => ({})],
  [/^the radio did not answer: (.+)$/s, "err.noAnswer", (m) => ({ why: m[1] })],
  [/^the radio refused the command \(Hamlib (.+)\)$/, "err.refused", (m) => ({ code: m[1] })],
  [/^the audio output to the radio is not open$/, "err.noOutput", () => ({})],
  [/^the radio is not connected$/, "err.noRadio", () => ({})],
  [/^PTT is set to CAT, but the radio is not connected$/, "err.catPttNoRig", () => ({})],
  [/^no contacts in the log yet$/, "err.emptyLog", () => ({})],
];

/** The error in the user's language, or null when openft does not know it. */
export function knownError(raw: unknown): string | null {
  const s = String(raw).replace(/^Error:\s*/, "");
  for (const [re, key, vars] of KNOWN) {
    const m = s.match(re);
    if (m) return t(key, vars(m));
  }
  return null;
}

/** The error in the user's language when known; otherwise as it came (technical, English). */
export const humanError = (raw: unknown): string => knownError(raw) ?? String(raw);
