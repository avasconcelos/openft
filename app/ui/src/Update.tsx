import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import * as api from "./api";
import { t } from "./i18n";
import { useCopyReport } from "./Report";
import { barShows, type UpdState } from "./update-state";

const EVERY_MS = 6 * 3600_000;

type Step = { kind: "down"; pct: number | null } | { kind: "install" } | { kind: "failed"; why: string };

/**
 * New versions: looked for on opening and every 6 hours, or when the person
 * asks. Every check and its result go to the log, so a report shows why
 * nothing was offered. Nothing installs without a click.
 */
export function useUpdates(halt: () => void) {
  const [state, setState] = useState<UpdState>({ kind: "idle" });
  const [update, setUpdate] = useState<Update | null>(null);
  const [later, setLater] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [current, setCurrent] = useState("");

  const look = useCallback(async (manual: boolean) => {
    if (import.meta.env.DEV && !manual) return; // a dev build has nothing to update
    setState((s) => (s.kind === "found" && !manual ? s : { kind: "checking", manual }));
    try {
      const u = await check();
      if (u) {
        setUpdate(u);
        setState({ kind: "found", version: u.version });
        if (manual) setLater(false);
        api.logUi(`update: ${u.version} is available`);
      } else {
        setState((s) => (s.kind === "found" ? s : { kind: "latest", manual }));
        api.logUi("update: openft is up to date");
      }
    } catch (e) {
      setState((s) => (s.kind === "found" && !manual ? s : { kind: "failed", why: String(e), manual }));
      api.logUi(`update: could not check: ${e}`);
    }
  }, []);

  useEffect(() => {
    getVersion().then(setCurrent).catch(() => {}); // only shown in the menu
    look(false);
    const id = setInterval(() => look(false), EVERY_MS);
    return () => clearInterval(id);
  }, [look]);

  // "up to date" answers the person, then goes away
  useEffect(() => {
    if (state.kind !== "latest" || !state.manual) return;
    const id = setTimeout(() => setState({ kind: "idle" }), 6000);
    return () => clearTimeout(id);
  }, [state]);

  const install = async () => {
    if (!update) return;
    halt(); // never restart with the radio keyed
    setLater(false);
    let total = 0, got = 0;
    setStep({ kind: "down", pct: null });
    api.logUi(`update: installing ${update.version}`);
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
      api.logUi(`update: install failed: ${e}`);
      setStep({ kind: "failed", why: String(e) });
    }
  };

  return { state, current, later, setLater, look, install, step, dismiss: () => setState({ kind: "idle" }) };
}

export type Updates = ReturnType<typeof useUpdates>;

/** The answer under the top bar: a new version to install, or the result of a check asked by hand. */
export function UpdateBar({ u, busy }: { u: Updates; busy: boolean }) {
  const { copy, note, box } = useCopyReport("update");
  const { state, step } = u;
  if (!step && !barShows(state, u.later)) return null;
  if (step?.kind === "down") return <div className="update" role="status"><span>{step.pct === null ? t("upd.downloading") : t("upd.downloadingPct", { pct: step.pct })}</span></div>;
  if (step?.kind === "install") return <div className="update" role="status"><span>{t("upd.installing")}</span></div>;
  if (state.kind === "checking") return <div className="update" role="status"><span>⏳ {t("upd.checking")}</span></div>;
  if (state.kind === "latest") return <div className="update" role="status"><span>✔ {t("upd.latest", { v: u.current })}</span></div>;
  if (state.kind === "failed") return (
    <div className="update" role="alert">
      <span>{t("upd.checkFailed", { why: state.why })}{note && <small> {note}</small>}</span>
      <button type="button" className="btn plain" onClick={copy}>{t("wz.report")}</button>
      <button type="button" className="btn plain" onClick={u.dismiss}>{t("set.close")}</button>
      <button type="button" className="btn go" onClick={() => u.look(true)}>{t("upd.retry")}</button>
      {box}
    </div>
  );
  if (state.kind !== "found") return null;
  return (
    <div className="update" role="status">
      <span>{step?.kind === "failed" ? t("upd.failed", { why: step.why }) : t("upd.ready", { v: state.version })}</span>
      {busy && <small>{t("upd.busy")}</small>}
      <button type="button" className="btn plain" onClick={() => u.setLater(true)}>{t("upd.later")}</button>
      <button type="button" className="btn go" disabled={busy} onClick={u.install}>{step?.kind === "failed" ? t("upd.retry") : t("upd.install")}</button>
    </div>
  );
}
