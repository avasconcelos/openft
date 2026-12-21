import { describe, expect, it } from "vitest";
import { cyclesTime, duration } from "./cycles";

describe("cycles", () => {
  it("says how long a number of cycles lasts in each mode", () => {
    expect(cyclesTime(24, "pt-BR")).toEqual({ ft8: "6 min", ft4: "3 min" });
    expect(cyclesTime(8, "pt-BR")).toEqual({ ft8: "2 min", ft4: "1 min" });
    expect(cyclesTime(1, "pt-BR")).toEqual({ ft8: "15 s", ft4: "7,5 s" });
    expect(cyclesTime(1, "en")).toEqual({ ft8: "15 s", ft4: "7.5 s" });
    expect(cyclesTime(5, "pt-BR")).toEqual({ ft8: "1 min 15 s", ft4: "37,5 s" });
    expect(duration(0, "en")).toBe("0 s");
  });
});
