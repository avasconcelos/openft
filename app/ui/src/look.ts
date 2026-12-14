import { getCurrentWebview } from "@tauri-apps/api/webview";

export function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme;
}

/** The whole window scales, so nothing gets out of line. */
export function applyTextSize(percent: number) {
  try {
    getCurrentWebview().setZoom(percent / 100).catch(() => {});
  } catch {
    // outside the app (a plain browser) there is no webview to zoom
  }
}

/** The whole row carries the log's mark (new country…), not only the stripe beside it. */
export function applyWholeRow(on: boolean) {
  document.documentElement.toggleAttribute("data-whole-row", on);
}
