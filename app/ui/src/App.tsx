import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { addSlot, visible, type Filter, type Row, type Slot } from "./history";
import { Waterfall } from "./Waterfall";
import { PALETTES } from "./waterfall";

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
  const drawLine = useRef<((binHz: number, bins: number[]) => void) | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("openft-theme", theme);
  }, [theme]);
  useEffect(() => {
    for (const [k, v] of [["advanced", advanced], ["drawer-in", drawer], ["hold-tx", holdTx]] as const) localStorage.setItem(`openft-${k}`, v ? "1" : "0");
    localStorage.setItem("openft-wf-colors", colors);
    localStorage.setItem("openft-rx", String(rxHz));
    localStorage.setItem("openft-tx", String(txHz));
  }, [advanced, drawer, holdTx, rxHz, txHz, colors]);

  useEffect(() => {
    const unlisten = [
      api.onRx((e) => {
        if (e.kind === "spectrum") drawLine.current?.(e.binHz, e.bins);
        else if (e.kind === "level") setLevel(e.db);
        else if (e.kind === "audio") setLost(e.lost);
        else setHistory((h) => addSlot(h, e));
      }),
      api.onClock(setClock),
    ];
    api.getSettings().then(async (s) => {
      setSettings(s);
      if (s.callsign && s.input) await api.startListening(s.input).catch((err) => setLost(String(err)));
    });
    return () => unlisten.forEach((p) => p.then((f) => f()));
  }, []);

  const subscribe = useCallback((draw: (binHz: number, bins: number[]) => void) => {
    drawLine.current = draw;
    return () => void (drawLine.current = null);
  }, []);

  const myCall = settings?.callsign ?? "";
  const band = useMemo(() => visible(history, filter, myCall), [history, filter, myCall]);
  const mine = useMemo(() => visible(history, "rx", myCall, rxHz).slice(-12), [history, myCall, rxHz]);
  const markers = useMemo(() => (history.length ? visible(history.slice(-1), "all", myCall)[0]?.rows.filter((r) => r.info.call) ?? [] : []), [history, myCall]);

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
        <button className="ghost" onClick={() => setEditing(true)}>{myCall || "Configurar"}</button>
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
          <DecodeList slots={band} selected={selected} onPick={choose} empty={history.length ? "Nada com esse filtro ainda." : "Os contatos aparecem aqui a cada 15 segundos."} />
        </section>
        <section className="pane">
          <header><h2>Sua frequência</h2><span className="raw mono">{rxHz} Hz</span></header>
          <DecodeList slots={mine} selected={selected} onPick={choose} empty="Clique no waterfall ou numa estação para escolher onde escutar." />
        </section>
        <div />
      </main>

      <footer className="txbar">
        <div className="state"><span className="led" />Só ouvindo</div>
        <div className="flow"><div className="nextmsg"><small>Transmitir chega na próxima versão</small></div></div>
        <div className="acts">
          <button className="btn go" disabled title="Ainda não transmite">Chamar CQ</button>
        </div>
      </footer>

      {settings && (editing || !settings.callsign || !settings.input) && (
        <Setup initial={settings} onCancel={settings.callsign && settings.input ? () => setEditing(false) : undefined} onDone={async (s) => {
          setEditing(false);
          await api.saveSettings(s);
          setSettings(s);
          setLost(null);
          await api.startListening(s.input).catch((err) => setLost(String(err)));
        }} />
      )}
    </>
  );
}

function DecodeList({ slots, selected, onPick, empty }: { slots: ReturnType<typeof visible>; selected: string | null; onPick: (r: Row) => void; empty: string }) {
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
            <div key={i} className="row" aria-selected={!!r.info.call && r.info.call === selected} onClick={() => onPick(r)}>
              <span />
              <span className="call">{r.info.call ?? "—"}<span className="where">{r.info.grid ?? ""}</span></span>
              <span><span className={`tag k-${r.info.kind === "other" ? "qso" : r.info.kind}`}>{r.info.text}</span><span className="raw mono">{r.message}</span></span>
              <Bars snr={r.snr} />
              <span className="adv mono">{r.snr > 0 ? "+" : ""}{r.snr} dB · {r.dt.toFixed(1)} s · {Math.round(r.freq)} Hz</span>
            </div>
          ))}
        </div>
      ))}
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
  const [inputs, setInputs] = useState<api.Input[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listInputs().then((l) => {
      setInputs(l);
      if (!l.some((i) => i.id === input)) setInput(l[0]?.id ?? "");
    }).catch((e) => setError(String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await onDone({ callsign: callsign.trim().toUpperCase(), input });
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
        <label>De onde vem o áudio do rádio
          <select value={input} onChange={(e) => setInput(e.target.value)} required>
            {inputs === null && <option>Procurando…</option>}
            {inputs?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        {error && <span className="err">{error}</span>}
        <div className="acts">
          {onCancel && <button type="button" className="btn plain" onClick={onCancel}>Cancelar</button>}
          <button className="btn go" disabled={!callsign.trim() || !input}>{onCancel ? "Salvar" : "Começar a ouvir"}</button>
        </div>
      </form>
    </div>
  );
}
