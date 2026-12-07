import { describe, expect, it } from "vitest";
import { follows, FOLLOW_AGAIN_MS } from "./list-follow";

describe("the band list follows new messages", () => {
  it("while the person has not scrolled up", () => {
    expect(follows(null, 1000)).toBe(true);
  });
  it("not while they read, scrolled up", () => {
    expect(follows(1000, 1000 + FOLLOW_AGAIN_MS - 1)).toBe(false);
  });
  it("again 20 s after they stopped scrolling", () => {
    expect(FOLLOW_AGAIN_MS).toBe(20_000);
    expect(follows(1000, 1000 + FOLLOW_AGAIN_MS)).toBe(true);
  });
});
