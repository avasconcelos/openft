import type { Input, RigSettings, Settings } from "./api";

/** What openft found of WSJT-X on this computer (see find_wsjtx). */
export interface WsjtxFound {
  callsign: string;
  grid: string;
  rig: string;
  rigModel: number;
  port: string;
  baud: number;
  ptt: "vox" | "cat" | "";
  input: string;
  output: string;
  log: string | null;
}

/** The device WSJT-X names `name`: same id (with or without the `host:` prefix) or same name. */
export function matchDevice(list: Input[], name: string): string {
  if (!name) return "";
  return list.find((d) => d.id === name || d.id.endsWith(`:${name}`) || d.name === name)?.id ?? "";
}

/** Settings with WSJT-X's station, radio and audio filled in; what WSJT-X lacks is left as it was. */
export function fromWsjtx(s: Settings, w: WsjtxFound, inputs: Input[], outputs: Input[]): Settings {
  const radios = s.radios.map((r) => {
    if (r.id !== s.active) return r;
    const rig: RigSettings = w.rigModel
      ? { ...r.rig, model: w.rigModel, port: w.port || r.rig.port, baud: w.baud || r.rig.baud, ptt: w.ptt || r.rig.ptt }
      : r.rig;
    return {
      ...r,
      name: r.name || w.rig,
      input: matchDevice(inputs, w.input) || r.input,
      output: matchDevice(outputs, w.output) || r.output,
      rig,
    };
  });
  return { ...s, callsign: w.callsign || s.callsign, grid: w.grid || s.grid, radios };
}
