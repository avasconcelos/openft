import type { DeviceKind, DeviceName, Radio } from "./api";

/** The name the user gave this device, by its USB socket; null when none. */
export function nickname(names: DeviceName[], kind: DeviceKind, usb: string | null): string | null {
  if (!usb) return null;
  return names.find((n) => n.kind === kind && n.usb === usb)?.name ?? null;
}

/** How a device shows in lists: "IC-7300 RX (USB Audio CODEC)", or just the system's name. */
export function deviceLabel(names: DeviceName[], kind: DeviceKind, usb: string | null, sysName: string): string {
  const nick = nickname(names, kind, usb);
  return nick ? `${nick} (${sysName})` : sysName;
}

const field = (r: Radio, kind: DeviceKind) => (kind === "rx" ? r.input : kind === "tx" ? r.output : r.rig.port);

/** The other radio that already uses this device, or null. Only a warning: one cable may move between radios. */
export function usedBy(radios: Radio[], selfId: string, kind: DeviceKind, id: string): string | null {
  if (!id) return null;
  const other = radios.find((r) => r.id !== selfId && field(r, kind) === id);
  return other ? other.name || "?" : null;
}

const SUFFIX: Record<DeviceKind, string> = { rx: "RX", tx: "TX", cat: "CAT" };

/** Names the radio's devices "<radio> RX/TX/CAT", replacing older names of the same ones. Devices not on USB are skipped. */
export function withNames(names: DeviceName[], radio: string, picked: Partial<Record<DeviceKind, string | null>>): DeviceName[] {
  let out = names;
  for (const kind of ["rx", "tx", "cat"] as const) {
    const usb = picked[kind];
    if (!usb) continue;
    out = [...out.filter((n) => !(n.kind === kind && n.usb === usb)), { kind, usb, name: `${radio.trim()} ${SUFFIX[kind]}` }];
  }
  return out;
}
