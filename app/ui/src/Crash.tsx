import { Component, type ErrorInfo, type ReactNode } from "react";
import * as api from "./api";
import { errorLine } from "./error-line";
import { t } from "./i18n";
import { useCopyReport } from "./Report";

function Crashed() {
  const { copy, note, box } = useCopyReport("after a screen error");
  return (
    <div className="loading" role="alert">
      <div className="brand">open<span>ft</span></div>
      <div className="problem">
        <p>{t("crash.title")}</p>
        <p className="muted">{t("crash.text")}</p>
        <div className="acts">
          <button type="button" className="btn plain" onClick={copy}>{t("wz.report")}</button>
          <button type="button" className="btn go" onClick={() => window.location.reload()}>{t("crash.reload")}</button>
        </div>
        {note && <small className="muted">{note}</small>}
      </div>
      {box}
    </div>
  );
}

/**
 * When a part of the screen breaks, the person gets a way out instead of a
 * blank window: reload or copy the report. A transmission is stopped first.
 */
export class CrashGuard extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    api.txHalt().catch(() => {}); // stop wins, even with the screen broken
    const where = info.componentStack?.trim().split("\n")[0]?.trim();
    api.logUi(`${errorLine("screen", error)}${where ? ` in ${where}` : ""}`);
  }

  render() {
    return this.state.crashed ? <Crashed /> : this.props.children;
  }
}
