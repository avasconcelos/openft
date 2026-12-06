import { useState, type ReactNode } from "react";
import * as api from "./api";
import { formatHz } from "./bands";
import { humanError } from "./errors";
import { t } from "./i18n";

const COMMON_BAUDS = [115200, 38400, 19200, 9600, 4800];

/** The bauds to try: the one set now first, then the usual ones. */
export const findBauds = (current: number) => [...new Set([current, ...COMMON_BAUDS].filter((b) => b > 0))];

/**
 * "Find the radio": looks for the CAT port and the sound card without
 * transmitting, and offers to use what it found.
 */
export function FindRadio({ model, modelName, baud, claimed, portName, inputName, onUse }: {
  model: number; modelName: string; baud: number; claimed: string[];
  portName: (path: string) => string; inputName: (id: string) => string;
  onUse: (f: api.Found) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<api.Found | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setFound(null); setErr(null);
    try { setFound(await api.findRadio(model, findBauds(baud), claimed)); }
    catch (e) { setErr(humanError(e)); }
    finally { setBusy(false); }
  };
  let body: ReactNode = null;
  if (busy) body = <p>⏳ {t("find.busy", { r: modelName })}</p>;
  else if (err) body = <p className="bad">✖ {err}</p>;
  else if (found) {
    const any = found.port || found.input;
    body = (
      <>
        {found.port
          ? <p className="ok">✔ {found.freqHz ? t("find.found", { f: formatHz(found.freqHz) }) : t("find.foundCat")}</p>
          : <p className="bad">✖ {t("find.none")}</p>}
        {any && (
          <dl>
            {found.port && <><dt>CAT</dt><dd>{portName(found.port)} · {found.baud}</dd></>}
            {found.input && <><dt>{t("find.audio")}</dt><dd>{inputName(found.input)} {found.how && <small>{t(`find.how.${found.how}`)}</small>}</dd></>}
          </dl>
        )}
        {found.port && !found.input && <p className="warn">! {t("find.noAudio")}</p>}
        {any && (
          <div className="acts">
            <button type="button" className="btn plain" onClick={() => setFound(null)}>{t("find.notIt")}</button>
            <button type="button" className="btn go" onClick={() => { onUse(found); setFound(null); }}>{t("find.use")}</button>
          </div>
        )}
      </>
    );
  }
  return (
    <div className="findradio">
      <div className="row">
        <button type="button" className="btn plain" onClick={run} disabled={busy}>🔍 {t("find.button")}</button>
        <small>{t("find.hint")}</small>
      </div>
      {body && <div className="result" role="status">{body}</div>}
    </div>
  );
}
