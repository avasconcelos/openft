import { useState, type ReactNode } from "react";
import * as api from "./api";
import type { Boot } from "./boot";
import { humanError } from "./errors";
import { t } from "./i18n";
import { copyText, ReportBox } from "./Report";

/**
 * Covers the screen while openft opens, so the default layout never flashes
 * before the person's own. `children` replaces the step text (waiting for
 * the radio, choosing one).
 */
export function Loading({ boot, onRetry, children }: { boot: Boot; onRetry: () => void; children?: ReactNode }) {
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState<{ text: string; path: string } | null>(null);
  const copy = async () => {
    try {
      const [text, path] = await api.diagnostics(`${navigator.userAgent} boot ${boot.phase}`);
      if (await copyText(text)) setNote(t("set.diagCopied", { path }));
      else setShown({ text, path });
    } catch (e) {
      setNote(humanError(e));
    }
  };
  const failed = boot.phase === "failed";
  return (
    <div className="loading" role="status" aria-live="polite">
      <div className="brand">open<span>ft</span></div>
      {!failed && !children && (
        <>
          <div className="bars" aria-hidden>{[0, 1, 2, 3, 4, 5, 6].map((i) => <i key={i} style={{ animationDelay: `${i * 90}ms` }} />)}</div>
          <p>{t(`boot.${boot.phase === "ready" ? "audio" : boot.phase}`)}</p>
        </>
      )}
      {!failed && children}
      {failed && (
        <div className="problem">
          <p>{t("boot.failed")}</p>
          {boot.error && <p className="muted">{boot.error}</p>}
          <div className="acts">
            <button type="button" className="btn plain" onClick={copy}>{t("wz.report")}</button>
            <button type="button" className="btn go" onClick={onRetry}>{t("boot.retry")}</button>
          </div>
          {note && <small className="muted">{note}</small>}
        </div>
      )}
      {shown && <ReportBox text={shown.text} path={shown.path} onClose={() => setShown(null)} />}
    </div>
  );
}
