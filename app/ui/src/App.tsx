import { countryName } from "./country";
import { LogView } from "./LogView";
import { Menu } from "./Menu";
import { BANDS, bandOf, dialOf, formatHz, isToday } from "./bands";
import { NO_RIG, RigFields } from "./Rig";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import type { Info } from "./message";
import { addSlot, visible, withoutOwnTx, withSent, type Filter, type Row, type Slot } from "./history";
import { Waterfall } from "./Waterfall";
import { advance, callCq, isEvenSlot, message, pickAnswer, replyTo, sent, type CqPolicy, type Qso } from "./qso";
import { OutputDrawer, TxBar } from "./Tx";
import { PALETTES } from "./waterfall-math";

const THEMES: [string, string][] = [
  ["darcula", "Darcula"], ["onedark", "One Dark (Atom)"], ["dracula", "Dracula"], ["monokai", "Monokai"],
  ["nord", "Nord"], ["gruvbox", "Gruvbox"], ["tokyonight", "Tokyo Night"], ["catppuccin", "Catppuccin Mocha"],
  ["solarized", "Solarized Dark"], ["solarlight", "Solarized Light"], ["github", "GitHub Light"],
];
const FILTERS: [Filter, string][] = [["all", "Todas"], ["cq", "Chamando CQ"], ["me", "Chamaram você"]];
/** Good input level range, WSJT-X scale (dB). */
const LEVEL_LOW = 30, LEVEL_HIGH = 60, LEVEL_MAX = 90;

const stored = (key: string, fallback: string) => localStorage.getItem(`openft-${key}`) ?? fallback;

export function App() {
  const [settings, setSettings] = useState<api.Settings | null>(null);
  const [theme, setTheme] = useState(() => stored("theme", "darcula"));
  const [colors, setColors] = useState(() => stored("wf-colors", "classic"));
  const [advanced, setAdvanced] = useState(() => stored("advanced", "0") === "1");
  const [drawer, setDrawer] = useState(() => stored("drawer-in", "1") === "1");
  const [level, setLevel] = useState<number | null>(null);
  const [clock, setClock] = useState<api.Clock | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const [history, setHistory] = useState<Slot[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [rxHz, setRxHz] = useState(() => Number(stored("rx", "1500")));
  const [txHz, setTxHz] = useState(() => Number(stored("tx", "1500")));
  const [holdTx, setHoldTx] = useState(() => stored("hold-tx", "0") === "1");
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [qso, setQso] = useState<Qso | null>(null);
  const [onAir, setOnAir] = useState<string | null>(null);
  const [txLog, setTxLog] = useState<{ slotMs: number; message: string; freq: number }[]>([]);
  const [lastDone, setLastDone] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);
  const [outOpen, setOutOpen] = useState(() => stored("drawer-out", "1") === "1");
  const [power, setPower] = useState(() => Number(stored("power", "100")));
  // "Your frequency" shows only what came after its last Clear
  const [mineSince, setMineSince] = useState(0);
  const [policy, setPolicy] = useState(() => stored("cq-policy", "strongest") as CqPolicy);
  const [wait73, setWait73] = useState(() => stored("wait-73", "1") === "1");
  const [radioBand, setRadioBand] = useState(() => stored("band", "40m"));
  const [contacts, setContacts] = useState<api.Contact[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  /** What the radio is tuned to (CAT); null without CAT. */
  const [radio, setRadio] = useState<api.RigEvent | null>(null);
  const [contactsOpen, setContactsOpen] = useState(() => stored("contacts", "1") === "1");
  const wait73Ref = useRef(wait73);
  wait73Ref.current = wait73;
  const qsoRef = useRef<Qso | null>(null);
  qsoRef.current = qso;
  const txSlots = useRef<number[]>([]);
  const onAirRef = useRef<string | null>(null);
  onAirRef.current = onAir;
  const tuned = radio?.kind === "state" ? radio : null;
  const onBand = tuned ? bandOf(tuned.freqHz) ?? "" : radioBand;
  const dialHz = tuned ? tuned.freqHz : dialOf(radioBand);
  const chooseBand = (b: string) => {
    if (!settings?.rig?.model) return setRadioBand(b);
    api.rigSetFreq(dialOf(b)).catch((err) => setTxError(`O rádio não mudou de banda: ${err}`));
  };
  // a contact ended: stop, and log it when reports went both ways
  const finish = (q: Qso) => {
    api.txHalt();
    setLastDone(q.dx);
    setQso(null);
    if (!q.dx || !q.rcvd || !settings) return;
    const now = Date.now();
    api.logContact({
      call: q.dx, grid: q.grid ?? null, band: onBand, freqHz: dialHz + q.freq, mode: "FT8",
      rstSent: q.report, rstRcvd: q.rcvd, startMs: q.startMs ?? now, endMs: now,
      myCall: settings.callsign, myGrid: settings.grid,
    }).then((c) => setContacts((l) => [...l, c])).catch((err) => setTxError(`Não consegui salvar o contato no log: ${err}`));
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  const drawLine = useRef<((binHz: number, bins: number[]) => void) | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("openft-theme", theme);
  }, [theme]);
  useEffect(() => {
    for (const [k, v] of [["advanced", advanced], ["drawer-in", drawer], ["drawer-out", outOpen], ["hold-tx", holdTx], ["wait-73", wait73], ["contacts", contactsOpen]] as const) localStorage.setItem(`openft-${k}`, v ? "1" : "0");
    localStorage.setItem("openft-wf-colors", colors);
    localStorage.setItem("openft-power", String(power));
    localStorage.setItem("openft-cq-policy", policy);
    localStorage.setItem("openft-rx", String(rxHz));
    localStorage.setItem("openft-tx", String(txHz));
    localStorage.setItem("openft-band", radioBand);
  }, [advanced, drawer, outOpen, holdTx, rxHz, txHz, colors, power, policy, wait73, radioBand, contactsOpen]);

  useEffect(() => {
    const unlisten = [
      api.onRx((e) => {
        // the waterfall pauses while we transmit: the receiver only hears us then
        if (e.kind === "spectrum") { if (!onAirRef.current) drawLine.current?.(e.binHz, e.bins); }
        else if (e.kind === "level") setLevel(e.db);
        else if (e.kind === "audio") setLost(e.lost);
        else setHistory((h) => addSlot(h, withoutOwnTx(e, txSlots.current)));
      }),
      api.onClock(setClock),
      api.onRig(setRadio),
      api.onTx((e) => {
        if (e.kind === "onAir") {
          setOnAir(e.message);
          txSlots.current = [...txSlots.current, e.slotMs].slice(-20);
          setTxLog((l) => [...l, { slotMs: e.slotMs, message: e.message, freq: qsoRef.current?.freq ?? 0 }].slice(-50));
        } else if (e.kind === "off") {
          const q = qsoRef.current;
          const after = q && onAirRef.current ? sent(q, onAirRef.current, wait73Ref.current) : null;
          if (after?.done) finishRef.current(after);
          else if (after?.step === "wait73") {
            api.txHalt(); // RR73 went out: listen for their 73
            setQso(after);
          }
          setOnAir(null);
        } else if (e.kind === "halted") {
          setTxError(e.reason);
          setQso(null);
          setOnAir(null);
        }
      }),
    ];
    api.getLog().then(setContacts).catch(() => {});
    api.getSettings().then(async (s) => {
      setSettings(s);
      if (s.callsign && s.input) await api.startListening(s.input).catch((err) => setLost(String(err)));
      if (s.output) await api.openOutput(s.output, Number(stored("power", "100")) / 100).catch((err) => setTxError(String(err)));
      if (s.rig?.model) api.rigConnect(s.rig).then(setRadio).catch((err) => setRadio({ kind: "lost", reason: String(err) }));
    });
    return () => unlisten.forEach((p) => p.then((f) => f()));
  }, []);

  const subscribe = useCallback((draw: (binHz: number, bins: number[]) => void) => {
    drawLine.current = draw;
    return () => void (drawLine.current = null);
  }, []);

  const myCall = settings?.callsign ?? "";
  const band = useMemo(() => visible(history, filter, myCall), [history, filter, myCall]);
  const mine = useMemo(() => withSent(visible(history, "rx", myCall, rxHz), txLog, myCall).filter((s) => s.startMs >= mineSince).slice(-16), [history, myCall, rxHz, txLog, mineSince]);
  const markers = useMemo(() => (history.length ? visible(history.slice(-1), "all", myCall)[0]?.rows.filter((r) => r.info.call) ?? [] : []), [history, myCall]);

  const me = useMemo(() => ({ call: myCall, grid: settings?.grid ?? "" }), [myCall, settings?.grid]);

  // auto-sequence: each new slot may move the contact on (never starts a transmission)
  useEffect(() => {
    const q = qsoRef.current;
    const last = history.at(-1);
    if (!q || q.done || !last) return;
    const heard = last.decodes.map((d) => ({ ...d, slotMs: last.startMs }));
    // someone answered our CQ: take them up if the policy says so (same frequency and period)
    const picked = pickAnswer(q, heard, me, policy);
    const answered = picked ? replyTo(picked, me) : null;
    const next = answered && !answered.done ? { ...answered, freq: q.freq, even: q.even, startMs: Date.now() } : advance(q, heard, me);
    if (next === q) return;
    setQso(next);
    if (next.done) finishRef.current(next);
    else if (next.step !== "wait73") api.txUpdate(message(next, me));
  }, [history, me, policy]);

  const txBlocked =
    !settings?.output ? "Escolha a saída de áudio do rádio nas configurações" :
    !me.grid ? "Coloque seu grid nas configurações" :
    clock?.ok === false ? "Acerte o relógio do computador antes de transmitir" : null;

  const startTx = (q: Qso) => {
    if (txBlocked) return setTxError(txBlocked);
    setTxError(null);
    setLastDone(null);
    setQso({ ...q, startMs: q.startMs ?? Date.now() });
    api.txStart(message(q, me), q.freq, q.even).catch((err) => {
      setTxError(String(err));
      setQso(null);
    });
  };
  const callCqNow = () => {
    const nextSlot = (Math.floor(Date.now() / 15_000) + 1) * 15_000;
    startTx(callCq(txHz, isEvenSlot(nextSlot)));
  };
  const reply = (r: Row) => {
    const q = replyTo(r, me);
    if (!q || q.done) return;
    const freq = holdTx ? txHz : Math.round(r.freq);
    if (!holdTx) setTxHz(freq);
    startTx({ ...q, freq });
  };
  const stopTx = () => {
    api.txHalt();
    setQso(null);
  };

  const pick = (freq: number, shift: boolean) => {
    if (shift) return setTxHz(freq);
    setRxHz(freq);
    if (!holdTx) setTxHz(freq);
  };
  const choose = (r: Row) => {
    setSelected(r.info.call);
    pick(Math.round(r.freq), false);
  };

  return (
    <>
      <header className="bar">
        <div className="brand">open<span>ft</span></div>
        <div className="status">
          <span className={clock?.ok === false ? "bad" : clock?.ok === null ? "warn" : ""}>{clock ? clock.text : "Conferindo relógio…"}</span>
          <span className={lost ? "bad" : ""}>{lost ? "Sem áudio do rádio" : level === null ? "Aguardando áudio…" : "Recebendo"}</span>
        </div>
        <div className="spacer" />
        <div className="tune">
          <label>Rx <input type="number" min={200} max={3000} value={rxHz} onChange={(e) => pick(Number(e.target.value), false)} /> Hz</label>
          <label>Tx <input type="number" min={200} max={3000} value={txHz} onChange={(e) => setTxHz(Number(e.target.value))} /> Hz</label>
          <label><input type="checkbox" checked={holdTx} onChange={(e) => setHoldTx(e.target.checked)} /> Manter Tx</label>
        </div>
        <div className={`radio${radio?.kind === "lost" ? " bad" : ""}`} title={radio?.kind === "lost" ? `Rádio sem resposta: ${radio.reason}` : tuned ? `Rádio em ${tuned.mode}` : "Sem CAT: escolha a banda em que o rádio está"}>
          {tuned && <span className="mono freq">{formatHz(tuned.freqHz)}</span>}
          {radio?.kind === "lost" && <span className="freq">Rádio sem resposta</span>}
          <select value={onBand} onChange={(e) => chooseBand(e.target.value)} aria-label="Banda do rádio">
            {!onBand && <option value="">fora da banda</option>}
            {BANDS.map(([b]) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div className="seg" role="group" aria-label="Modo da interface">
          <button aria-pressed={!advanced} onClick={() => setAdvanced(false)}>Simples</button>
          <button aria-pressed={advanced} onClick={() => setAdvanced(true)}>Avançado</button>
        </div>
        <select value={colors} onChange={(e) => setColors(e.target.value)} aria-label="Cores do waterfall" title="Cores do waterfall">
          {PALETTES.map((p) => <option key={p.id} value={p.id}>Waterfall: {p.name}</option>)}
        </select>
        <select value={theme} onChange={(e) => setTheme(e.target.value)} aria-label="Tema">
          {THEMES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <Menu label={myCall || "Menu"} items={[["Log de contatos", () => setLogOpen(true)], ["Configurações", () => setEditing(true)]]} />
      </header>

      <Waterfall subscribe={subscribe} theme={theme} colors={colors} rxHz={rxHz} txHz={txHz} markers={markers} onPick={pick} onMarker={setSelected} />

      <main className={advanced ? "advanced" : ""}>
        <InputDrawer open={drawer} onToggle={() => setDrawer(!drawer)} level={lost ? null : level} />
        <section className="pane">
          <header>
            <h2>Banda inteira</h2>
            <div className="chips">
              {FILTERS.map(([f, name]) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{name}</button>)}
            </div>
            <button className="ghost" onClick={() => setHistory([])}>Limpar</button>
          </header>
          <DecodeList slots={band} selected={selected} onPick={choose} onReply={reply} empty={history.length ? "Nada com esse filtro ainda." : "Os contatos aparecem aqui a cada 15 segundos."} />
        </section>
        <section className="pane">
          <header>
            <h2>Sua frequência</h2><span className="raw mono">{rxHz} Hz</span>
            <button className="ghost" onClick={() => setMineSince(Date.now())}>Limpar</button>
          </header>
          <DecodeList slots={mine} selected={selected} onPick={choose} onReply={reply} empty="Clique no waterfall ou numa estação para escolher onde escutar." />
          <Contacts list={contacts.filter((c) => isToday(c.startMs))} open={contactsOpen} onToggle={() => setContactsOpen(!contactsOpen)} onLog={() => setLogOpen(true)} />
        </section>
        <OutputDrawer open={outOpen} onToggle={() => setOutOpen(!outOpen)} power={power} onPower={(v) => {
          setPower(v);
          api.txGain(v / 100).catch(() => {});
        }} />
      </main>

      <TxBar qso={qso} next={qso ? message(qso, me) : null} onAir={!!onAir} lastDone={lastDone}
        warning={txError ?? txBlocked} canCq={!txBlocked && !!settings?.callsign} onCq={callCqNow} onStop={stopTx}
        policy={policy} onPolicy={setPolicy} wait73={wait73} onWait73={setWait73} />

      <TipLayer />
      {logOpen && <LogView contacts={contacts} onChange={setContacts} onClose={() => setLogOpen(false)} />}
      {settings && (editing || !settings.callsign || !settings.input) && (
        <Setup initial={settings} onCancel={settings.callsign && settings.input ? () => {
          setEditing(false);
          // "Testar" may have connected with other values: go back to the saved ones
          api.rigConnect(settings.rig ?? NO_RIG).then(setRadio).catch((err) => setRadio({ kind: "lost", reason: String(err) }));
        } : undefined} onDone={async (s) => {
          setEditing(false);
          await api.saveSettings(s);
          setSettings(s);
          setLost(null);
          await api.startListening(s.input).catch((err) => setLost(String(err)));
          if (s.output) await api.openOutput(s.output, power / 100).catch((err) => setTxError(String(err)));
          api.rigConnect(s.rig).then(setRadio).catch((err) => setRadio({ kind: "lost", reason: String(err) }));
        }} />
      )}
    </>
  );
}

function DecodeList({ slots, selected, onPick, onReply, empty }: { slots: ReturnType<typeof visible>; selected: string | null; onPick: (r: Row) => void; onReply: (r: Row) => void; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [slots]);
  const onScroll = () => {
    const b = box.current!;
    atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
  };
  return (
    <div className="scroll" ref={box} onScroll={onScroll}>
      {slots.length === 0 && <div className="empty">{empty}</div>}
      {slots.map((s) => (
        <div key={s.startMs + s.label}>
          <div className="slot-sep mono">{s.label.replace(/(\d\d)(\d\d)(\d\d)/, "$1:$2:$3")}</div>
          {s.rows.map((r, i) => (
            <div key={i} className={`row${r.tx ? " sent" : ""}`} aria-selected={!r.tx && !!r.info.call && r.info.call === selected} onClick={() => !r.tx && onPick(r)} onDoubleClick={() => !r.tx && onReply(r)}>
              {r.flag ? <span className={`flag fi fi-${r.flag}`} title={r.country ?? ""} /> : <span />}
              <span className="call">{r.info.call ?? "—"}<span className="where">{[r.country && countryName(r.country, r.flag), r.info.grid].filter(Boolean).join(" · ")}</span></span>
              <span className={`text mono k-${r.info.kind}`} onMouseEnter={(e) => showTip(e, r.info)} onMouseLeave={hideTip}>{r.message}</span>
              {r.tx ? <span className="txmark mono">TX</span> : <Bars snr={r.snr} />}
              {r.tx ? <span className="adv" /> : <span className="adv mono">{r.snr > 0 ? "+" : ""}{r.snr} dB · {r.dt.toFixed(1)} s · {Math.round(r.freq)} Hz</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Today's last contacts, under "Your frequency". */
function Contacts({ list, open, onToggle, onLog }: { list: api.Contact[]; open: boolean; onToggle: () => void; onLog: () => void }) {
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  return (
    <div className="contacts">
      <header>
        <button className="fold" aria-expanded={open} onClick={onToggle}>Contatos de hoje <span className="count">{list.length}</span></button>
        <button className="ghost" onClick={onLog}>Ver log</button>
      </header>
      {open && (
        <div className="list">
          {list.length === 0 && <div className="none">Os contatos feitos aparecem aqui.</div>}
          {list.slice(-5).reverse().map((c) => (
            <div key={c.startMs + c.call} className="contact">
              <span className="mono time">{hhmm(c.endMs)}</span>
              {c.flag ? <span className={`flag fi fi-${c.flag}`} title={c.country ?? ""} /> : <span />}
              <span className="call">{c.call}<span className="where">{[c.country && countryName(c.country, c.flag), c.grid].filter(Boolean).join(" · ")}</span></span>
              <span className="mono rst" title="Sinal enviado / recebido">{c.rstSent} / {c.rstRcvd}</span>
              <span className="mono band">{c.band}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Signal strength as 4 bars. */
function Bars({ snr }: { snr: number }) {
  const on = [-15, -5, 5, 15].filter((t) => snr >= t).length;
  return (
    <span className="sig" title={`${snr} dB`}>
      {[5, 8, 11, 14].map((h, i) => <i key={h} className={i < on ? "on" : ""} style={{ height: h }} />)}
    </span>
  );
}

function InputDrawer({ open, onToggle, level }: { open: boolean; onToggle: () => void; level: number | null }) {
  const pct = (db: number) => `${(Math.min(db, LEVEL_MAX) / LEVEL_MAX) * 100}%`;
  const hint = level === null ? "sem sinal" : level < LEVEL_LOW ? "baixo" : level > LEVEL_HIGH ? "alto demais" : "bom";
  return (
    <aside className={`drawer left${open ? "" : " closed"}`}>
      <div className="drawer-body">
        <div className="lv">
          <h3>Entrada</h3>
          <div className="gauge">
            <div className="meterv">
              <div className="zone" style={{ bottom: pct(LEVEL_LOW), height: `calc(${pct(LEVEL_HIGH)} - ${pct(LEVEL_LOW)})` }} />
              <div className={`fill${level !== null && level > LEVEL_HIGH ? " hot" : level !== null && level < LEVEL_LOW ? " low" : ""}`} style={{ height: pct(level ?? 0) }} />
            </div>
          </div>
          <span className="val">{level === null ? "--" : Math.round(level)} dB</span>
          <span className={`hint ${hint === "bom" ? "ok" : "bad"}`}>{hint}</span>
        </div>
      </div>
      <button className="ftab" onClick={onToggle} aria-expanded={open}>
        <span className="chev">{open ? "‹" : "›"}</span>
        <span className="lbl">Entrada</span>
      </button>
    </aside>
  );
}

function Setup({ initial, onDone, onCancel }: { initial: api.Settings; onDone: (s: api.Settings) => Promise<void>; onCancel?: () => void }) {
  const [callsign, setCallsign] = useState(initial.callsign);
  const [input, setInput] = useState(initial.input);
  const [grid, setGrid] = useState(initial.grid);
  const [output, setOutput] = useState(initial.output);
  const [rig, setRig] = useState(initial.rig ?? NO_RIG);
  const [outputs, setOutputs] = useState<api.Input[] | null>(null);
  const [inputs, setInputs] = useState<api.Input[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listInputs().then((l) => {
      setInputs(l);
      if (!l.some((i) => i.id === input)) setInput(l[0]?.id ?? "");
    }).catch((e) => setError(String(e)));
    api.listOutputs().then((l) => {
      setOutputs(l);
      // same sound card as the input is the usual cable to the radio
      if (!l.some((o) => o.id === output)) setOutput((l.find((o) => o.id === input.replace("alsa_input", "alsa_output")) ?? l[0])?.id ?? "");
    }).catch((e) => setError(String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await onDone({ callsign: callsign.trim().toUpperCase(), grid: grid.trim().toUpperCase(), input, output, rig });
    } catch (err) {
      setError(String(err));
    }
  };
  return (
    <div className="setup" onKeyDown={(e) => e.key === "Escape" && onCancel?.()}>
      <form onSubmit={submit}>
        <h2>{onCancel ? "Configurações" : "Vamos começar"}</h2>
        <p>Seu indicativo serve para destacar quem chamou você.</p>
        <label>Seu indicativo<input className="mono" value={callsign} onChange={(e) => setCallsign(e.target.value)} placeholder="PY2ABC" required autoFocus /></label>
        <label>Seu grid (localizador)<input className="mono" value={grid} onChange={(e) => setGrid(e.target.value)} placeholder="GG66" pattern="[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2})?" title="4 ou 6 caracteres, ex.: GG66 ou GG66AB" /></label>
        <label>De onde vem o áudio do rádio
          <select value={input} onChange={(e) => setInput(e.target.value)} required>
            {inputs === null && <option>Procurando…</option>}
            {inputs?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <label>Para onde vai o áudio que o rádio transmite
          <select value={output} onChange={(e) => setOutput(e.target.value)}>
            {outputs === null && <option>Procurando…</option>}
            {outputs?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <RigFields value={rig} onChange={setRig} />
        {error && <span className="err">{error}</span>}
        <div className="acts">
          {onCancel && <button type="button" className="btn plain" onClick={onCancel}>Cancelar</button>}
          <button className="btn go" disabled={!callsign.trim() || !input}>{onCancel ? "Salvar" : "Começar a ouvir"}</button>
        </div>
      </form>
    </div>
  );
}

type Tip = { info: Info; x: number; y: number } | null;
let setTipGlobal: (t: Tip) => void = () => {};

function showTip(e: React.MouseEvent, info: Info) {
  const r = e.currentTarget.getBoundingClientRect();
  setTipGlobal({ info, x: r.left, y: r.bottom + 6 });
}
function hideTip() {
  setTipGlobal(null);
}

/** One tooltip for the whole window, in the theme's colours. */
export function TipLayer() {
  const [tip, setTip] = useState<Tip>(null);
  setTipGlobal = setTip;
  if (!tip) return null;
  const x = Math.min(tip.x, window.innerWidth - 340);
  const below = tip.y + 80 < window.innerHeight;
  return (
    <span className={`tip tag k-${tip.info.kind}`} role="tooltip" style={below ? { left: x, top: tip.y } : { left: x, bottom: window.innerHeight - tip.y + 30 }}>
      {tip.info.text}
    </span>
  );
}
