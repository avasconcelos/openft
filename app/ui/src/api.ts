import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Slot } from "./history";

export interface Settings {
  callsign: string;
  grid: string;
  radios: Radio[];
  /** Id of the radio in use. */
  active: string;
  /** Other programs openft sends to (WSJT-X protocol). */
  share: ShareSettings;
  /** Reporting heard stations to PSK Reporter. */
  psk: { enabled: boolean };
  /** Sending contacts and decodes to om-logger. */
  omlog: OmlogSettings;
}
export interface OmlogSettings { enabled: boolean; url: string; key: string }
/** A program that gets openft's decodes, status and logged contacts. */
export interface Target {
  id: string;
  name: string;
  host: string;
  port: number;
  on: boolean;
}
export interface ShareSettings {
  targets: Target[];
  /** Let those programs start a contact ("answer this station"). */
  acceptReplies: boolean;
}
/** What another program asked for. */
export type ShareRequest =
  | { kind: "reply"; from: string; timeMs: number; message: string; snr: number; dt: number; df: number }
  | { kind: "halt"; from: string };
export interface ShareStatus {
  dialHz: number; mode: string; dxCall: string; dxGrid: string; report: string; txEnabled: boolean; transmitting: boolean;
  rxHz: number; txHz: number; myCall: string; myGrid: string; txMessage: string; radio: string;
}
export const shareStatus = (status: ShareStatus) => invoke<void>("share_status", { status });
/** Spots sent to PSK Reporter since openft started, and when the last ones went. */
export interface PskStatus { sent: number; lastMs: number }
export const onPsk = (f: (s: PskStatus) => void) => listen<PskStatus>("psk", (e) => f(e.payload));
/** om-logger: whether the live link is up, contacts sent and waiting, and what went wrong. */
export interface OmlogStatus {
  online: boolean; sent: number; pending: number;
  problem: "keyRefused" | "badAddress" | "offline" | "server" | "rejected" | null; detail: string;
}
export const onOmlog = (f: (s: OmlogStatus) => void) => listen<OmlogStatus>("omlog", (e) => f(e.payload));
export const onShare = (f: (r: ShareRequest) => void) => listen<ShareRequest>("share", (e) => f(e.payload));
/** One radio: how openft hears it, feeds it and controls it. */
export interface Radio {
  id: string;
  /** Nickname; empty until the user names it. */
  name: string;
  /** Audio from the radio (RX). */
  input: string;
  /** Audio to the radio (TX); empty = listen only. */
  output: string;
  rig: RigSettings;
  /** openft's TX level for this radio, percent; null/absent = not set yet. */
  txLevel?: number | null;
  /** The RX card's capture volume for this radio, percent; null/absent = leave the card alone. */
  rxVolume?: number | null;
}
export interface RigSettings {
  /** Hamlib model number; 2 = a rigctld already running. */
  model: number;
  /** Serial port, or "host:port" for model 2. */
  port: string;
  baud: number;
  /** How the radio is keyed: by the audio (VOX or an interface like SignaLink) or through CAT. */
  ptt: "vox" | "cat";
}
export interface Input {
  id: string;
  name: string;
  /** USB socket, null when not on USB. */
  usb: string | null;
}
/** What a device is to a radio. */
export type DeviceKind = "rx" | "tx" | "cat";
export interface Port { path: string; name: string; usb: string | null }
export interface Clock {
  /** null when the clock could not be checked */
  ok: boolean | null;
  /** Seconds the computer clock is off (positive = behind). */
  offsetS: number | null;
}
export type RxEvent =
  | { kind: "level"; db: number }
  | { kind: "spectrum"; binHz: number; lines: number[][] }
  | ({ kind: "slot" } & Slot)
  | { kind: "audio"; lost: string | null };

/** WSJT-X's settings and log on this computer, or null. */
/** om-ingestion's settings on this computer. */
export interface IngestionFound { url: string; key: string; callsign: string; grid: string }
export const findOmIngestion = () => invoke<IngestionFound | null>("find_om_ingestion");
export const findWsjtx = () => invoke<import("./wsjtx").WsjtxFound | null>("find_wsjtx");
/** Another program in the way of the radio. */
export interface Other { pid: number; name: string }
/** Programs in the way of the radio on `port` ("" = any serial port); only lists them. */
export const inTheWay = (port: string) => invoke<Other[]>("in_the_way", { port });
/** Closes what is in the way of the radio on `port`. */
export const clearWay = (port: string) => invoke<Other[]>("clear_way", { port });
export const listInputs = () => invoke<Input[]>("list_inputs");
/** The card's capture volume in percent; null when openft cannot set it. */
export const inputVolume = (id: string) => invoke<number | null>("input_volume", { id });
export const setInputVolume = (id: string, percent: number) => invoke<void>("set_input_volume", { id, percent });
export const getSettings = () => invoke<Settings>("get_settings");
export const saveSettings = (settings: Settings) => invoke<void>("save_settings", { settings });
export const startListening = (input: string, mode: "FT8" | "FT4") => invoke<void>("start_listening", { input, mode });

export type TxEvent =
  | { kind: "queued"; message: string; slotMs: number }
  | { kind: "onAir"; message: string; slotMs: number }
  | { kind: "tune"; untilMs: number }
  | { kind: "off" }
  /** `why` names an i18n text (tx.halt.*); `detail` is the technical cause, English, maybe empty. */
  | { kind: "halted"; why: "keyRefused" | "unkeyFailed" | "watchdog" | "badMessage" | "stillOnAir"; detail: string };
/** User action: a steady tone for 10 s at most (Stop ends it). */
export const txTune = (freq: number, catPtt: boolean) => invoke<void>("tx_tune", { freq, catPtt });
/** One line of "Test without transmitting"; ok null: doesn't apply or only advice. */
export interface CheckItem { id: "output" | "cat" | "mode" | "ptt" | "pttKeyed" | "power" | "vox"; ok: boolean | null; detail: string }
export const txCheck = (hasCat: boolean, catPtt: boolean) => invoke<CheckItem[]>("tx_check", { hasCat, catPtt });

export const listOutputs = () => invoke<Input[]>("list_outputs");
export const openOutput = (output: string, gain: number) => invoke<void>("open_output", { output, gain });
/** User action only: starts transmitting. */
/** `catPtt`: the radio is keyed through CAT, so refuse when CAT is not connected. */
/** `watchdogCycles`: stop by itself after this many cycles with no click (Settings). */
export const txStart = (message: string, freq: number, even: boolean, mode: "FT8" | "FT4", catPtt: boolean, watchdogCycles: number) =>
  invoke<void>("tx_start", { message, freq, even, mode, catPtt, watchdogCycles });
/** The diagnostics text, and where it was saved. */
export const diagnostics = (ui: string) => invoke<[string, string]>("diagnostics", { ui });
export const logUi = (line: string) => invoke<void>("log_ui", { line }).catch(() => {});
export const appReady = (phases: string) => invoke<void>("app_ready", { phases }).catch(() => {}); // only a log line
/** Auto-sequence: changes the message, never starts a transmission. */
export const txUpdate = (message: string) => invoke<void>("tx_update", { message });
/** Closes the output to the radio; stops any transmission. */
export const closeOutput = () => invoke<void>("close_output");
export const txHalt = () => invoke<void>("tx_halt");
export const txGain = (gain: number) => invoke<void>("tx_gain", { gain });
export const onTx = (f: (e: TxEvent) => void) => listen<TxEvent>("tx", (e) => f(e.payload));

export const onRx = (f: (e: RxEvent) => void) => listen<RxEvent>("rx", (e) => f(e.payload));
export const onClock = (f: (c: Clock) => void) => listen<Clock>("clock", (e) => f(e.payload));

export interface Contact {
  call: string;
  grid: string | null;
  band: string;
  freqHz: number;
  /** ADIF MODE: "MFSK" for FT4. Show and compare {@link modeOf} instead. */
  mode: string;
  /** ADIF SUBMODE: "FT4" for FT4. */
  submode?: string | null;
  rstSent: string;
  rstRcvd: string;
  startMs: number;
  endMs: number;
  myCall: string;
  myGrid: string;
  country?: string | null;
  flag?: string | null;
}
/** The mode people know a contact by: the submode (FT4) when there is one, else the mode. */
export const modeOf = (c: Pick<Contact, "mode" | "submode">) => (c.submode?.trim() || c.mode).trim().toUpperCase();
export const logContact = (contact: Contact) => invoke<Contact>("log_contact", { contact });
export const getLog = () => invoke<Contact[]>("get_log");
/** Copies the log to `path`; resolves to the number of contacts. */
export const exportLog = (path: string) => invoke<number>("export_log", { path });
/** Replaces the whole log (after an edit or delete); resolves to it as saved. */
/** Takes `remove` out of the log and puts `add` in; returns `add` as saved (country filled in). */
export const changeLog = (remove: Contact[], add: Contact[]) => invoke<Contact[]>("change_log", { remove, add });
export interface ImportReport {
  /** Contacts added to the log. */
  added: Contact[];
  /** Already in the log. */
  duplicates: number;
  /** Repeats of an earlier record in the same file. */
  repeated: number;
  /** Records skipped: no callsign / no valid date. */
  noCall: number;
  noDate: number;
}
export const importLog = (path: string) => invoke<ImportReport>("import_log", { path });
/** Writes the given contacts (filtered or selected) as ADIF at `path`; resolves to their number. */
/** Empties the log after copying it to a dated file; resolves to that file (null if there was no log). */
export const clearLog = () => invoke<string | null>("clear_log");
export const exportContacts = (path: string, contacts: Contact[]) => invoke<number>("export_contacts", { path, contacts });

/** On the air, what the radio itself reports; null where it can't tell. ALC is 0–1. */
/** `metersOnRadio`: openft can't read this radio's SWR and ALC right (both stay null); the person looks at the radio. */
export interface Meters { ptt: boolean | null; powerW: number | null; swr: number | null; alc: number | null; metersOnRadio: boolean }
export type RigEvent =
  | { kind: "state"; freqHz: number; mode: string }
  | { kind: "lost"; reason: string }
  | ({ kind: "meters" } & Meters);
export const rigModels = () => invoke<{ id: number; maker: string; name: string }[]>("rig_models");
export const rigPorts = () => invoke<Port[]>("rig_ports");
/** What "Find the radio" found; each part null when not found. */
export interface Found { port: string | null; baud: number | null; freqHz: number | null; input: string | null; output: string | null; how: "hub" | "only" | null }
export const findRadio = (model: number, bauds: number[], claimed: string[]) => invoke<Found>("find_radio", { model, bauds, claimed });
/** Asks a radio of `model` on `port` at `baud` for its frequency; null when it does not answer. Only reads. */
export const probePort = (model: number, port: string, baud: number) => invoke<number | null>("probe_port", { model, port, baud });
/** Live levels of these inputs, as "meter" events ({ id: dB }), until meterStop. */
export const meterStart = (ids: string[]) => invoke<void>("meter_start", { ids });
export const meterStop = () => invoke<void>("meter_stop");
/** Connects (model 0 disconnects); resolves to the first reading. */
export const rigConnect = (rig: RigSettings) => invoke<RigEvent | null>("rig_connect", { rig });
/** Tunes the radio. Never transmits. */
export const rigSetFreq = (hz: number) => invoke<void>("rig_set_freq", { hz });
export const onRig = (f: (e: RigEvent) => void) => listen<RigEvent>("rig", (e) => f(e.payload));
