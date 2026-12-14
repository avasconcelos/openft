import { t, type Key } from "./i18n";
import type { WorkedState } from "./worked";

const NAMES: Partial<Record<WorkedState, Key>> = { country: "wlabel.country", call: "wlabel.call", band: "wlabel.band" };

/** The log's mark said in words, at the end of the row; shown only with "highlight the whole row". */
export function WorkedLabel({ state }: { state: WorkedState | undefined }) {
  const name = state && NAMES[state];
  return <span className="wlabel">{name && <b>{t(name)}</b>}</span>;
}
