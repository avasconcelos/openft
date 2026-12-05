import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Slot } from "./history";

export interface Settings {
  callsign: string;
  input: string;
}
export interface Input {
  id: string;
  name: string;
}
export interface Clock {
  /** null when the clock could not be checked */
  ok: boolean | null;
  text: string;
}
export type RxEvent =
  | { kind: "level"; db: number }
  | { kind: "spectrum"; binHz: number; bins: number[] }
  | ({ kind: "slot" } & Slot)
  | { kind: "audio"; lost: string | null };

export const listInputs = () => invoke<Input[]>("list_inputs");
export const getSettings = () => invoke<Settings>("get_settings");
export const saveSettings = (settings: Settings) => invoke<void>("save_settings", { settings });
export const startListening = (input: string) => invoke<void>("start_listening", { input });

export const onRx = (f: (e: RxEvent) => void) => listen<RxEvent>("rx", (e) => f(e.payload));
export const onClock = (f: (c: Clock) => void) => listen<Clock>("clock", (e) => f(e.payload));
