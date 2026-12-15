import type { Meters } from "./api";
import { t } from "./i18n";

/** What can be told from the radio's own meters while on the air; i18n keys. */
type Warning = "txp.noPtt" | "txp.noPower" | "txp.swr" | "txp.alc";

export function txWarnings(m: Meters | null, onAirMs: number, catPtt: boolean): Warning[] {
  if (!m || onAirMs < 1500) return []; // give the radio a moment
  const out: Warning[] = [];
  if (catPtt && m.ptt === false) out.push("txp.noPtt");
  if (m.ptt !== false && m.powerW !== null && m.powerW < 0.5) out.push("txp.noPower");
  if (m.swr !== null && m.swr >= 2.5) out.push("txp.swr");
  if (m.alc !== null && m.alc >= 0.9) out.push("txp.alc");
  return out;
}

function Bar({ value, max, bad }: { value: number; max: number; bad?: boolean }) {
  return <span className={`txbarm${bad ? " bad" : ""}`}><i style={{ width: `${Math.min(100, (value / max) * 100)}%` }} /></span>;
}

/** On the air: what the radio itself says, so a problem shows at once. */
export function TxPanel({ meters, onAirMs, catPtt, output, power, tuneLeft }: {
  meters: Meters | null; onAirMs: number; catPtt: boolean; output: string; power: number; tuneLeft: number | null;
}) {
  const warn = txWarnings(meters, onAirMs, catPtt);
  const unknown = t("txp.unknown");
  return (
    <div className="txpanel" role="status">
      <b>{tuneLeft !== null ? t("txp.tuning", { s: tuneLeft }) : t("txp.title")}</b>
      <dl>
        <dt>PTT</dt>
        <dd>{!catPtt ? t("txp.vox") : meters?.ptt === true ? t("txp.pttOn") : meters?.ptt === false ? t("txp.pttOff") : unknown}</dd>
        <dt>{t("txp.audio")}</dt>
        <dd>{output} · {power}%</dd>
        <dt>{t("txp.power")}</dt>
        <dd>{meters?.powerW != null ? <><Bar value={meters.powerW} max={100} /> {meters.powerW.toFixed(0)} W</> : unknown}</dd>
        <dt>ALC</dt>
        <dd>{meters?.metersOnRadio ? t("txp.onRadio") : meters?.alc != null ? <><Bar value={meters.alc} max={1} bad={meters.alc >= 0.9} /> {Math.round(meters.alc * 100)}%</> : unknown}</dd>
        <dt>SWR</dt>
        <dd>{meters?.metersOnRadio ? t("txp.onRadio") : meters?.swr != null ? <span className={meters.swr >= 2.5 ? "bad" : ""}>{meters.swr.toFixed(1)}</span> : unknown}</dd>
      </dl>
      {warn.map((k) => <p key={k} className="bad">{t(k)}</p>)}
    </div>
  );
}
