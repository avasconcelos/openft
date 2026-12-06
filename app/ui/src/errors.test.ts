import { beforeEach, describe, expect, it } from "vitest";
import { humanError, knownError } from "./errors";
import { setLang } from "./i18n";

describe("errors from the Rust side", () => {
  beforeEach(() => setLang("pt"));
  it("known ones are said in the user's language, keeping the technical detail", () => {
    expect(humanError("the radio did not answer: connection closed")).toBe("O rádio não respondeu (connection closed). Confira se ele está ligado e o cabo conectado.");
    expect(humanError("Hamlib (rigctld) is not installed")).toContain("Hamlib");
    expect(knownError("the radio refused the command (Hamlib -9)")).toContain("-9");
  });
  it("refusing to transmit by CAT without CAT says what to check", () => {
    expect(knownError("PTT is set to CAT, but the radio is not connected")).toContain("baud");
  });
  it("unknown ones come through as they are", () => {
    expect(knownError("Device or resource busy")).toBeNull();
    expect(humanError("Device or resource busy")).toBe("Device or resource busy");
  });
});
