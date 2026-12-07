import { describe, expect, it } from "vitest";
import { BOOT_DEADLINE_MS, bootStep, startBoot, type Boot } from "./boot";

const at = (b: Boot, ...evs: Parameters<typeof bootStep>[1][]) => evs.reduce((s, e) => bootStep(s, e, 0), b);

describe("boot", () => {
  it("goes settings → radio → audio → ready", () => {
    const b = at(startBoot(0), { kind: "settings", ok: true }, { kind: "radio", ok: true }, { kind: "audio", ok: true });
    expect(b.phase).toBe("ready");
    expect(b.slow).toEqual([]);
  });

  it("a phase past 10 s moves on and is remembered", () => {
    const b = bootStep(startBoot(0), { kind: "settings", ok: true }, 1000);
    expect(bootStep(b, { kind: "tick" }, 1000 + BOOT_DEADLINE_MS - 1).phase).toBe("radio");
    const late = bootStep(b, { kind: "tick" }, 1000 + BOOT_DEADLINE_MS + 1);
    expect(late.phase).toBe("audio");
    expect(late.slow).toEqual(["radio"]);
    expect(late.since).toBe(1000 + BOOT_DEADLINE_MS + 1);
  });

  it("a radio or audio failure still moves on", () => {
    const b = at(startBoot(0), { kind: "settings", ok: true }, { kind: "radio", ok: false });
    expect(b.phase).toBe("audio");
    expect(at(b, { kind: "audio", ok: false }).phase).toBe("ready");
  });

  it("settings failure stops at failed, retry goes back", () => {
    const b = at(startBoot(0), { kind: "settings", ok: false, error: "x" });
    expect(b.phase).toBe("failed");
    expect(b.error).toBe("x");
    expect(bootStep(b, { kind: "tick" }, 60_000).phase).toBe("failed");
    const again = bootStep(b, { kind: "retry" }, 5);
    expect(again.phase).toBe("settings");
    expect(again.error).toBeUndefined();
  });

  it("settings that never answer end in failed, not a spinner forever", () => {
    const b = bootStep(startBoot(0), { kind: "tick" }, BOOT_DEADLINE_MS + 1);
    expect(b.phase).toBe("failed");
    expect(b.slow).toEqual(["settings"]);
  });

  it("first run goes straight to ready", () => {
    expect(at(startBoot(0), { kind: "firstRun" }).phase).toBe("ready");
  });

  it("a late answer from a phase already passed is ignored", () => {
    const b = at(startBoot(0), { kind: "settings", ok: true }, { kind: "radio", ok: true });
    expect(at(b, { kind: "radio", ok: true }).phase).toBe("audio");
  });
});
