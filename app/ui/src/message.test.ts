import { describe, expect, it } from "vitest";
import { parse } from "./message";

const ME = "PY4KS";

describe("parse", () => {
  it("CQ", () => {
    expect(parse("CQ PY2XYZ GG66", ME)).toMatchObject({ kind: "cq", call: "PY2XYZ", text: "Chamando CQ", grid: "GG66" });
  });
  it("CQ with a target", () => {
    expect(parse("CQ DX K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", text: "Chamando CQ (só DX)" });
    expect(parse("CQ POTA K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", text: "Chamando CQ (POTA)" });
  });
  it("CQ without grid", () => {
    expect(parse("CQ K1ABC", ME)).toMatchObject({ kind: "cq", call: "K1ABC", grid: null });
  });
  it("messages to me", () => {
    expect(parse("PY4KS K1ABC FN42", "py4ks")).toMatchObject({ kind: "me", call: "K1ABC", text: "Chamou você", grid: "FN42" });
  });
  it("other contacts", () => {
    expect(parse("W1SD PS8RV GI84", ME)).toEqual({ kind: "reply", call: "PS8RV", text: "Respondendo W1SD", grid: "GI84" });
    expect(parse("DK5CW PU3VEI -14", ME)).toMatchObject({ kind: "report", call: "PU3VEI", text: "Em contato com DK5CW", grid: null });
    expect(parse("5R8IC KG5DIJ RR73", ME)).toMatchObject({ kind: "bye", text: "Encerrando com 5R8IC", grid: null });
  });
  it("without own call, nobody calls me", () => {
    expect(parse("PY4KS K1ABC FN42", "")).toMatchObject({ kind: "reply" });
  });
  it("free text", () => {
    expect(parse("TNX FER QSO", ME)).toMatchObject({ kind: "other", call: null, text: "Mensagem livre" });
  });
});
