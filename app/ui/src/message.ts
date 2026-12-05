/** What a decoded FT8 message means, in words a person understands. */
export type Kind = "cq" | "me" | "qso" | "other";

export interface Info {
  kind: Kind;
  /** The station that sent the message. */
  call: string | null;
  text: string;
  grid: string | null;
}

const CALL = /^(<[^>]+>|[A-Z0-9]{1,4}\/)?[A-Z0-9]{0,3}[0-9][A-Z0-9]*[A-Z](\/[A-Z0-9]+)?>?$/;
const GRID = /^[A-R]{2}[0-9]{2}$/;
const REPORT = /^R?[+-]\d+$/;

export const isCall = (t: string | undefined) => !!t && (CALL.test(t) || /^<.+>$/.test(t));

export function parse(message: string, myCall: string): Info {
  const t = message.trim().split(/\s+/);
  const me = myCall.trim().toUpperCase();
  const last = t.at(-1) ?? "";
  const grid = GRID.test(last) && last !== "RR73" ? last : null;

  if (t[0] === "CQ") {
    const target = t.length >= 4 || (t.length === 3 && !grid && isCall(t[2])) ? t[1] : null;
    const call = target ? t[2] : t[1];
    const text = target === "DX" ? "Chamando CQ (só DX)" : target ? `Chamando CQ (${target})` : "Chamando CQ";
    return { kind: "cq", call: call ?? null, text, grid };
  }
  if (!isCall(t[0]) || !isCall(t[1])) return { kind: "other", call: null, text: "Mensagem livre", grid: null };
  if (me && t[0] === me) return { kind: "me", call: t[1], text: "Chamou você", grid };

  const extra = t[2] ?? "";
  const text = REPORT.test(extra)
    ? `Em contato com ${t[0]}`
    : extra === "73" || extra === "RR73" || extra === "RRR"
      ? `Encerrando com ${t[0]}`
      : `Respondendo ${t[0]}`;
  return { kind: "qso", call: t[1], text, grid };
}
