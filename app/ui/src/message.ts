/** What a decoded FT8 message means, in words a person understands. */
export type Kind = "cq" | "me" | "reply" | "report" | "bye" | "other";

export interface Info {
  kind: Kind;
  /** The station that sent the message. */
  call: string | null;
  /** Short label shown on the tag. */
  text: string;
  grid: string | null;
  /** One or two sentences shown when hovering the tag. */
  explain: string;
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
  const withGrid = (s: string) => (grid ? `${s} Grid ${grid}.` : s);

  if (t[0] === "CQ") {
    const target = t.length >= 4 || (t.length === 3 && !grid && isCall(t[2])) ? t[1] : null;
    const call = (target ? t[2] : t[1]) ?? null;
    const text = target === "DX" ? "Chamando CQ (só DX)" : target ? `Chamando CQ (${target})` : "Chamando CQ";
    const who = target === "DX" ? "só estações de outros continentes (DX)" : target ? `estações do grupo ${target}` : "qualquer estação";
    return { kind: "cq", call, text, grid, explain: withGrid(`${call} está chamando ${who}.`) };
  }
  if (!isCall(t[0]) || !isCall(t[1])) {
    return { kind: "other", call: null, text: "Mensagem livre", grid: null, explain: "Mensagem de texto livre." };
  }
  const [to, from] = t;
  const extra = t[2] ?? "";
  const rpt = extra.replace(/^R/, "");

  if (me && to === me) {
    const explain =
      extra === "RR73" || extra === "RRR" ? `${from} confirmou tudo e está encerrando o contato com você.` :
      extra === "73" ? `${from} mandou 73: o contato com você terminou.` :
      /^R[+-]\d+$/.test(extra) ? `${from} confirmou o seu relatório e mandou o dele: ${rpt} dB.` :
      REPORT.test(extra) ? `${from} mandou para você o relatório de ${rpt} dB, que diz quão forte seu sinal chega lá.` :
      grid ? `${from} chamou você e mandou o grid ${grid}.` : `${from} chamou você.`;
    return { kind: "me", call: from, text: "Chamou você", grid, explain };
  }
  if (extra === "RR73" || extra === "RRR" || extra === "73") {
    const explain =
      extra === "RR73" ? `${from} encerrou o contato com ${to}. RR73 quer dizer “recebi tudo, tchau”.` :
      extra === "RRR" ? `${from} confirmou que recebeu tudo de ${to}.` :
      `${from} mandou 73 para ${to}: tchau, contato feito.`;
    return { kind: "bye", call: from, text: `Encerrando com ${to}`, grid: null, explain };
  }
  if (REPORT.test(extra)) {
    const explain = extra.startsWith("R")
      ? `${from} confirmou o relatório de ${to} e mandou o seu: ${rpt} dB.`
      : `${from} mandou para ${to} o relatório de ${rpt} dB, que diz quão forte o sinal chega.`;
    return { kind: "report", call: from, text: `Em contato com ${to}`, grid: null, explain };
  }
  const explain = grid ? `${from} respondeu a ${to} e mandou o grid ${grid}. É o primeiro passo do contato.` : `${from} está chamando ${to}.`;
  return { kind: "reply", call: from, text: `Respondendo ${to}`, grid, explain };
}
