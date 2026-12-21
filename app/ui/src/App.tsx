import { TxPanel } from "./TxPanel";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { signalHz } from "./waterfall-math";
import { bandOf, bandsFor, dialOf, formatHz, isToday, slotMsOf, type FtMode } from "./bands";
import { countryName } from "./country";
import { parse } from "./message";
import { addSlot, atRx, LIST_MAX, sentAtRx, visible, whereFrom, withoutOwnTx, withSent, type Filter, type Row, type Slot } from "./history";
import { ConfirmQso } from "./ConfirmQso";
import { locale, setLang, systemLang, t, type Key, type Lang } from "./i18n";
import { LogView } from "./LogView";
import { Health } from "./Health";
import { clockOffset, type Status } from "./health-state";
import { Menu, type Item } from "./Menu";
import { advance, callCq, isEvenSlot, locks, message, pickAnswer, pills, replyTo, sent, type CqPolicy, type Qso } from "./qso";
import { NO_RIG } from "./Rig";
import { UpdateBar, useUpdates } from "./Update";
import { startBlink } from "./blink";
import { menuItem } from "./update-state";
import { radioName, SettingsScreen, usable, type Prefs, type Tab, pskText, pskValue, omlogText, NO_OMLOG } from "./Settings";
import { HzField, OutputDrawer, TxBar } from "./Tx";
import { QueueList } from "./QueueList";
import { updateQueue, withoutCall, type QueueMode, type Waiting } from "./answer-queue";
import { demoQueue } from "./queue-demo";
import { hideTip, showText, showTip, TipLayer } from "./Tip";
import { Waterfall } from "./Waterfall";
import { applyTextSize, applyTheme, applyWholeRow } from "./look";
import { WorkedLabel } from "./WorkedLabel";
import { indexLog, workedState, workedTip, type WorkedScope, type WorkedState } from "./worked";
import { humanError, knownError } from "./errors";
import { bootStep, startBoot, type BootEvent } from "./boot";
import { Loading } from "./Loading";
import { pickRadio, probeable } from "./radio-pick";
import { retryDelay } from "./radio-wait";
import { localHm, localHms } from "./localtime";
import { follows, FOLLOW_AGAIN_MS } from "./list-follow";
import { doubleClicks } from "./double-click";
import { stationAt } from "./station-at";

// one record of clicks for both lists and the chip: a double click is the two clicks openft saw
const clicks = doubleClicks((line) => api.logUi(`screen ${line}`));
import { useInputVolume } from "./input-volume";
import { VSlider } from "./VSlider";
import { clearRadioWay } from "./radio-way";

const FILTERS: [Filter, Key][] = [["all", "filter.all"], ["cq", "filter.cq"], ["me", "filter.me"], ["new", "filter.new"]];
/** Good input level range, WSJT-X scale (dB). */
const LEVEL_LOW = 30, LEVEL_HIGH = 60, LEVEL_MAX = 90;
/** Where to aim the average: the middle of the good range. */
const LEVEL_IDEAL = (LEVEL_LOW + LEVEL_HIGH) / 2;
/** Levels (about one a second) the average is taken over. */
const LEVEL_AVG_N = 10;

const stored = (key: string, fallback: string) => localStorage.getItem(`openft-${key}`) ?? fallback;

function loadPrefs(): Prefs {
  return {
    lang: stored("lang", systemLang()) as Lang,
    theme: stored("theme", "darcula"),
    colors: stored("wf-colors", "classic"),
    advanced: stored("advanced", "0") === "1",
    confirmQso: stored("confirm-qso", "1") === "1",
    listenAfterRr73: Number(stored("listen-after-rr73", "1")),
    resendRr73: Number(stored("resend-rr73", "3")),
    watchdogCycles: Number(stored("watchdog-cycles", "24")) || 24,
    queueKeepCycles: Number(stored("queue-keep-cycles", "8")) || 8,
    policy: stored("cq-policy", "strongest") as CqPolicy,
    holdTx: stored("hold-tx", "0") === "1",
    worked: stored("worked-scope", "band") as WorkedScope,
    drawersOpen: stored("drawers-open", "1") === "1",
    listMax: Number(stored("list-max", String(LIST_MAX))) || LIST_MAX,
    queue: stored("answer-queue", "off") as QueueMode,
    wholeRow: stored("whole-row", "0") === "1",
    textSize: Number(stored("text-size", "100")) || 100,
    lockScreen: stored("lock-screen", "1") === "1",
  };
}

function storePrefs(p: Prefs) {
  const set = (k: string, v: string) => localStorage.setItem(`openft-${k}`, v);
  set("lang", p.lang); set("theme", p.theme); set("wf-colors", p.colors); set("cq-policy", p.policy); set("worked-scope", p.worked);
  set("advanced", p.advanced ? "1" : "0"); set("confirm-qso", p.confirmQso ? "1" : "0");
  set("listen-after-rr73", String(p.listenAfterRr73)); set("resend-rr73", String(p.resendRr73));
  set("watchdog-cycles", String(p.watchdogCycles)); set("queue-keep-cycles", String(p.queueKeepCycles)); set("hold-tx", p.holdTx ? "1" : "0");
  set("drawers-open", p.drawersOpen ? "1" : "0");
  set("list-max", String(p.listMax));
  set("answer-queue", p.queue);
  set("whole-row", p.wholeRow ? "1" : "0"); set("text-size", String(p.textSize));
  set("lock-screen", p.lockScreen ? "1" : "0");
}

const initialPrefs = loadPrefs();
setLang(initialPrefs.lang);

export function App() {
  const [settings, setSettings] = useState<api.Settings | null>(null);
  const [prefs, setPrefs] = useState(initialPrefs);
  const { theme, colors, advanced, confirmQso, policy, holdTx, queue: queueMode } = prefs;
  // RX and TX start open unless the person chose otherwise in Settings
  const [drawer, setDrawer] = useState(initialPrefs.drawersOpen);
  const [level, setLevel] = useState<number | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [clock, setClock] = useState<api.Clock | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const [history, setHistory] = useState<Slot[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [rxHz, setRxHz] = useState(() => Number(stored("rx", "1500")));
  const [txHz, setTxHz] = useState(() => Number(stored("tx", "1500")));
  const [selected, setSelected] = useState<string | null>(null);
  /** Settings screen open, on this tab. */
  const [editing, setEditing] = useState<Tab | null>(null);
  const [qso, setQso] = useState<Qso | null>(null);
  const [onAir, setOnAir] = useState<string | null>(null);
  // on the air since (ms), tuning until (ms), and what the radio reports meanwhile
  const [onAirSince, setOnAirSince] = useState<number | null>(null);
  const [tuneUntil, setTuneUntil] = useState<number | null>(null);
  const [meters, setMeters] = useState<api.Meters | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const [outputNames, setOutputNames] = useState<Record<string, string>>({});
  const [txLog, setTxLog] = useState<{ slotMs: number; message: string; freq: number }[]>([]);
  const [lastDone, setLastDone] = useState<string | null>(null);
  const drawCost = useRef<number[]>([]);
  const [txError, setTxError] = useState<string | null>(null);
  /** Why the audio output to the radio did not open; nothing can go on the air until it does. */
  const [outputFailed, setOutputFailed] = useState<string | null>(null);
  const [outOpen, setOutOpen] = useState(initialPrefs.drawersOpen);
  const [power, setPower] = useState(() => Number(stored("power", "100")));
  // the assistant's TX test can change the level too
  useEffect(() => {
    const on = (e: Event) => setPower((e as CustomEvent<number>).detail);
    window.addEventListener("openft-power", on);
    return () => window.removeEventListener("openft-power", on);
  }, []);
  // "Your frequency" shows only what came after its last Clear
  const [mineSince, setMineSince] = useState(0);
  // the frequency pane keeps its own slots (only what was heard near the Rx
  // frequency), so the band list's limit does not cut a contact short
  const [radioBand, setRadioBand] = useState(() => stored("band", "40m"));
  const [mode, setMode] = useState<FtMode>(() => (stored("mode", "FT8") === "FT4" ? "FT4" : "FT8"));
  const listMaxRef = useRef(prefs.listMax);
  listMaxRef.current = prefs.listMax;
  const rxRef = useRef(rxHz);
  rxRef.current = rxHz;
  const modeRef = useRef(mode);
  // read by the TX events and by each new slot, which must not run again when a setting changes
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  modeRef.current = mode;
  /** The whole log; null until it has loaded. */
  const [contacts, setContacts] = useState<api.Contact[] | null>(null);
  // finished contacts waiting for "Save" or "Discard", oldest first
  const [toConfirm, setToConfirm] = useState<api.Contact[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  /** What the radio is tuned to (CAT); null without CAT. */
  const [radio, setRadio] = useState<api.RigEvent | null>(null);
  const [contactsOpen, setContactsOpen] = useState(() => stored("contacts", "1") === "1");
  const qsoRef = useRef<Qso | null>(null);
  qsoRef.current = qso;
  // stations that called while we were busy (Settings: answer queue)
  const [queue, setQueue] = useState<Waiting[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const lastDoneRef = useRef<string | null>(null);
  const demoRef = useRef(false);
  useEffect(() => { if (queueMode === "off") setQueue([]); }, [queueMode]);
  const txSlots = useRef<number[]>([]);
  const onAirRef = useRef<string | null>(null);
  onAirRef.current = onAir;

  const active = settings?.radios.find((r) => r.id === settings.active) ?? null;
  /** Bumped after openft sets a card's volume itself, so the slider reads it again. */
  const [volSet, setVolSet] = useState(0);
  const [inVol, setCardVol, volFailed] = useInputVolume(active?.input, `${drawer} ${volSet}`);
  // the RX and TX levels belong to the radio: saved once the slider rests
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const saveTimer = useRef<number | undefined>(undefined);
  const keepLevel = (patch: Pick<api.Radio, "txLevel"> | Pick<api.Radio, "rxVolume">) => {
    const s = settingsRef.current;
    if (!s) return;
    const next = { ...s, radios: s.radios.map((r) => (r.id === s.active ? { ...r, ...patch } : r)) };
    settingsRef.current = next;
    setSettings(next);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => api.saveSettings(settingsRef.current!).catch(() => {}), 600);
  };
  const setInVol = (v: number) => { setCardVol(v); keepLevel({ rxVolume: v }); };
  const tuned = radio?.kind === "state" ? radio : null;
  const onBand = tuned ? bandOf(tuned.freqHz) ?? "" : radioBand;
  const dialHz = tuned ? tuned.freqHz : dialOf(radioBand, mode);
  const tune = (b: string, m: FtMode) => {
    if (!active?.rig.model) return setRadioBand(b);
    const hz = dialOf(b, m);
    if (hz) api.rigSetFreq(hz).catch((err) => setTxError(t("radio.bandFailed", { err: humanError(err) })));
  };
  const chooseBand = (b: string) => tune(b, mode);
  /** FT8 or FT4: stops any transmission, listens in the new slots and moves to its frequency. */
  const chooseMode = (m: FtMode) => {
    if (m === mode) return;
    api.txHalt().catch(() => {});
    setQso(null);
    setHistory([]);
    setMode(m);
    if (active) api.startListening(active.input, m).catch((err) => setLost(humanError(err)));
    const b = onBand || radioBand;
    if (dialOf(b, m)) tune(b, m);
  };
  // a contact ended: stop, and log it when reports went both ways
  const finish = (q: Qso) => {
    setLastDone(q.dx);
    lastDoneRef.current = q.dx;
    // "go on by itself": the next one waiting is answered at once, on the same frequency, without stopping
    const after = prefs.queue === "auto" && !demoRef.current ? nextFromQueue(q.dx) : null;
    if (after) {
      setRxHz(Math.round(after.heard.freq));
      startTx({ ...after.qso, freq: q.freq });
    } else {
      api.txHalt();
      setQso(null);
    }
    // they kept repeating their R-report: our RR73 never reached them, so there is no contact to log
    if (q.unconfirmed) return setTxError(t("qso.unconfirmed", { dx: q.dx ?? "" }));
    if (!q.dx || !q.rcvd || !settings) return;
    const now = Date.now();
    // taken now: the band, frequency and mode may change before the person answers
    const contact: api.Contact = {
      call: q.dx, grid: q.grid ?? null, band: onBand, freqHz: dialHz + q.freq, mode,
      rstSent: q.report, rstRcvd: q.rcvd, startMs: q.startMs ?? now, endMs: now,
      myCall: settings.callsign, myGrid: settings.grid, ...whereFrom(history, q.dx),
    };
    if (confirmQso) setToConfirm((l) => [...l, contact]);
    else saveContact(contact);
  };
  const saveContact = (c: api.Contact) =>
    api.logContact(c).then((saved) => setContacts((l) => [...(l ?? []), saved])).catch((err) => setTxError(t("log.saveFailed", { err: humanError(err) })));
  const finishRef = useRef(finish);
  finishRef.current = finish;
  const drawLine = useRef<((binHz: number, bins: number[]) => void) | null>(null);

  // again when Settings closes: what was only tried there goes back to what is saved
  const trying = !!editing;
  useEffect(() => {
    if (trying) return;
    applyTheme(theme);
    applyTextSize(prefs.textSize);
  }, [theme, prefs.textSize, trying]);
  useEffect(() => {
    document.documentElement.lang = prefs.lang;
    applyWholeRow(prefs.wholeRow);
  }, [prefs.lang, prefs.wholeRow]);
  useEffect(() => {
    for (const [k, v] of [["contacts", contactsOpen]] as const) localStorage.setItem(`openft-${k}`, v ? "1" : "0");
    localStorage.setItem("openft-power", String(power));
    localStorage.setItem("openft-rx", String(rxHz));
    localStorage.setItem("openft-tx", String(txHz));
    localStorage.setItem("openft-band", radioBand);
    localStorage.setItem("openft-mode", mode);
  }, [drawer, outOpen, rxHz, txHz, power, radioBand, contactsOpen, mode]);

  /** Opens the output to the radio; a sound server that was busy for a moment gets a second try. */
  const openOutputOnce = useCallback(async (output: string, gain: number) => {
    try {
      await api.openOutput(output, gain);
      setOutputFailed(null);
    } catch {
      await new Promise((ok) => setTimeout(ok, 1500));
      await api.openOutput(output, gain).then(() => setOutputFailed(null), (err) => setOutputFailed(humanError(err)));
    }
  }, []);
  /** Listens to, feeds and controls radio `r` (stopping any transmission first). */
  const connectRadio = useCallback(async (r: api.Radio | null, withRig = true) => {
    api.txHalt().catch(() => {});
    setQso(null);
    setLost(null);
    setLevel(null);
    setLevels([]);
    setRadio(null);
    if (!r) return;
    // this radio's own levels: the TX level, and the RX card's volume when it was set
    const level = r.txLevel ?? Number(stored("power", "100"));
    setPower(level);
    localStorage.setItem("openft-power", String(level));
    if (r.rxVolume != null) {
      await api.setInputVolume(r.input, r.rxVolume).catch(() => {});
      setVolSet((n) => n + 1);
    }
    await api.startListening(r.input, modeRef.current).catch((err) => setLost(humanError(err)));
    setOutputFailed(null);
    if (r.output) await openOutputOnce(r.output, level / 100);
    else await api.closeOutput();
    // another program holding the radio is closed first, with the person's OK
    if (!withRig) api.rigConnect(NO_RIG).catch(() => {});
    else if (r.rig.model && !(await clearRadioWay(r.rig.port))) setRadio({ kind: "lost", reason: t("way.declined") });
    else if (r.rig.model) await api.rigConnect(r.rig).then(setRadio).catch((err) => setRadio({ kind: "lost", reason: humanError(err) }));
    else api.rigConnect(NO_RIG).catch(() => {});
  }, []);

  // opening: the settings, then the radio and the audio, behind the loading screen
  const [boot, setBoot] = useState(() => startBoot(Date.now()));
  // new versions: Stop runs first, through a ref (stopTx is defined further down)
  const stopRef = useRef<() => void>(() => {});
  const upd = useUpdates(() => stopRef.current());
  const step = useCallback((ev: BootEvent) => setBoot((b) => bootStep(b, ev, Date.now())), []);
  // while the person decides (a radio to use, or to open anyway) the deadlines wait
  const [held, setHeld] = useState(false);
  const [choosing, setChoosing] = useState<{ from: api.Radio; ids: string[] } | null>(null);
  const [waiting, setWaiting] = useState<{ radioId: string; since: number } | null>(null);
  const [switched, setSwitched] = useState<{ from: api.Radio; to: api.Radio } | null>(null);
  const openWith = useCallback(async (r: api.Radio, withRig = true) => {
    setHeld(false);
    step({ kind: "radio", ok: true });
    await connectRadio(r, withRig);
    step({ kind: "audio", ok: true });
  }, [connectRadio, step]);
  /** Makes `r` the active radio, saved, without connecting it. */
  const makeActive = useCallback(async (s: api.Settings, r: api.Radio) => {
    const next = { ...s, active: r.id };
    await api.saveSettings(next).catch((err) => api.logUi(`opening: could not save the radio in use: ${humanError(err)}`));
    setSettings(next);
    return next;
  }, []);
  const openApp = useCallback(() => {
    api.getSettings().then(async (s) => {
      setSettings(s);
      if (!s.callsign || !usable(s)) return step({ kind: "firstRun" });
      step({ kind: "settings", ok: true });
      const active = s.radios.find((r) => r.id === s.active)!;
      // a radio without CAT, or on a rigctld already running, cannot be asked if it is on
      if (!probeable(active)) return openWith(active);
      // another program holding a radio is closed first, with the person's OK
      setHeld(true);
      const free = await clearRadioWay("");
      setHeld(false);
      // the person kept the other program: its port answers to it, not to us,
      // so "turn the radio on" would be wrong; open on the audio and say why
      if (!free) {
        await openWith(active, false);
        return setRadio({ kind: "lost", reason: t("way.declined") });
      }
      const askable = s.radios.filter(probeable);
      const answers: Record<string, boolean> = Object.fromEntries(await Promise.all(askable.map(async (r) =>
        [r.id, (await api.probePort(r.rig.model, r.rig.port, r.rig.baud).catch(() => null)) != null] as const)));
      const p = pickRadio(active.id, answers);
      api.logUi(`opening: radios answering ${JSON.stringify(answers)}: ${p.kind}`);
      if (p.kind === "active") return openWith(active);
      if (p.kind === "switch") {
        const to = s.radios.find((r) => r.id === p.to)!;
        await makeActive(s, to);
        setSwitched({ from: active, to });
        return openWith(to);
      }
      setHeld(true);
      if (p.kind === "choose") return setChoosing({ from: active, ids: p.ids });
      setWaiting({ radioId: active.id, since: Date.now() });
    }).catch((err) => step({ kind: "settings", ok: false, error: humanError(err) }));
  }, [openWith, makeActive, step]);
  // a radio that was off: asked again in the background until it answers. Not
  // while Settings, the assistant or the log are open (they may use the port),
  // and given up when the person picks another radio.
  useEffect(() => {
    if (!waiting || !settings || editing || logOpen) return;
    const r = settings.radios.find((x) => x.id === waiting.radioId);
    if (!r || settings.active !== r.id || !probeable(r)) return setWaiting(null);
    let live = true;
    const timer = setTimeout(async () => {
      const answer = await api.probePort(r.rig.model, r.rig.port, r.rig.baud).catch(() => null);
      if (!live) return;
      if (answer == null) return setWaiting((w) => w && { ...w });
      api.logUi("the radio answered: connecting");
      setWaiting(null);
      if (bootRef.current.phase !== "ready") openWith(r);
      else api.rigConnect(r.rig).then(setRadio).catch((err) => setRadio({ kind: "lost", reason: humanError(err) }));
    }, retryDelay(Date.now() - waiting.since));
    return () => { live = false; clearTimeout(timer); };
  }, [waiting, settings, editing, logOpen, openWith]);
  const bootRef = useRef(boot);
  bootRef.current = boot;
  const retryOpen = () => { step({ kind: "retry" }); openApp(); };

  useEffect(() => {
    const unlisten = [
      api.onRx((e) => {
        // the waterfall pauses while we transmit: the receiver only hears us then
        if (e.kind === "spectrum") {
          if (onAirRef.current || !drawLine.current) return;
          const t0 = performance.now();
          for (const bins of e.lines) drawLine.current(e.binHz, bins);
          drawCost.current.push(performance.now() - t0);
        }
        else if (e.kind === "level") { setLevel(e.db); setLevels((l) => [...l, e.db].slice(-LEVEL_AVG_N)); }
        else if (e.kind === "audio") setLost(e.lost);
        else {
          const heard = withoutOwnTx(e, txSlots.current);
          setHistory((h) => addSlot(h, heard, listMaxRef.current));
          // how late decodes reach the screen, and what the waterfall costs, for the log
          requestAnimationFrame(() => {
            const shown = Date.now();
            const costs = drawCost.current.splice(0);
            const avg = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 0;
            api.logUi(`slot ${e.label}: ${e.decodes.length} decodes on screen ${e.decodedMs ? shown - e.decodedMs : "?"} ms after decoding (+${((shown - e.startMs) / 1000).toFixed(2)} s into the slot); waterfall line ${avg.toFixed(1)} ms avg, ${Math.max(0, ...costs).toFixed(1)} ms max`);
          });
        }
      }),
      api.onClock(setClock),
      api.onShare((r) => shareRef.current(r)),
      api.onPsk(setPsk),
      api.onOmlog(setOmlog),
      // the radio is read every second; an unchanged reading leaves the screen alone
      api.onRig((e) => (e.kind === "meters" ? setMeters(e) : setRadio((old) => (JSON.stringify(old) === JSON.stringify(e) ? old : e)))),
      api.onTx((e) => {
        if (e.kind === "tune") {
          setTuneUntil(e.untilMs);
          setOnAirSince(Date.now());
        } else if (e.kind === "onAir") {
          setOnAirSince(Date.now());
          setOnAir(e.message);
          txSlots.current = [...txSlots.current, e.slotMs].slice(-20);
          setTxLog((l) => [...l, { slotMs: e.slotMs, message: e.message, freq: qsoRef.current?.freq ?? 0 }].slice(-50));
        } else if (e.kind === "off") {
          const q = qsoRef.current;
          const p = prefsRef.current;
          const after = q && onAirRef.current ? sent(q, onAirRef.current, { listen: p.listenAfterRr73, resend: p.resendRr73 }) : null;
          if (after?.done) finishRef.current(after);
          else if (after?.step === "check") {
            setQso(after);
            api.txUpdate(""); // RR73 went out: hold (send nothing), and listen whether they copied it
          }
          setOnAir(null);
          setTuneUntil(null);
          setOnAirSince(null);
          setMeters(null);
        } else if (e.kind === "halted") {
          setTxError(t(`tx.halt.${e.why}`, { detail: e.detail ? humanError(e.detail) : "" }));
          setQso(null);
          setOnAir(null);
          setTuneUntil(null);
          setOnAirSince(null);
          setMeters(null);
        }
      }),
    ];
    api.getLog().then(setContacts).catch(() => setContacts([]));
    api.listOutputs().then((l) => setOutputNames(Object.fromEntries(l.map((o) => [o.id, o.name])))).catch(() => {});
    openApp();
    return () => unlisten.forEach((p) => p.then((f) => f()));
  }, [openApp]);

  useEffect(() => {
    if (boot.phase === "ready") api.appReady(boot.slow.join(","));
    if (boot.phase === "ready" || boot.phase === "failed" || held) return;
    const tick = setInterval(() => step({ kind: "tick" }), 1000);
    return () => clearInterval(tick);
  }, [boot.phase, boot.slow, step, held]);

  const subscribe = useCallback((draw: (binHz: number, bins: number[]) => void) => {
    drawLine.current = draw;
    return () => void (drawLine.current = null);
  }, []);

  const myCall = settings?.callsign ?? "";
  // while developing, Ctrl+Shift+F fills the queue with made-up callers to see it; then "Call" only moves the line on
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.shiftKey && e.code === "KeyF")) return;
      e.preventDefault();
      demoRef.current = true;
      setQueue(demoQueue(myCall || "PY4KS", Date.now()));
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [myCall]);
  const [psk, setPsk] = useState<api.PskStatus | null>(null);
  const [omlog, setOmlog] = useState<api.OmlogStatus | null>(null);
  const om = settings?.omlog?.enabled ? omlogText(omlog, settings.omlog ?? NO_OMLOG) : null;
  const pskOn = !!settings && settings.psk?.enabled !== false && !!myCall && settings.grid.trim().length >= 4;
  // how each heard station relates to the log (the stripe beside it)
  const logIndex = useMemo(() => (contacts ? indexLog(contacts) : null), [contacts]);
  const workedOf = useCallback((r: Row): Worked | null => {
    if (!logIndex || r.tx) return null;
    const w = workedState(logIndex, r.info.call, r.country, onBand, mode, prefs.worked);
    return w && { state: w.state, tip: workedTip(w, r.country ? countryName(r.country, r.flag) : "") };
  }, [logIndex, onBand, mode, prefs.worked]);
  const band = useMemo(() => visible(history, filter, myCall, 0, (r) => workedOf(r)?.state === "country"), [history, filter, myCall, workedOf]);
  // what was heard at the Rx frequency, from the band history: a new frequency shows at once what went on there
  // only that frequency: what we sent goes along when it was sent there or to a station heard there
  const mine = useMemo(() => {
    // the one in contact (or just worked) shows wherever it answers from
    const heard = atRx(history, myCall, rxHz, qso?.dx ?? lastDone);
    return withSent(heard, sentAtRx(txLog, heard, rxHz), myCall).filter((s) => s.startMs >= mineSince);
  }, [history, myCall, rxHz, txLog, mineSince, qso?.dx, lastDone]);
  // Clear hides what is there now (from the start of the slot in progress: its decodes come after the click)
  const freshMine = useCallback(() => {
    const slot = slotMsOf(modeRef.current);
    setMineSince(Math.floor(Date.now() / slot) * slot);
  }, []);
  const markers = useMemo(() => (history.length ? visible(history.slice(-1), "all", myCall)[0]?.rows.filter((r) => r.info.call) ?? [] : []), [history, myCall]);

  const me = useMemo(() => ({ call: myCall, grid: settings?.grid ?? "" }), [myCall, settings?.grid]);

  // auto-sequence: each new slot may move the contact on (never starts a transmission)
  useEffect(() => {
    const q = qsoRef.current;
    const last = history.at(-1);
    if (!last) return;
    const heard = last.decodes.map((d) => ({ ...d, slotMs: last.startMs }));
    // someone answered our CQ: take them up if the policy says so (same frequency and period)
    const picked = q && !q.done ? pickAnswer(q, heard, me, policy) : null;
    const answered = picked ? replyTo(picked, me) : null;
    const next = !q || q.done ? q : answered && !answered.done ? { ...answered, freq: q.freq, even: q.even, startMs: Date.now(), said: [0, 1, 2, 3, 4, 5].map((i) => answered.said?.[i] ?? q.said?.[i]), times: q.times } : advance(q, heard, me, { theirs: isEvenSlot(last.startMs, modeRef.current) !== q.even, resend: prefsRef.current.resendRr73 });
    // whoever else calls waits in line; the one in contact and the one just worked don't
    const keepMs = prefsRef.current.queueKeepCycles * slotMsOf(modeRef.current);
    if (queueMode !== "off") setQueue((w) => updateQueue(w, heard, me, [next?.dx ?? null, lastDoneRef.current], last.startMs, keepMs));
    if (!q || !next || q.done || next === q) return;
    setQso(next);
    if (next.done) finishRef.current(next);
    else api.txUpdate(message(next, me));
  }, [history, me, policy, queueMode]);

  useEffect(() => {
    if (onAirSince === null) return;
    const id = setInterval(() => setClockNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [onAirSince]);
  const catPtt = !!active?.rig.model && active.rig.ptt === "cat";
  const txBlocked =
    !active?.output ? t("block.output") :
    outputFailed ? t("block.outputFailed", { why: outputFailed }) :
    !me.grid ? t("block.grid") :
    waiting ? t("block.waiting") :
    active?.rig.model && active.rig.ptt === "cat" && radio?.kind !== "state" ? t("block.cat") :
    clock?.ok === false ? t("block.clock") : null;

  const startTx = (q: Qso) => {
    if (txBlocked) return setTxError(txBlocked);
    setTxError(null);
    setLastDone(null);
    setQso({ ...q, startMs: q.startMs ?? Date.now() });
    api.txStart(message(q, me), q.freq, q.even, mode, catPtt, prefs.watchdogCycles).catch((err) => {
      setTxError(humanError(err));
      setQso(null);
    });
  };
  const running = locks(qso, !!onAir || tuneUntil !== null);
  // while one runs, the screen turns clicks down, unless the person chose to keep it free
  const locked = prefs.lockScreen && running;
  const lockedRef = useRef(locked);
  // the TX light and the step in progress blink only while a contact or anything on the air runs
  useEffect(() => (running ? startBlink(document.documentElement, window.matchMedia("(prefers-reduced-motion: reduce)").matches) : undefined), [running]);
  lockedRef.current = locked;
  // a click that the lock turned down says why, for a few seconds, where the contact steps are
  const [nudged, setNudged] = useState(false);
  useEffect(() => {
    if (!nudged) return;
    const id = setTimeout(() => setNudged(false), 4000);
    return () => clearTimeout(id);
  }, [nudged]);
  useEffect(() => { if (!locked) setNudged(false); }, [locked]);
  const turnedDown = () => {
    if (locked) {
      setNudged(true);
      api.logUi("screen click turned down: a contact is running");
    }
    return locked;
  };
  const turnedDownRef = useRef(turnedDown);
  turnedDownRef.current = turnedDown;

  const callCqNow = () => {
    const len = slotMsOf(mode);
    const nextSlot = (Math.floor(Date.now() / len) + 1) * len;
    // whoever answers a CQ does it on our frequency: listen there
    setRxHz(txHz);
    setSelected(null);
    startTx(callCq(txHz, isEvenSlot(nextSlot, mode)));
  };
  const reply = (r: Row) => {
    if (turnedDown()) return;
    const q = replyTo(r, me, mode);
    if (!q || q.done) return;
    setSelected(r.info.call); // a double click toggled it off and on; keep it on
    const freq = holdTx ? txHz : Math.round(r.freq);
    if (!holdTx) setTxHz(freq);
    setRxHz(Math.round(r.freq)); // listen to it, wherever we send
    startTx({ ...q, freq });
  };
  /** The first one waiting who can still be answered, taken out of the queue. */
  const nextFromQueue = (skip: string | null) => {
    for (const w of queueRef.current) {
      if (w.call === skip) continue;
      const q = replyTo(w.heard, me, mode);
      setQueue((l) => withoutCall(l, w.call));
      if (q && !q.done) return { qso: { ...q, startMs: Date.now() }, heard: w.heard };
    }
    return null;
  };
  const callNext = () => {
    if (demoRef.current) {
      // made-up stations: nothing goes on the air
      const first = queueRef.current[0];
      if (first) setQueue((l) => withoutCall(l, first.call));
      setLastDone(first?.call ?? null);
      if (queueRef.current.length <= 1) demoRef.current = false;
      return;
    }
    const after = nextFromQueue(null);
    if (!after) return;
    setSelected(after.qso.dx);
    setRxHz(Math.round(after.heard.freq));
    startTx({ ...after.qso, freq: txHz });
  };
  stopRef.current = () => stopTx();
  const stopTx = () => {
    api.txHalt();
    setQso(null);
  };

  // other programs (GridTracker, CQRLOG...): "stop" and "answer this station"
  const shareRef = useRef<(r: api.ShareRequest) => void>(() => {});
  shareRef.current = (r) => {
    if (r.kind === "halt") return stopTx();
    if (locked) return api.logUi(`share: answer ${r.message} ignored, a contact is running`);
    const now = Date.now();
    let slotMs = now - (now % 86_400_000) + r.timeMs;
    if (slotMs > now + 60_000) slotMs -= 86_400_000; // heard before midnight
    const row: Row = { snr: r.snr, dt: r.dt, freq: r.df, message: r.message, slotMs, info: parse(r.message, myCall) };
    setSelected(row.info.call);
    reply(row);
  };
  // and what openft is doing, for them
  useEffect(() => {
    api.shareStatus({
      dialHz, mode, dxCall: qso?.dx ?? "", dxGrid: qso?.grid ?? "", report: qso?.report ?? "",
      txEnabled: !!qso, transmitting: !!onAir, rxHz, txHz, myCall, myGrid: settings?.grid ?? "",
      txMessage: onAir ?? (qso ? message(qso, me) : ""), radio: active?.name ?? "",
    }).catch(() => {});
  }, [dialHz, mode, qso, onAir, rxHz, txHz, myCall, settings?.grid, active?.name, me]);

  /** Moves a line on the waterfall. Only the TX line sends: it moves on its own, or when a contact starts. */
  const pick = (freq: number, which: "rx" | "tx" | "both") => {
    if (turnedDown()) return;
    if (which !== "tx") {
      setRxHz(freq);
      // whoever is heard there becomes the station picked; nobody there lets the old one go
      const heard = visible(history.slice(-2), "all", myCall).flatMap((s) => s.rows);
      setSelected(stationAt(heard, freq, signalHz(mode)));
    }
    if (which !== "rx") setTxHz(freq);
  };
  // the station picked, as last heard: shown under the band list while the list moves on
  const chosen = useMemo(() => {
    if (!selected) return null;
    for (let i = history.length - 1; i >= 0; i--) {
      const row = visible([history[i]], "all", myCall)[0]?.rows.findLast((r) => r.info.call === selected);
      if (row) return row;
    }
    return null;
  }, [selected, history, myCall]);
  const choose = (r: Row) => {
    if (turnedDown()) return;
    // clicking the selected station again lets it go
    if (r.info.call && r.info.call === selected) return setSelected(null);
    setSelected(r.info.call);
    setRxHz(Math.round(r.freq)); // listen to it; TX moves only when the contact starts
  };
  // the lists get the same two functions on every render, so they redraw only when
  // their rows or the selection change, not each time a meter or the level moves
  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  const replyRef = useRef(reply);
  replyRef.current = reply;
  const onPick = useCallback((r: Row) => chooseRef.current(r), []);
  const onReply = useCallback((r: Row) => replyRef.current(r), []);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const onWfPick = useCallback((freq: number, which: "rx" | "tx" | "both") => pickRef.current(freq, which), []);
  const onWfMarker = useCallback((call: string, freq: number) => {
    if (turnedDownRef.current()) return;
    pickRef.current(freq, "rx");
    setSelected(call);
  }, []);
  // Esc lets the selection go too
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && !lockedRef.current && setSelected(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);
  // and so does the end of a contact (done, stopped or failed)
  const hadQso = useRef(false);
  useEffect(() => {
    if (hadQso.current && !qso) setSelected(null);
    hadQso.current = !!qso;
  }, [qso]);

  const switchRadio = async (id: string) => {
    if (!settings) return;
    if (id === "manage") return setEditing("radios");
    const s = { ...settings, active: id };
    await api.saveSettings(s);
    setSettings(s);
    connectRadio(s.radios.find((r) => r.id === id) ?? null);
  };

  const clockText = !clock ? t("clock.checking")
    : clock.ok === null ? t("clock.unknown")
    : clock.ok ? t("clock.ok")
    : t((clock.offsetS ?? 0) > 0 ? "clock.behind" : "clock.ahead", { s: Math.abs(clock.offsetS ?? 0).toFixed(1) });
  // a level off the good zone for ~10 s (not a passing burst) turns the audio light amber
  const avgLevel = levels.length >= LEVEL_AVG_N ? levels.reduce((a, b) => a + b, 0) / levels.length : null;
  const levelOff = avgLevel === null ? null : avgLevel < LEVEL_LOW ? "audio.low" : avgLevel > LEVEL_HIGH ? "audio.high" : null;
  const audioText = lost ? t("audio.lost") : level === null ? t("audio.waiting")
    : levelOff ? t(levelOff, { db: Math.round(avgLevel!), lo: LEVEL_LOW, hi: LEVEL_HIGH }) : t("audio.ok");
  // the short values of the status list
  const clockValue = !clock ? t("hl.clock.checking") : clock.ok === null || clock.offsetS == null ? t("hl.clock.none")
    : clock.ok ? t("hl.clock.ok", { s: clockOffset(clock.offsetS, locale()) }) : clockOffset(clock.offsetS, locale());
  const audioValue = t(lost ? "hl.audio.lost" : level === null ? "hl.audio.wait" : levelOff === "audio.low" ? "hl.audio.low" : levelOff ? "hl.audio.high" : "hl.audio.ok");
  const radioValue = radio?.kind === "lost" ? t("hl.radio.lost") : tuned ? tuned.mode : radio ? t("hl.radio.noRead") : t("hl.radio.wait");
  const radioText = radio?.kind === "lost" ? knownError(radio.reason) ?? t("radio.lostWhy", { why: radio.reason }) : tuned ? t("radio.mode", { mode: tuned.mode }) : t("radio.noCat");
  const firstRun = !!settings && (!settings.callsign || !usable(settings));

  // nothing of the main screen before the settings: it would flash the defaults
  if (!settings) return <Loading boot={boot} onRetry={retryOpen} />;
  const nameOf = (r: api.Radio) => radioName(r, settings.radios.indexOf(r));
  const waitingFor = waiting && settings.radios.find((r) => r.id === waiting.radioId);
  const bootChoice = choosing ? (
    <div className="bootask">
      <p>{t("boot.choose", { from: nameOf(choosing.from) })}</p>
      <div className="acts">
        {choosing.ids.map((id) => settings.radios.find((r) => r.id === id)).filter((r): r is api.Radio => !!r).map((r) => (
          <button key={r.id} type="button" className="btn go" onClick={async () => { setChoosing(null); await makeActive(settings, r); openWith(r); }}>{nameOf(r)}</button>
        ))}
      </div>
    </div>
  ) : waitingFor ? (
    <div className="bootask">
      <h3>{t("boot.waitTitle", { r: nameOf(waitingFor) })}</h3>
      <p>{t("boot.waitText")}</p>
      <p className="muted">⏳ {t("boot.waiting")}</p>
      <div className="acts"><button type="button" className="btn go" onClick={() => openWith(waitingFor, false)}>{t("boot.openAnyway")}</button></div>
    </div>
  ) : undefined;

  return (
    <>
      {boot.phase !== "ready" && <Loading boot={boot} onRetry={retryOpen}>{bootChoice}</Loading>}
      <header className="bar">
        <div className="side">
        <div className="brand">open<span>ft</span><small className="stage" title={t("stage.tip")}>{t("stage.alpha")}</small></div>
        <Menu align="left" className="pick mainmenu" title={t("menu")} label={<><span className="burger" aria-hidden>☰</span>{myCall || t("menu")}</>} items={[[t("menu.log"), () => setLogOpen(true)], [t("menu.settings"), () => setEditing("station")], "-",
          upd.state.kind === "found" ? [t("upd.menuInstall", { v: upd.state.version }), () => (onAir || qso ? upd.setLater(false) : upd.install())]
            : [t(menuItem(upd.state).key, { cur: upd.current }), () => upd.look(true)]]} />
        <Health items={[
          { id: "clock", state: !clock ? "wait" : clock.ok === false ? "bad" : clock.ok === null ? "warn" : "ok", label: t("hl.clock"), value: clockValue, text: clockText },
          { id: "audio", state: lost ? "bad" : level === null ? "wait" : levelOff ? "warn" : "ok", label: t("hl.audio"), value: audioValue, text: audioText },
          ...(active?.rig.model ? [waiting
            ? { id: "radio", state: "warn", label: t("hl.radio"), value: t("hl.radio.waiting"), text: t("health.waiting", { r: radioName(active, settings.radios.indexOf(active)) }) } as Status
            : { id: "radio", state: radio?.kind === "lost" ? "bad" : tuned ? "ok" : "wait", label: t("hl.radio"), value: radioValue, text: radioText } as Status] : []),
          ...(pskOn ? [{ id: "psk", state: psk ? "ok" : "wait", label: t("hl.psk"), value: pskValue(psk, settings!), text: pskText(psk, settings!) } as Status] : []),
          ...(om ? [{ id: "om", state: om.state, label: t("hl.om"), value: om.value, text: om.text } as Status] : []),
          ...(upd.state.kind === "found" ? [{ id: "update", state: "warn", label: t("hl.update"), value: t("hl.update.v", { v: upd.state.version }), text: t("upd.health", { v: upd.state.version }) } as Status] : []),
        ]} />
        </div>
        <div className={`radio${radio?.kind === "lost" ? " bad" : ""}`} title={radioText}>
          {tuned && <span className="mono freq">{formatHz(tuned.freqHz)}</span>}
          {radio?.kind === "lost" && <span className="freq">{t("radio.lost")}</span>}
          <Menu align="center" className="pick band" title={t("radio.band")}
            label={<>{onBand || t("radio.offBand")}<span className="chev" aria-hidden>▾</span></>}
            items={bandsFor(mode).map(([b, hz]): Item => [`${b}  ·  ${formatHz(hz)}`, () => chooseBand(b), b === onBand])} />
        </div>
        <div className="side end">
        {settings && settings.radios.length > 0 && (
          <Menu className="pick station" title={t("radio.pick")}
            label={<>{radioName(active ?? settings.radios[0], Math.max(0, settings.radios.indexOf(active ?? settings.radios[0])))}<span className="chev" aria-hidden>▾</span></>}
            items={[...settings.radios.map((r, i): Item => [radioName(r, i), () => switchRadio(r.id), r.id === settings.active]), "-", [t("radio.manage"), () => switchRadio("manage")]]} />
        )}
        <div className="seg modes" role="group" aria-label={t("radio.ftMode")}>
          {(["FT8", "FT4"] as const).map((m) => <button key={m} aria-pressed={m === mode} onClick={() => chooseMode(m)}>{m}</button>)}
        </div>
        </div>
      </header>
      <UpdateBar u={upd} busy={!!onAir || !!qso} />
      {switched && (
        <div className="update" role="status">
          <span>{t("boot.switched", { to: nameOf(switched.to), from: nameOf(switched.from) })}</span>
          <button type="button" className="btn plain" onClick={() => { setSwitched(null); switchRadio(switched.from.id); }}>{t("boot.back", { from: nameOf(switched.from) })}</button>
          <button type="button" className="ghost" aria-label={t("set.close")} onClick={() => setSwitched(null)}>✕</button>
        </div>
      )}

      <Waterfall advanced={advanced} slotS={slotMsOf(mode) / 1000} bw={signalHz(mode)} subscribe={subscribe} theme={theme} colors={colors} rxHz={rxHz} txHz={txHz} markers={markers} worked={workedOf} locked={locked} onPick={onWfPick} onMarker={onWfMarker} />

      <main className={[advanced && "advanced", locked && "locked"].filter(Boolean).join(" ")}>
        <InputDrawer open={drawer} onToggle={() => setDrawer(!drawer)} level={lost ? null : level} avg={lost || !levels.length ? null : levels.reduce((a, b) => a + b, 0) / levels.length} rxHz={rxHz} onRxHz={(hz) => !turnedDown() && setRxHz(hz)} volume={inVol} onVolume={setInVol} volFailed={volFailed} />
        <section className="pane">
          <header>
            <h2>{t("pane.band")}</h2>
            <div className="chips">
              {FILTERS.map(([f, name]) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{t(name)}</button>)}
            </div>
            <button className="ghost" onClick={() => setHistory([])}>{t("pane.clear")}</button>
          </header>
          <DecodeList slots={band} worked={workedOf} selected={selected} onPick={onPick} onReply={onReply} empty={history.length ? t("empty.filter") : t("empty.band")} />
          {chosen && (
            <div className="chosen" title={t("chip.hint")} onClick={() => clicks.click(chosen.info.call!, () => {})} onDoubleClick={() => clicks.double(chosen.info.call!, () => reply(chosen))}>
              {chosen.flag ? <span className={`flag fi fi-${chosen.flag}`} /> : <span />}
              <b className="mono">{chosen.info.call}</b>
              <span className="mono">{chosen.snr > 0 ? "+" : ""}{chosen.snr} dB · {Math.round(chosen.freq)} Hz · {localHm(chosen.slotMs)}</span>
              {chosen.country && <span className="where">{countryName(chosen.country, chosen.flag)}</span>}
              <button type="button" className="ghost" aria-label={t("set.close")} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); if (!turnedDown()) setSelected(null); }}>✕</button>
            </div>
          )}
        </section>
        <section className="pane">
          <header>
            <h2>{t("pane.mine")}</h2><span className="raw mono">{rxHz} Hz</span>
            <button className="ghost" onClick={freshMine}>{t("pane.clear")}</button>
          </header>
          <DecodeList slots={mine} worked={workedOf} selected={selected} onPick={onPick} onReply={onReply} empty={t("empty.mine")} />
          <Contacts list={(contacts ?? []).filter((c) => isToday(c.startMs))} open={contactsOpen} onToggle={() => setContactsOpen(!contactsOpen)} onLog={() => setLogOpen(true)} />
        </section>
        <OutputDrawer open={outOpen} onToggle={() => setOutOpen(!outOpen)} txHz={txHz} onTxHz={(hz) => !turnedDown() && setTxHz(hz)} power={power} onPower={(v) => {
          setPower(v);
          keepLevel({ txLevel: v });
          api.txGain(v / 100).catch((err) => setTxError(t("tx.gainFailed", { err: humanError(err) })));
        }} />
      </main>

      {onAirSince !== null && (
        <TxPanel meters={meters} onAirMs={clockNow - onAirSince} catPtt={catPtt}
          output={outputNames[active?.output ?? ""] ?? active?.output ?? ""} power={power}
          tuneLeft={tuneUntil !== null ? Math.max(0, Math.ceil((tuneUntil - clockNow) / 1000)) : null} />
      )}
      {queue.length > 0 && <QueueList queue={queue} myGrid={me.grid} onRemove={(call) => setQueue((l) => withoutCall(l, call))} />}
      <TxBar qso={qso} steps={qso && !qso.done ? pills(qso, me) : []} next={qso ? message(qso, me) : null} onAir={!!onAir || tuneUntil !== null} lastDone={lastDone}
        warning={txError ?? txBlocked} canCq={!txBlocked && !!settings?.callsign} onCq={callCqNow} onStop={stopTx} nudge={nudged}
        queued={queue[0]?.call ?? null} onNext={callNext}
        onRetry={outputFailed && active?.output ? () => void openOutputOnce(active.output, power / 100) : undefined} />

      {toConfirm.length > 0 && (
        <ConfirmQso contact={toConfirm[0]} n={1} total={toConfirm.length}
          onSave={() => { saveContact(toConfirm[0]); setToConfirm((l) => l.slice(1)); }}
          onDiscard={() => setToConfirm((l) => l.slice(1))} />
      )}
      <TipLayer />
      {logOpen && <LogView contacts={contacts} onChange={setContacts} onClose={() => setLogOpen(false)} />}
      {settings && (editing || firstRun) && (
        <SettingsScreen psk={psk} omlog={omlog} initial={settings} prefs={prefs} tab={editing ?? "station"} firstRun={firstRun}
          onCancel={() => {
            setEditing(null);
            // "Test" or the new-radio assistant may have connected another radio: back to the one in use
            connectRadio(active ?? null);
          }}
          onKeep={async (s) => {
            await api.saveSettings(s);
            setSettings(s);
          }}
          onSave={async (s, p) => {
            await api.saveSettings(s);
            setLang(p.lang);
            storePrefs(p);
            setPrefs(p);
            setSettings(s);
            setEditing(null);
            await connectRadio(s.radios.find((r) => r.id === s.active) ?? null);
          }} />
      )}
    </>
  );
}

type Worked = { state: WorkedState; tip: string };

/** New rows come in one after another, this far apart; a busy slot is capped so it never drags on. */
const ROW_STAGGER_MS = 45;
const ROW_STAGGER_MAX = 20;

const DecodeList = memo(function DecodeList({ slots, worked, selected, onPick, onReply, empty }: { slots: ReturnType<typeof visible>; worked: (r: Row) => Worked | null; selected: string | null; onPick: (r: Row) => void; onReply: (r: Row) => void; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  // the list follows new messages, except while the person reads further up (for a while)
  const [readSince, setReadSince] = useState<number | null>(null);
  const [unseen, setUnseen] = useState(false);
  // while openft itself glides to the end, its scroll events are not the person reading
  const gliding = useRef(0);
  const toEnd = useCallback(() => {
    gliding.current = Date.now() + 800;
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" });
    setReadSince(null);
    setUnseen(false);
  }, []);
  useEffect(() => {
    if (follows(readSince, Date.now())) toEnd();
    else setUnseen(true);
  }, [slots]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (readSince === null) return;
    const id = setTimeout(toEnd, FOLLOW_AGAIN_MS - (Date.now() - readSince));
    return () => clearTimeout(id);
  }, [readSince, toEnd]);
  const onScroll = () => {
    const b = box.current!;
    const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
    if (!atEnd && Date.now() < gliding.current) return;
    setReadSince(atEnd ? null : Date.now());
    if (atEnd) setUnseen(false);
  };
  return (
    <div className="scroll" ref={box} onScroll={onScroll}>
      {slots.length === 0 && <div className="empty">{empty}</div>}
      {slots.map((s) => (
        <div key={s.startMs + s.label}>
          <div className="slot-sep mono">{localHms(s.startMs)}</div>
          {s.rows.map((r, i) => {
            const w = worked(r);
            return (
            <div key={`${i} ${r.message}`} className={`row${r.tx ? " sent" : ""}${w ? ` w-${w.state}` : ""}`} aria-selected={!r.tx && !!r.info.call && r.info.call === selected} style={{ animationDelay: `${Math.min(i, ROW_STAGGER_MAX) * ROW_STAGGER_MS}ms` }} onClick={() => !r.tx && clicks.click(r.info.call ?? r.message, () => onPick(r))} onDoubleClick={() => !r.tx && clicks.double(r.info.call ?? r.message, () => onReply(r))}
              // the log's word on this station (new country, worked…) anywhere on the row; the message's own meaning stays on the message
              onMouseOver={w ? (e) => { if (!(e.target as HTMLElement).closest(".text")) showText(e, w.tip); } : undefined} onMouseLeave={w ? hideTip : undefined}>
              {r.flag ? <span className={`flag fi fi-${r.flag}`} title={r.country ?? ""} /> : <span />}
              <span className="call"><span className="c">{r.info.call ?? "—"}</span><span className="where">{[r.country && countryName(r.country, r.flag), r.info.grid].filter(Boolean).join(" · ")}</span></span>
              <span className={`text mono k-${r.info.kind}`} onMouseEnter={(e) => showTip(e, r.info)} onMouseLeave={hideTip}>{r.message}</span>
              <WorkedLabel state={w?.state} />
              {r.tx ? <span className="txmark mono">TX</span> : <span className="db mono">{r.snr > 0 ? "+" : ""}{r.snr} dB</span>}
              {r.tx ? <span className="adv" /> : <span className="adv mono"><span>{r.dt.toFixed(1)} s</span><span>{Math.round(r.freq)} Hz</span></span>}
            </div>
            );
          })}
        </div>
      ))}
      {unseen && readSince !== null && <button type="button" className="tonew" onClick={toEnd}>↓ {t("list.new")}</button>}
    </div>
  );
});

/** Today's last contacts, under "Your frequency". */
function Contacts({ list, open, onToggle, onLog }: { list: api.Contact[]; open: boolean; onToggle: () => void; onLog: () => void }) {
  const hhmm = localHm;
  return (
    <div className="contacts">
      <header>
        <button className="fold" aria-expanded={open} onClick={onToggle}>{t("today.title")} <span className="count">{list.length}</span></button>
        <button className="ghost" onClick={onLog}>{t("today.seeLog")}</button>
      </header>
      {open && (
        <div className="list">
          {list.length === 0 && <div className="none">{t("today.none")}</div>}
          {list.slice(-5).reverse().map((c) => (
            <div key={c.startMs + c.call} className="contact">
              <span className="mono time">{hhmm(c.endMs)}</span>
              {c.flag ? <span className={`flag fi fi-${c.flag}`} title={c.country ?? ""} /> : <span />}
              <span className="call">{c.call}<span className="where">{[c.country && countryName(c.country, c.flag), c.grid].filter(Boolean).join(" · ")}</span></span>
              <span className="mono rst" title={t("rst.title")}>{c.rstSent} / {c.rstRcvd}</span>
              <span className="mono band">{c.band}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InputDrawer({ open, onToggle, level, avg, rxHz, onRxHz, volume, onVolume, volFailed }: { open: boolean; onToggle: () => void; level: number | null; avg: number | null; rxHz: number; onRxHz: (hz: number) => void; volume: number | null; onVolume: (v: number) => void; volFailed: boolean }) {
  const pct = (db: number) => `${(Math.min(db, LEVEL_MAX) / LEVEL_MAX) * 100}%`;
  const hint = level === null ? "none" : level < LEVEL_LOW ? "low" : level > LEVEL_HIGH ? "high" : "good";
  return (
    <aside className={`drawer left${open ? "" : " closed"}`}>
      <div className="drawer-body">
        <div className={`lv${volume !== null ? " two" : ""}`}>
          <h3>{t("rx.title")}</h3>
          <div className="gauge">
            <div className="meterv">
              <div className="zone" style={{ bottom: pct(LEVEL_LOW), height: `calc(${pct(LEVEL_HIGH)} - ${pct(LEVEL_LOW)})` }} />
              <div className={`fill${level !== null && level > LEVEL_HIGH ? " hot" : level !== null && level < LEVEL_LOW ? " low" : ""}`} style={{ height: pct(level ?? 0) }} />
            </div>
            <div className="marks">
              <i className="tri ideal" style={{ bottom: pct(LEVEL_IDEAL) }} title={t("rx.ideal", { db: LEVEL_IDEAL })} />
              {avg !== null && <i className="tri avg" style={{ bottom: pct(avg) }} title={t("rx.avg", { db: Math.round(avg) })} />}
            </div>
            {/* the sound card's own capture volume, next to the level it gives */}
            {volume !== null && <VSlider value={Math.min(100, volume)} onChange={onVolume} label={t("rx.volume")} />}
          </div>
          <span className="val">{level === null ? "--" : Math.round(level)} dB</span>
          {volFailed && <small className="volfail" role="alert">{t("rx.volFailed")}</small>}
          {volume !== null && <span className="vol" title={t("rx.volume")}>{t("rx.volShort", { v: volume })}</span>}
          <span className={`hint ${hint === "good" ? "ok" : "bad"}`}>{t(`rx.${hint}`)}</span>
          <HzField label={t("tune.rx")} value={rxHz} onChange={onRxHz} />
        </div>
      </div>
      <button className="ftab" onClick={onToggle} aria-expanded={open}>
        <span className="chev">{open ? "‹" : "›"}</span>
        <span className="lbl">{t("rx.title")}</span>
        {!open && <span className="lbl tabhz mono">{rxHz} Hz</span>}
      </button>
    </aside>
  );
}

