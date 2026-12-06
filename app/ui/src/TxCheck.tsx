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

const MARK = { ok: "✔", bad: "✖", warn: "!" };

/** The checklist panel: never transmits; TUNE at the end is the operator's choice. */
export function TxCheck({ rows, busy, canTune, onTune, onClose }: {
  rows: Row[] | null; busy: boolean; canTune: boolean; onTune: () => void; onClose: () => void;
}) {
  const bad = rows?.some((r) => r.ok === false);
  return (
    <div className="txpanel txcheck" role="dialog" aria-label={t("chk.title")}>
      <b>{t("chk.title")}</b>
      {busy || !rows ? <p>{t("chk.busy")}</p> : (
        <ul>
          {rows.map((r) => {
            const k = r.ok === true ? "ok" : r.ok === false ? "bad" : "warn";
            return <li key={r.id} className={k}><span aria-hidden>{MARK[k]}</span>{r.text}</li>;
          })}
        </ul>
      )}
      {rows && !busy ? <p className="sum">{t(bad ? "chk.sumBad" : "chk.sumOk")}</p> : null}
      <div className="acts">
        <button className="btn plain" onClick={onClose}>{t("chk.close")}</button>
        <button className="btn plain tune" onClick={onTune} disabled={!canTune || busy}>{t("tune.button")}</button>
      </div>
    </div>
  );
}
