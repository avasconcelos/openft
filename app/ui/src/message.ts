import { t } from "./i18n";

/** What a decoded FT8 message means, in words a person understands. */
export type Kind = "cq" | "me" | "reply" | "report" | "bye" | "other";

export interface Info {
  kind: Kind;
  /** The station that sent the message. */
  call: string | null;
  /** Who it is addressed to (for CQ: its target, e.g. "DX"). */
  to: string | null;
  grid: string | null;
}

/** Short label shown on the tag, in the current language. */
export function describe(i: Info): string {
  if (i.kind === "cq") return i.to === "DX" ? t("kind.cqDx") : i.to ? t("kind.cqTo", { to: i.to }) : t("kind.cq");
  return t(`kind.${i.kind}`, { to: i.to ?? "" });
}

const CALL = /^(<[^>]+>|[A-Z0-9]{1,4}\/)?[A-Z0-9]{0,3}[0-9][A-Z0-9]*[A-Z](\/[A-Z0-9]+)?>?$/;
const GRID = /^[A-R]{2}[0-9]{2}$/;
const REPORT = /^R?[+-]\d+$/;

export const isCall = (t: string | undefined) => !!t && (CALL.test(t) || /^<.+>$/.test(t));

/**
 * A special call (AM150H, a portable one) goes over the air as a hash, and the decoder
 * shows it as <AM150H>: this is the call itself. An unknown hash (<...>) stays as shown.
 */
export const bare = (w: string): string => w.replace(/^<([^.>][^>]*)>$/, "$1");

export function parse(message: string, myCall: string): Info {
  const t = message.trim().split(/\s+/);
  const me = myCall.trim().toUpperCase();
  const last = t.at(-1) ?? "";
  const grid = GRID.test(last) && last !== "RR73" ? last : null;

  if (t[0] === "CQ") {
    const target = t.length >= 4 || (t.length === 3 && !grid && isCall(t[2])) ? t[1] : null;
    const call = (target ? t[2] : t[1]) ?? null;
    return { kind: "cq", call: call && bare(call), to: target, grid };
  }
  if (!isCall(t[0]) || !isCall(t[1])) {
    return { kind: "other", call: null, to: null, grid: null };
  }
  const [to, from] = [bare(t[0]), bare(t[1])];
  const extra = t[2] ?? "";
  if (me && to === me) return { kind: "me", call: from, to, grid };
  if (extra === "RR73" || extra === "RRR" || extra === "73") return { kind: "bye", call: from, to, grid: null };
  if (REPORT.test(extra)) return { kind: "report", call: from, to, grid: null };
  return { kind: "reply", call: from, to, grid };
}
