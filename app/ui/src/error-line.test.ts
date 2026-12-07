import { describe, expect, it } from "vitest";
import { errorLine } from "./error-line";

describe("errorLine", () => {
  it("says what kind, the message and where", () => {
    const e = new Error("boom");
    e.stack = "Error: boom\n    at Waterfall (App.tsx:12:3)\n    at render (react.js:1:1)";
    expect(errorLine("screen", e)).toBe("screen error: boom (at Waterfall (App.tsx:12:3))");
  });

  it("takes anything thrown, not only errors", () => {
    expect(errorLine("promise", "no radio")).toBe("promise error: no radio");
    expect(errorLine("promise", undefined)).toBe("promise error: undefined");
  });
});
