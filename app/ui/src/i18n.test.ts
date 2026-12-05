import { describe, expect, it } from "vitest";
import { LANGS, setLang, systemLang, t } from "./i18n";

const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("i18n", () => {
  it("every language fills the same blanks as Portuguese", () => {
    for (const [lang, dict] of Object.entries(LANGS)) {
      for (const [key, text] of Object.entries(LANGS.pt)) {
        expect(holes(dict[key as keyof typeof dict]), `${lang} ${key}`).toEqual(holes(text));
      }
    }
  });
  it("fills blanks and follows the chosen language", () => {
    setLang("en");
    expect(t("qso.with", { dx: "K1ABC" })).toBe("In contact with K1ABC");
    setLang("pt");
    expect(t("qso.with", { dx: "K1ABC" })).toBe("Em contato com K1ABC");
  });
  it("starts in the system language when there is one", () => {
    expect(systemLang("pt-BR")).toBe("pt");
    expect(systemLang("es-AR")).toBe("es");
    expect(systemLang("de-DE")).toBe("en");
  });
});
