import { describe, expect, it } from "vitest";
import { countryName } from "./country";

describe("countryName", () => {
  it("translates a whole country", () => {
    expect(countryName("Brazil", "br")).toBe("Brasil");
    expect(countryName("United States", "us")).toBe("Estados Unidos");
    expect(countryName("Fed. Rep. of Germany", "de")).toBe("Alemanha");
    expect(countryName("European Russia", "ru")).toBe("Rússia");
  });
  it("keeps regions and unknowns as they are", () => {
    expect(countryName("Hawaii", "us")).toBe("Hawaii");
    expect(countryName("Azores", "pt")).toBe("Azores");
    expect(countryName("Scotland", "gb-sct")).toBe("Scotland");
    expect(countryName("ITU HQ", null)).toBe("ITU HQ");
  });
});
