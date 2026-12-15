import { describe, expect, it } from "vitest";
import { kitFor, levelWord, radioFrom, stepsFor, testVerdict, type Draft } from "./wizard-steps";

const draft: Draft = { model: 3073, modelName: "IC-7300", port: "/dev/x", baud: 115200, input: "in", output: "out", ptt: "cat", name: " IC-7300 do Pai " };

describe("radio setup assistant", () => {
  it("knows the radios it has a profile for, by Hamlib model", () => {
    expect(kitFor(3073)?.baud).toBe(115200);
    expect(kitFor(1043)?.ptt).toBe("vox");
    expect(kitFor(99999)).toBeUndefined();
  });

  it("a radio without CAT skips finding it and choosing how it transmits", () => {
    expect(stepsFor(3073)).toEqual(["model", "find", "hear", "ptt", "test", "done"]);
    expect(stepsFor(0)).toEqual(["model", "hear", "test", "done"]);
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

  it("the test transmission stops by itself when something is wrong", () => {
    const m = { ptt: true, powerW: 5, swr: 1.2, alc: 0.3, metersOnRadio: false };
    expect(testVerdict(m, 2000, true)).toEqual({ stop: null, warn: null });
    expect(testVerdict(m, 500, true).stop).toBeNull(); // the radio needs a moment
    expect(testVerdict({ ...m, swr: 2.5 }, 300, true).stop).toBe("swr"); // at once
    // a radio whose SWR and ALC openft leaves to the radio (Xiegu) never stops or warns on them
    expect(testVerdict({ ...m, swr: null, alc: null, metersOnRadio: true }, 300, true)).toEqual({ stop: null, warn: null });
    expect(testVerdict({ ...m, powerW: 40 }, 300, true).stop).toBe("tooMuch"); // at once
    expect(testVerdict({ ...m, ptt: false }, 2000, true).stop).toBe("noPtt");
    expect(testVerdict({ ...m, ptt: false }, 2000, false).stop).toBeNull(); // VOX: the radio may not say
    expect(testVerdict({ ...m, powerW: 0 }, 2000, true).stop).toBe("noPower");
    expect(testVerdict({ ...m, alc: 0.95 }, 2000, true)).toEqual({ stop: null, warn: "alc" });
    expect(testVerdict(null, 5000, true)).toEqual({ stop: null, warn: null }); // no meters: the person tells
  });
});
