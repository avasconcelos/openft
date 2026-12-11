import { describe, expect, it } from "vitest";
import { describe as label, parse } from "./message";

const ME = "PY4KS";

describe("parse", () => {
  it("CQ", () => {
    expect(parse("CQ PY2XYZ GG66", ME)).toMatchObject({ kind: "cq", call: "PY2XYZ", to: null, grid: "GG66" });
  });
  it("CQ with a target", () => {
    expect(parse("CQ DX K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", to: "DX" });
    expect(parse("CQ POTA K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", to: "POTA" });
  });
  it("CQ without grid", () => {
    expect(parse("CQ K1ABC", ME)).toMatchObject({ kind: "cq", call: "K1ABC", grid: null });
  });
  it("messages to me", () => {
    expect(parse("PY4KS K1ABC FN42", "py4ks")).toMatchObject({ kind: "me", call: "K1ABC", to: "PY4KS", grid: "FN42" });
  });
  it("other contacts", () => {
    expect(parse("W1SD PS8RV GI84", ME)).toEqual({ kind: "reply", call: "PS8RV", to: "W1SD", grid: "GI84" });
    expect(parse("DK5CW PU3VEI -14", ME)).toMatchObject({ kind: "report", call: "PU3VEI", to: "DK5CW", grid: null });
    expect(parse("5R8IC KG5DIJ RR73", ME)).toMatchObject({ kind: "bye", to: "5R8IC", grid: null });
  });
  it("without own call, nobody calls me", () => {
    expect(parse("PY4KS K1ABC FN42", "")).toMatchObject({ kind: "reply" });
  });
  it("free text", () => {
    expect(parse("TNX FER QSO", ME)).toMatchObject({ kind: "other", call: null, to: null });
  });
  it("labels in the current language", () => {
    expect(label(parse("CQ DX K1ABC FN42", ME))).toBe("Chamando CQ (só DX)");
    expect(label(parse("W1SD PS8RV GI84", ME))).toBe("Respondendo W1SD");
    expect(label(parse("TNX FER QSO", ME))).toBe("Mensagem livre");
  });
});

describe("calls sent as a hash", () => {
  it("are the call itself, without the brackets the decoder adds", () => {
    expect(parse("PY4KS <AM150H> -10", "PY4KS")).toMatchObject({ kind: "me", call: "AM150H", to: "PY4KS" });
    expect(parse("CQ <AM150H> IN80", "PY4KS")).toMatchObject({ kind: "cq", call: "AM150H" });
    expect(parse("<PY4KS/P> K1ABC FN42", "")).toMatchObject({ call: "K1ABC", to: "PY4KS/P" });
  });

  it("an unknown hash stays as the decoder shows it", () => {
    expect(parse("PY4KS <...> -10", "PY4KS").call).toBe("<...>");
  });
});
