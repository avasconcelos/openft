import { describe, expect, it } from "vitest";
import { retryDelay } from "./radio-wait";

describe("retryDelay", () => {
  it("asks every 3 s for the first 30 s, then every 10 s", () => {
    expect(retryDelay(0)).toBe(3000);
    expect(retryDelay(29_999)).toBe(3000);
    expect(retryDelay(30_000)).toBe(10_000);
  });
});
