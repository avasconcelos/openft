import type { Radio } from "./api";

/** Whether openft can ask the radio if it is on: CAT on a serial port (not a rigctld already running, model 2). */
export const probeable = (r: Radio): boolean => r.rig.model > 2 && !!r.rig.port;

export type Pick = { kind: "active" } | { kind: "switch"; to: string } | { kind: "choose"; ids: string[] } | { kind: "none" };

/**
 * Which radio to use on opening, from who answered (`answers` holds only the
 * radios that can be asked). A radio that cannot be asked is used as it is.
 */
export function pickRadio(activeId: string, answers: Record<string, boolean>): Pick {
  if (!(activeId in answers) || answers[activeId]) return { kind: "active" };
  const on = Object.keys(answers).filter((id) => answers[id]);
  if (on.length === 1) return { kind: "switch", to: on[0] };
  if (on.length > 1) return { kind: "choose", ids: on };
  return { kind: "none" };
}
