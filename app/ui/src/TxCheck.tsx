import type { CheckItem } from "./api";
import { t, type Key } from "./i18n";

export interface Row { id: string; ok: boolean | null; text: string }

/** What openft knows on its own side, without asking the radio. */
export interface UiFacts { volume: number; clockOk: boolean | null; grid: string }

/** The "Test without transmitting" list: the radio's answers, then openft's own settings. */
export function checkRows(items: CheckItem[], ui: UiFacts): Row[] {
  const rows: Row[] = items.map((i) => {
    const sfx = i.ok === false ? "bad" : i.ok === true ? "ok" : "warn";
    const key = `chk.${i.id}.${sfx}` as Key;
    return { id: i.id, ok: i.ok, text: t(key, { d: i.detail }) };
  });
  rows.push(ui.volume > 0
    ? { id: "volume", ok: true, text: t("chk.volume.ok", { v: ui.volume }) }
    : { id: "volume", ok: false, text: t("chk.volume.bad") });
  rows.push({ id: "clock", ok: ui.clockOk, text: t(ui.clockOk === true ? "chk.clock.ok" : ui.clockOk === false ? "chk.clock.bad" : "chk.clock.warn") });
  rows.push(ui.grid ? { id: "grid", ok: true, text: t("chk.grid.ok", { g: ui.grid }) } : { id: "grid", ok: false, text: t("chk.grid.bad") });
  return rows;
}
