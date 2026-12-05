import { describe, expect, it } from "vitest";
import { parse } from "./message";

describe("parse", () => {
  it("CQ", () => {
    expect(parse("CQ PY2XYZ GG66", "PY4KS")).toEqual({ kind: "cq", call: "PY2XYZ", text: "Chamando CQ", grid: "GG66" });
  });
  it("CQ with a target", () => {
    expect(parse("CQ DX K1ABC FN42", "PY4KS")).toMatchObject({ kind: "cq", call: "K1ABC", text: "Chamando CQ (só DX)" });
    expect(parse("CQ POTA K1ABC FN42", "PY4KS")).toMatchObject({ call: "K1ABC", text: "Chamando CQ (POTA)" });
  });
  it("CQ without grid", () => {
    expect(parse("CQ K1ABC", "PY4KS")).toMatchObject({ kind: "cq", call: "K1ABC", grid: null });
  });
  it("called me", () => {
    expect(parse("PY4KS K1ABC FN42", "py4ks")).toMatchObject({ kind: "me", call: "K1ABC", text: "Chamou você", grid: "FN42" });
  });
  it("other contacts", () => {
    expect(parse("W1SD PS8RV GI84", "PY4KS")).toEqual({ kind: "qso", call: "PS8RV", text: "Respondendo W1SD", grid: "GI84" });
    expect(parse("DK5CW PU3VEI -14", "PY4KS")).toMatchObject({ call: "PU3VEI", text: "Em contato com DK5CW", grid: null });
    expect(parse("CS8ABF PT7PT R-13", "PY4KS")).toMatchObject({ text: "Em contato com CS8ABF" });
    expect(parse("5R8IC KG5DIJ RR73", "PY4KS")).toMatchObject({ text: "Encerrando com 5R8IC" });
    expect(parse("5R8IC KG5DIJ 73", "PY4KS")).toMatchObject({ text: "Encerrando com 5R8IC" });
  });
  it("without own call, nobody calls me", () => {
    expect(parse("PY4KS K1ABC FN42", "")).toMatchObject({ kind: "qso" });
  });
  it("free text", () => {
    expect(parse("TNX FER QSO", "PY4KS")).toMatchObject({ kind: "other", call: null, text: "Mensagem livre" });
  });
});
