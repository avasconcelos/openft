import { useEffect, useState } from "react";
import type { Waiting } from "./answer-queue";
import { t } from "./i18n";
import { distanceKm } from "./qso";
import { countryName } from "./country";

/** Who is waiting for us, in arrival order, just above the TX bar. */
export function QueueList({ queue, myGrid, onRemove }: { queue: Waiting[]; myGrid: string; onRemove: (call: string) => void }) {
  // "called N s ago" moves on by itself; every 5 s is enough and costs nothing while the queue is empty (not shown)
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  return (
    <section className="queue" aria-label={t("queue.title", { n: queue.length })}>
      <div className="box">
      <header><h3>{t("queue.name")}</h3><span className="count">{queue.length}</span></header>
      <ol>
        {queue.map((w) => {
          const third = w.heard.message.trim().split(/\s+/)[2] ?? "";
          const grid = /^[A-R]{2}\d{2}$/.test(third) ? third : "";
          const km = distanceKm(myGrid, grid);
          const ago = Math.max(0, Math.round((now - w.heard.slotMs) / 1000));
          return (
            <li key={w.call}>
              {w.heard.flag ? <span className={`flag fi fi-${w.heard.flag}`} title={w.heard.country ?? ""} /> : <span />}
              <span className="call"><span className="c">{w.call}</span><span className="where">{[w.heard.country && countryName(w.heard.country, w.heard.flag), grid].filter(Boolean).join(" · ")}</span></span>
              <span className="db mono">{w.heard.snr > 0 ? "+" : ""}{w.heard.snr} dB</span>
              <span className="km mono">{km !== null ? `${km.toLocaleString()} km` : ""}</span>
              <span className="ago">{t("queue.ago", { s: ago })}</span>
              <button type="button" className="x" aria-label={t("queue.remove")} title={t("queue.remove")} onClick={() => onRemove(w.call)}>×</button>
            </li>
          );
        })}
      </ol>
      </div>
    </section>
  );
}
