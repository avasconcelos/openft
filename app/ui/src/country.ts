import { locale } from "./i18n";

const en = new Intl.DisplayNames(["en"], { type: "region" });
const names = new Map<string, Intl.DisplayNames>();
const local = (l: string) => names.get(l) ?? names.set(l, new Intl.DisplayNames([l], { type: "region" })).get(l)!;

/**
 * Country name to show. cty.dat names are English and some are regions of a
 * country (Hawaii, Azores): those stay as they are; a country itself is
 * shown in the interface language.
 */
const cache = new Map<string, string>();

export function countryName(cty: string, flag: string | null | undefined, lang = locale()): string {
  const k = `${lang}|${cty}|${flag}`;
  let name = cache.get(k);
  if (name === undefined) cache.set(k, (name = nameOf(cty, flag, lang)));
  return name;
}

function nameOf(cty: string, flag: string | null | undefined, lang: string): string {
  if (!flag || flag.length !== 2) return cty;
  const code = flag.toUpperCase();
  const english = en.of(code);
  if (english && (cty === english || cty.endsWith(` ${english}`) || cty.endsWith(`of ${english}`))) return local(lang).of(code) ?? cty;
  return cty;
}
