/** Where the check for a new version stands. `manual`: the person asked for it. */
export type UpdState =
  | { kind: "idle" }
  | { kind: "checking"; manual: boolean }
  | { kind: "latest"; manual: boolean }
  | { kind: "found"; version: string }
  | { kind: "failed"; why: string; manual: boolean };

/**
 * Whether the bar under the top bar shows. An automatic check speaks only
 * when there is something to install; one asked by hand always answers.
 */
export function barShows(s: UpdState, later: boolean): boolean {
  if (s.kind === "found") return !later;
  return s.kind !== "idle" && s.manual;
}

/** The menu's update item: install the version found, or check now. */
export function menuItem(s: UpdState): { key: "upd.menuInstall"; v: string } | { key: "upd.menuCheck" } {
  return s.kind === "found" ? { key: "upd.menuInstall", v: s.version } : { key: "upd.menuCheck" };
}
