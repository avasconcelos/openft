import type { CqPolicy, Qso } from "./qso";
import { stepLabel } from "./qso";

const STEPS = ["CQ", "Sinal", "Confirmar", "Despedir", "73"] as const;

interface BarProps {
  qso: Qso | null;
  next: string | null;
  onAir: boolean;
  lastDone: string | null;
  warning: string | null;
  canCq: boolean;
  onCq: () => void;
  onStop: () => void;
  policy: CqPolicy;
  onPolicy: (p: CqPolicy) => void;
  wait73: boolean;
  onWait73: (v: boolean) => void;
}

/** Footer: what the station is doing, the contact steps, and Call/Stop. */
export function TxBar({ qso, next, onAir, lastDone, warning, canCq, onCq, onStop, policy, onPolicy, wait73, onWait73 }: BarProps) {
  const active = !!qso && !qso.done;
  const state = active
    ? qso.dx ? `Em contato com ${qso.dx}` : "Chamando CQ"
    : lastDone ? `Contato feito com ${lastDone}` : "Só ouvindo";
  const now = active ? STEPS.indexOf(stepLabel(qso)) : -1;
  return (
    <footer className={`txbar${onAir ? " on" : ""}`}>
      <div className="state" role="status"><span className="led" />{onAir ? `No ar · ${state}` : state}</div>
      <div className="flow">
        {active ? (
          <>
            <ol className="steps" aria-label="Etapas do contato">
              {STEPS.flatMap((step, i) => [
                ...(i > 0 ? [<li key={`a${i}`} className={`arrow${i === now + 1 ? " go" : ""}`} aria-hidden>›</li>] : []),
                <li key={step} className={`step${i < now ? " done" : i === now ? " now" : ""}`}>{step}</li>,
              ])}
            </ol>
            {qso.step === "wait73" ? (
              <div className="nextmsg"><small>Aguardando o 73 de {qso.dx}</small></div>
            ) : (
              <div className="nextmsg"><small>Próxima mensagem</small> <span className="mono">{next}</span></div>
            )}
          </>
        ) : (
          <div className="nextmsg"><small>{warning ?? "Clique duas vezes numa estação para responder"}</small></div>
        )}
      </div>
      <div className="acts">
        <label className="check">
          <input type="checkbox" checked={wait73} onChange={(e) => onWait73(e.target.checked)} /> Esperar o 73 de despedida
        </label>
        <select value={policy} onChange={(e) => onPolicy(e.target.value as CqPolicy)} aria-label="Quando responderem meu CQ" title="Quando responderem meu CQ">
          <option value="strongest">Responder o mais forte</option>
          <option value="farthest">Responder o mais distante</option>
          <option value="manual">Eu escolho</option>
        </select>
        {active || onAir ? (
          <button className="btn stop" onClick={onStop}>Parar</button>
        ) : (
          <button className="btn go" onClick={onCq} disabled={!canCq} title={canCq ? "" : warning ?? ""}>Chamar CQ</button>
        )}
      </div>
    </footer>
  );
}

interface DrawerProps {
  open: boolean;
  onToggle: () => void;
  power: number;
  onPower: (v: number) => void;
}

/** Right drawer: transmit audio level, which sets the power with VOX. */
export function OutputDrawer({ open, onToggle, power, onPower }: DrawerProps) {
  return (
    <aside className={`drawer right${open ? "" : " closed"}`}>
      <button className="ftab" onClick={onToggle} aria-expanded={open}>
        <span className="chev">{open ? "›" : "‹"}</span>
        <span className="lbl">Saída</span>
      </button>
      <div className="drawer-body">
        <div className="lv">
          <h3>Saída</h3>
          <div className="gauge">
            <input className="vert tx" type="range" min={0} max={100} value={power} onChange={(e) => onPower(Number(e.target.value))} aria-label="Nível do áudio de transmissão" />
          </div>
          <span className="val">{power}%</span>
          <span className="hint">potência: ajuste no rádio</span>
        </div>
      </div>
    </aside>
  );
}
