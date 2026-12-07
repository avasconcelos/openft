import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "flag-icons/css/flag-icons.min.css";
import "./themes.css";
import "./styles.css";
import { App } from "./App";
import * as api from "./api";
import { errorLine } from "./error-line";
import { CrashGuard } from "./Crash";

// what breaks outside a render still goes to the log, never silently away
window.addEventListener("error", (e) => api.logUi(errorLine("screen", e.error ?? e.message)));
window.addEventListener("unhandledrejection", (e) => api.logUi(errorLine("promise", e.reason)));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
  </StrictMode>,
);
