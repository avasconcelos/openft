import { useEffect, useRef, useState } from "react";
import * as api from "./api";

/**
 * The capture volume of a sound card (the one pavucontrol shows), read when
 * the card changes and set while a slider moves. While dragging, one call
 * runs at a time and the last value wins. null: openft cannot set it.
 */
/** `again`: read once more when it changes (e.g. the drawer opens; pavucontrol may have moved it). */
export function useInputVolume(id: string | null | undefined, again?: unknown): [number | null, (v: number) => void, boolean] {
  const [vol, setVol] = useState<number | null>(null);
  /** The last change did not reach the card: the slider moved, the sound did not. */
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const next = useRef<number | null>(null);
  /** Bumped by every change: a read that started earlier must not undo it. */
  const changes = useRef(0);
  useEffect(() => {
    if (!id) { setVol(null); return; }
    let live = true;
    const at = changes.current;
    api.inputVolume(id).then((v) => live && at === changes.current && setVol(v)).catch(() => {});
    return () => { live = false; };
  }, [id, again]);
  const push = async () => {
    if (!id || busy.current || next.current === null) return;
    busy.current = true;
    const v = next.current;
    next.current = null;
    await api.setInputVolume(id, v).then(() => setFailed(false), (e) => {
      setFailed(true);
      api.logUi(`could not set the input volume to ${v}%: ${e}`);
    });
    busy.current = false;
    push();
  };
  const change = (v: number) => { changes.current++; setVol(v); next.current = v; push(); };
  return [vol, change, failed];
}
