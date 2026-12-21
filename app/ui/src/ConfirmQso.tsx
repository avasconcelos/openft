import { useEffect, useRef } from "react";
import { modeOf, type Contact } from "./api";
import { formatHz } from "./bands";
import { countryName } from "./country";
import { t } from "./i18n";
import { localHm } from "./localtime";

/**
 * A contact just ended: asks, in the middle of the screen, whether it goes into the log.
 * Esc does not discard, so a stray key never loses a contact; only the two buttons close it.
 * The TX bar stays above the dimmed screen, so Stop keeps working while this is open.
 */
export function ConfirmQso({ contact, n, total, onSave, onDiscard }: {
  contact: Contact;
  n: number;
  total: number;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const save = useRef<HTMLButtonElement>(null);
  useEffect(() => save.current?.focus(), [contact]);
  const c = contact;
  return (
    <div className="confirmback" role="dialog" aria-modal="true" aria-label={t("confirm.title")}>
      <div className="confirmbox">
        <header>
          <h3>{t("confirm.title")}</h3>
          {total > 1 && <small>{t("confirm.of", { n, total })}</small>}
        </header>
        <div className="who">
          <strong className="mono">{c.call}</strong>
          {c.country && <span>{c.flag && <span className={`flag fi fi-${c.flag}`} />} {countryName(c.country, c.flag)}</span>}
        </div>
        <p>{[localHm(c.endMs), c.band, modeOf(c), formatHz(c.freqHz)].filter(Boolean).join(" · ")}</p>
        <dl>
          <div><dt>{t("confirm.sent")}</dt><dd className="mono">{c.rstSent}</dd></div>
          <div><dt>{t("confirm.rcvd")}</dt><dd className="mono">{c.rstRcvd}</dd></div>
          {c.grid && <div><dt>{t("lv.col.grid")}</dt><dd className="mono">{c.grid}</dd></div>}
        </dl>
        <div className="acts">
          <button type="button" className="btn plain" onClick={onDiscard}>{t("confirm.discard")}</button>
          <button type="button" className="btn go" ref={save} onClick={onSave}>{t("confirm.save")}</button>
        </div>
      </div>
    </div>
  );
}
