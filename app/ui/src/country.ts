const pt = new Intl.DisplayNames(["pt-BR"], { type: "region" });
const en = new Intl.DisplayNames(["en"], { type: "region" });

/**
 * Country name to show. cty.dat names are English and some are regions of a
 * country (Hawaii, Azores): those stay as they are; a country itself is
 * shown in Portuguese.
 */
export function countryName(cty: string, flag: string | null | undefined): string {
  if (!flag || flag.length !== 2) return cty;
  const code = flag.toUpperCase();
  const english = en.of(code);
  if (english && (cty === english || cty.endsWith(` ${english}`) || cty.endsWith(`of ${english}`))) return pt.of(code) ?? cty;
  return cty;
}
