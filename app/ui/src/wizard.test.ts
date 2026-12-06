import { describe, expect, it } from "vitest";
import { kitFor, levelWord, radioFrom, stepsFor, type Draft } from "./wizard";

const draft: Draft = { model: 3073, modelName: "IC-7300", port: "/dev/x", baud: 115200, input: "in", output: "out", ptt: "cat", name: " IC-7300 do Pai " };

describe("radio setup assistant", () => {
  it("knows the radios it has a profile for, by Hamlib model", () => {
    expect(kitFor(3073)?.baud).toBe(115200);
    expect(kitFor(1043)?.ptt).toBe("vox");
    expect(kitFor(99999)).toBeUndefined();
  });

  it("a radio without CAT skips finding it and choosing how it transmits", () => {
    expect(stepsFor(3073)).toEqual(["model", "find", "hear", "ptt", "done"]);
    expect(stepsFor(0)).toEqual(["model", "hear", "done"]);
  });

  it("builds the radio the form would have built", () => {
    expect(radioFrom(draft, "7")).toEqual({ id: "7", name: "IC-7300 do Pai", input: "in", output: "out", rig: { model: 3073, port: "/dev/x", baud: 115200, ptt: "cat" } });
    expect(radioFrom({ ...draft, model: 0 }, "7").rig).toEqual({ model: 0, port: "", baud: 115200, ptt: "vox" });
  });

  it("says in words whether the sound is usable", () => {
    expect(levelWord(undefined)).toBe("none");
    expect(levelWord(5)).toBe("none");
    expect(levelWord(20)).toBe("low");
    expect(levelWord(45)).toBe("good");
    expect(levelWord(80)).toBe("high");
  });
});
