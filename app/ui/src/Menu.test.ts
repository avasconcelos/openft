import { describe, expect, it } from "vitest";
import { filterOpts, type Opt } from "./Menu";

const MODELS: Opt[] = [
  ["0", "None"],
  { group: "Icom" }, ["3073", "Icom IC-7300"], ["3081", "Icom IC-705"],
  { group: "Xiegu" }, ["3088", "Xiegu G90"],
  { group: "Yaesu" }, ["1043", "Yaesu FT-897D"],
];

describe("filterOpts", () => {
  it("keeps everything without a search", () => {
    expect(filterOpts(MODELS, "  ")).toBe(MODELS);
  });
  it("finds by any part of the text, keeping the maker heading", () => {
    expect(filterOpts(MODELS, "7300")).toEqual([{ group: "Icom" }, ["3073", "Icom IC-7300"]]);
    expect(filterOpts(MODELS, "ft-897")).toEqual([{ group: "Yaesu" }, ["1043", "Yaesu FT-897D"]]);
  });
  it("a maker's name brings all its radios", () => {
    expect(filterOpts(MODELS, "icom")).toEqual([{ group: "Icom" }, ["3073", "Icom IC-7300"], ["3081", "Icom IC-705"]]);
  });
  it("finds nothing quietly", () => {
    expect(filterOpts(MODELS, "kenwood")).toEqual([]);
  });
});
