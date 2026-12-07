import { useEffect, useRef, useState } from "react";
import * as api from "./api";
import { humanError } from "./errors";
import { t } from "./i18n";

/**
 * Copies text: the clipboard API first, then the older copy command,
 * which works in more webviews (WebKitGTK refuses the first one at times).
 */
export async function copyText(text: string): Promise<boolean> {
  if (await navigator.clipboard?.writeText(text).then(() => true, () => false)) return true;
  const box = document.createElement("textarea");
  box.value = text;
  box.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(box);
  box.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  box.remove();
  return ok;
}

/**
 * When copying fails: the whole report in a box, already selected, with
 * what to do with it, so Ctrl+C works by hand.
 */
export function ReportBox({ text, path, onClose }: { text: string; path?: string; onClose: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    area.current?.focus();
    area.current?.select();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const again = async () => {
    area.current?.select();
    setCopied(await copyText(text));
  };
  return (
    <div className="reportback" role="dialog" aria-modal="true" aria-label={t("report.title")}>
      <div className="reportbox">
        <h3>{t("report.title")}</h3>
        <p>{t("report.how")}</p>
        {path && <p className="muted">{t("report.saved", { path })}</p>}
        <textarea ref={area} readOnly value={text} spellCheck={false} onFocus={(e) => e.target.select()} />
        <div className="acts">
          {copied && <small className="ok">✔ {t("wz.copied")}</small>}
          <button type="button" className="btn plain" onClick={again}>{t("report.copy")}</button>
          <button type="button" className="btn go" onClick={onClose}>{t("report.close")}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * "Copy report" outside Settings (opening, a crash): copies the diagnostics,
 * or shows them in a box when the clipboard refuses. `where` goes in the report.
 */
export function useCopyReport(where: string) {
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState<{ text: string; path: string } | null>(null);
  const copy = async () => {
    try {
      const [text, path] = await api.diagnostics(`${navigator.userAgent} ${where}`);
      if (await copyText(text)) setNote(t("set.diagCopied", { path }));
      else setShown({ text, path });
    } catch (e) {
      setNote(humanError(e));
    }
  };
  const box = shown && <ReportBox text={shown.text} path={shown.path} onClose={() => setShown(null)} />;
  return { copy, note, box };
}
