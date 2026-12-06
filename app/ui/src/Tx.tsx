import { VSlider } from "./VSlider";
import type { ReactNode } from "react";
import { t } from "./i18n";
import type { Qso } from "./qso";
import { stepLabel } from "./qso";

const STEPS = ["cq", "report", "confirm", "bye", "73"] as const;

interface BarProps {
  qso: Qso | null;
  next: string | null;
  onAir: boolean;
  lastDone: string | null;
  warning: string | null;
  canCq: boolean;
  onCq: () => void;
  onStop: () => void;
  /** Status lights (clock, audio, radio). */
  status: ReactNode;
  onTune: () => void;
  canTune: boolean;
  /** "Test without transmitting". */
  onCheck: () => void;
}

/** Footer: what the station is doing, the contact steps, and Call/Stop. */
export function TxBar({ qso, next, onAir, lastDone, warning, canCq, onCq, onStop, onTune, canTune, onCheck, status }: BarProps) {
  const active = !!qso && !qso.done;
  const state = active
    ? qso.dx ? t("qso.with", { dx: qso.dx }) : t("qso.cq")
    : lastDone ? t("qso.done", { dx: lastDone }) : t("qso.idle");
  const now = active ? STEPS.indexOf(stepLabel(qso)) : -1;
  return (
    <footer className={`txbar${onAir ? " on" : ""}`}>
      <div className="state" role="status"><span className="led" />{onAir ? t("qso.onAir", { state }) : state}</div>
      <div className="flow">
        {active ? (
          <>
            <ol className="steps" aria-label={t("qso.steps")}>
              {STEPS.flatMap((step, i) => [
                ...(i > 0 ? [<li key={`a${i}`} className={`arrow${i === now + 1 ? " go" : ""}`} aria-hidden>›</li>] : []),
                <li key={step} className={`step${i < now ? " done" : i === now ? " now" : ""}`}>{t(`step.${step}`)}</li>,
              ])}
            </ol>
            {qso.step === "wait73" ? (
              <div className="nextmsg"><small>{t("qso.wait73", { dx: qso.dx ?? "" })}</small></div>
            ) : (
              <div className="nextmsg"><small>{t("qso.next")}</small> <span className="mono">{next}</span></div>
            )}
          </>
        ) : (
          <div className="nextmsg"><small>{warning ?? t("qso.hint")}</small></div>
        )}
      </div>
      <div className="acts">
        {status}
        {active || onAir ? (
          <button className="btn stop" onClick={onStop}>{t("qso.stop")}</button>
        ) : (
          <>
            <button className="btn plain" onClick={onCheck} title={t("chk.hint")}>{t("chk.button")}</button>
            <button className="btn plain tune" onClick={onTune} disabled={!canTune} title={t("tune.hint")}>{t("tune.button")}</button>
            <button className="btn go" onClick={onCq} disabled={!canCq} title={canCq ? "" : warning ?? ""}>{t("qso.callCq")}</button>
          </>
        )}
      </div>
    </footer>
  );
}

/** Audio frequency field in a side drawer (where in the waterfall we listen or transmit). */
export function HzField({ label, value, onChange }: { label: string; value: number; onChange: (hz: number) => void }) {
  return (
    <label className="hz">
      <span>{label}</span>
      <input className="mono" type="number" min={200} max={3000} step={10} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span>Hz</span>
    </label>
  );
}

interface DrawerProps {
  open: boolean;
  onToggle: () => void;
  power: number;
  onPower: (v: number) => void;
  txHz: number;
  onTxHz: (hz: number) => void;
}

/** Right drawer: transmit audio level, which sets the power with VOX. */
export function OutputDrawer({ open, onToggle, power, onPower, txHz, onTxHz }: DrawerProps) {
  return (
    <aside className={`drawer right${open ? "" : " closed"}`}>
      <button className="ftab" onClick={onToggle} aria-expanded={open}>
        <span className="chev">{open ? "›" : "‹"}</span>
        <span className="lbl">{t("tx.title")}</span>
        {!open && <span className="lbl tabhz mono">{txHz} Hz</span>}
      </button>
      <div className="drawer-body">
        <div className="lv">
          <h3>{t("tx.title")}</h3>
          <div className="gauge">
            <VSlider className="tx" value={power} onChange={onPower} label={t("tx.level")} />
          </div>
          <span className="val">{power}%</span>
          <span className="hint">{t("tx.powerHint")}</span>
          <HzField label={t("tune.tx")} value={txHz} onChange={onTxHz} />
        </div>
      </div>
    </aside>
  );
}
