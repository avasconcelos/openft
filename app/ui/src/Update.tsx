import { useEffect, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { t } from "./i18n";

const EVERY_MS = 6 * 3600_000;

type Step = { kind: "offer" } | { kind: "down"; pct: number | null } | { kind: "install" } | { kind: "failed"; why: string };

/** A new version, offered under the top bar; nothing installs without a click. */
export function UpdateBar({ busy, halt }: { busy: boolean; halt: () => void }) {
  const [update, setUpdate] = useState<Update | null>(null);
  const [step, setStep] = useState<Step>({ kind: "offer" });
  const [later, setLater] = useState(false);

  useEffect(() => {
    if (import.meta.env.DEV) return; // a dev build has nothing to update
    const look = () => check().then((u) => u && setUpdate(u)).catch(() => {});
    look();
    const id = setInterval(look, EVERY_MS);
    return () => clearInterval(id);
  }, []);

  if (!update || later) return null;

  const install = async () => {
    halt(); // never restart with the radio keyed
    let total = 0, got = 0;
    setStep({ kind: "down", pct: null });
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          got += e.data.chunkLength;
          setStep({ kind: "down", pct: total ? Math.round((got / total) * 100) : null });
        } else setStep({ kind: "install" });
      });
      await relaunch();
    } catch (e) {
      setStep({ kind: "failed", why: String(e) });
    }
  };

  return (
    <div className="update" role="status">
      {step.kind === "down" ? <span>{step.pct === null ? t("upd.downloading") : t("upd.downloadingPct", { pct: step.pct })}</span>
        : step.kind === "install" ? <span>{t("upd.installing")}</span>
        : <>
          <span>{step.kind === "failed" ? t("upd.failed", { why: step.why }) : t("upd.ready", { v: update.version })}</span>
          {busy && <small>{t("upd.busy")}</small>}
          <button type="button" className="btn plain" onClick={() => setLater(true)}>{t("upd.later")}</button>
          <button type="button" className="btn go" disabled={busy} onClick={install}>{step.kind === "failed" ? t("upd.retry") : t("upd.install")}</button>
        </>}
    </div>
  );
}
