import { afterEach, describe, expect, it, vi } from "vitest";
import { BLINK_MS, startBlink } from "./blink";

const fake = () => {
  let on = false;
  return { get on() { return on; }, toggleAttribute: (_: string, force?: boolean) => (on = force ?? !on) };
};

describe("startBlink", () => {
  afterEach(() => vi.useRealTimers());
  it("switches twice a second and stops clean", () => {
    vi.useFakeTimers();
    const root = fake();
    const stop = startBlink(root, false);
    vi.advanceTimersByTime(BLINK_MS);
    expect(root.on).toBe(true);
    vi.advanceTimersByTime(BLINK_MS);
    expect(root.on).toBe(false);
    vi.advanceTimersByTime(BLINK_MS);
    stop();
    expect(root.on).toBe(false);
  });
  it("never blinks for someone who asked for less motion", () => {
    vi.useFakeTimers();
    const root = fake();
    startBlink(root, true);
    vi.advanceTimersByTime(BLINK_MS * 3);
    expect(root.on).toBe(false);
  });
});
