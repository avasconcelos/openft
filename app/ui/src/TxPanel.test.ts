import { describe, expect, it } from "vitest";
import type { Meters } from "./api";
import { txWarnings } from "./TxPanel";

const m = (p: Partial<Meters>): Meters => ({ ptt: true, powerW: 40, swr: 1.2, alc: 0.3, metersOnRadio: false, ...p });

describe("txWarnings", () => {
  it("nothing to say when all is well, or too early to tell", () => {
    expect(txWarnings(m({}), 5000, true)).toEqual([]);
    expect(txWarnings(m({ ptt: false }), 500, true)).toEqual([]);
    expect(txWarnings(null, 5000, true)).toEqual([]);
  });
  it("PTT asked through CAT but the radio is not on the air", () => {
    expect(txWarnings(m({ ptt: false }), 3000, true)).toContain("txp.noPtt");
  });
  it("on the air with no power: the audio is not reaching it", () => {
    expect(txWarnings(m({ powerW: 0 }), 3000, true)).toContain("txp.noPower");
  });
  it("high SWR and a pinned ALC are warned", () => {
    expect(txWarnings(m({ swr: 3.1 }), 3000, false)).toContain("txp.swr");
    expect(txWarnings(m({ alc: 0.95 }), 3000, false)).toContain("txp.alc");
  });
  it("meters the radio can't read say nothing", () => {
    expect(txWarnings(m({ powerW: null, swr: null, alc: null, ptt: null }), 3000, true)).toEqual([]);
  });
});
