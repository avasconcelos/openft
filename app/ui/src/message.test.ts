import { describe, expect, it } from "vitest";
import { parse } from "./message";

const ME = "PY4KS";

describe("parse", () => {
  it("CQ", () => {
    expect(parse("CQ PY2XYZ GG66", ME)).toMatchObject({ kind: "cq", call: "PY2XYZ", text: "Chamando CQ", grid: "GG66", explain: "PY2XYZ está chamando qualquer estação. Grid GG66." });
  });
  it("CQ with a target", () => {
    expect(parse("CQ DX K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", text: "Chamando CQ (só DX)", explain: "K1ABC está chamando só estações de outros continentes (DX). Grid FN42." });
    expect(parse("CQ POTA K1ABC FN42", ME)).toMatchObject({ call: "K1ABC", text: "Chamando CQ (POTA)", explain: "K1ABC está chamando estações do grupo POTA. Grid FN42." });
  });
  it("CQ without grid", () => {
    expect(parse("CQ K1ABC", ME)).toMatchObject({ kind: "cq", call: "K1ABC", grid: null, explain: "K1ABC está chamando qualquer estação." });
  });
  it("messages to me", () => {
    expect(parse("PY4KS K1ABC FN42", "py4ks")).toMatchObject({ kind: "me", call: "K1ABC", text: "Chamou você", grid: "FN42", explain: "K1ABC chamou você e mandou o grid FN42." });
    expect(parse("PY4KS K1ABC -14", ME)).toMatchObject({ kind: "me", explain: "K1ABC mandou para você o relatório de -14 dB, que diz quão forte seu sinal chega lá." });
    expect(parse("PY4KS K1ABC R-14", ME)).toMatchObject({ kind: "me", explain: "K1ABC confirmou o seu relatório e mandou o dele: -14 dB." });
    expect(parse("PY4KS K1ABC RR73", ME)).toMatchObject({ kind: "me", explain: "K1ABC confirmou tudo e está encerrando o contato com você." });
    expect(parse("PY4KS K1ABC 73", ME)).toMatchObject({ kind: "me", explain: "K1ABC mandou 73: o contato com você terminou." });
  });
  it("other contacts", () => {
    expect(parse("W1SD PS8RV GI84", ME)).toEqual({ kind: "reply", call: "PS8RV", text: "Respondendo W1SD", grid: "GI84", explain: "PS8RV respondeu a W1SD e mandou o grid GI84. É o primeiro passo do contato." });
    expect(parse("W1SD PS8RV", ME)).toMatchObject({ kind: "reply", explain: "PS8RV está chamando W1SD." });
    expect(parse("DK5CW PU3VEI -14", ME)).toMatchObject({ kind: "report", call: "PU3VEI", text: "Em contato com DK5CW", grid: null, explain: "PU3VEI mandou para DK5CW o relatório de -14 dB, que diz quão forte o sinal chega." });
    expect(parse("CS8ABF PT7PT R-13", ME)).toMatchObject({ kind: "report", explain: "PT7PT confirmou o relatório de CS8ABF e mandou o seu: -13 dB." });
    expect(parse("5R8IC KG5DIJ RR73", ME)).toMatchObject({ kind: "bye", text: "Encerrando com 5R8IC", grid: null, explain: "KG5DIJ encerrou o contato com 5R8IC. RR73 quer dizer “recebi tudo, tchau”." });
    expect(parse("5R8IC KG5DIJ RRR", ME)).toMatchObject({ kind: "bye", explain: "KG5DIJ confirmou que recebeu tudo de 5R8IC." });
    expect(parse("5R8IC KG5DIJ 73", ME)).toMatchObject({ kind: "bye", explain: "KG5DIJ mandou 73 para 5R8IC: tchau, contato feito." });
  });
  it("without own call, nobody calls me", () => {
    expect(parse("PY4KS K1ABC FN42", "")).toMatchObject({ kind: "reply" });
  });
  it("free text", () => {
    expect(parse("TNX FER QSO", ME)).toMatchObject({ kind: "other", call: null, text: "Mensagem livre", explain: "Mensagem de texto livre." });
  });
});
