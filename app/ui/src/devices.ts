import type { DeviceKind, Radio } from "./api";

const field = (r: Radio, kind: DeviceKind) => (kind === "rx" ? r.input : kind === "tx" ? r.output : r.rig.port);

/** The radio that uses this device, or null. */
export const owner = (radios: Radio[], kind: DeviceKind, id: string): Radio | null =>
  (id && radios.find((r) => field(r, kind) === id)) || null;

/** How a device shows in lists: its own name, and the radio using it in brackets. */
export function deviceLabel(radios: Radio[], kind: DeviceKind, id: string, sysName: string): string {
  const r = owner(radios, kind, id);
  return r ? `${sysName} (${r.name || "?"})` : sysName;
}

/** The other radio that already uses this device, or null. */
export function usedBy(radios: Radio[], selfId: string, kind: DeviceKind, id: string): string | null {
  const r = owner(radios.filter((x) => x.id !== selfId), kind, id);
  return r ? r.name || "?" : null;
}

/** Gives the device to radio `selfId`; any other radio using it is left without it. */
export function takeOver(radios: Radio[], selfId: string, kind: DeviceKind, id: string): Radio[] {
  const put = (r: Radio, v: string): Radio =>
    kind === "rx" ? { ...r, input: v } : kind === "tx" ? { ...r, output: v } : { ...r, rig: { ...r.rig, port: v } };
  return radios.map((r) => (r.id === selfId ? put(r, id) : id && field(r, kind) === id ? put(r, "") : r));
}
