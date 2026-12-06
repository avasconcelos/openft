import { beforeEach, describe, expect, it } from "vitest";
import type { OmlogStatus } from "./api";
import { setLang } from "./i18n";
import { omlogText } from "./Settings";

const CFG = { enabled: true, url: "https://log.example.org/api", key: "omlog_abc" };
const st = (p: Partial<OmlogStatus>): OmlogStatus => ({ online: false, sent: 0, pending: 0, problem: null, detail: "", ...p });

describe("omlogText", () => {
  beforeEach(() => setLang("pt"));
  it("asks for the address and key first", () => {
    expect(omlogText(null, { ...CFG, key: "" }).state).toBe("warn");
  });
  it("waits while connecting", () => {
    expect(omlogText(null, CFG).state).toBe("wait");
    expect(omlogText(st({}), CFG).state).toBe("wait");
  });
  it("a refused key or a wrong address is red", () => {
    expect(omlogText(st({ problem: "keyRefused" }), CFG).state).toBe("bad");
    expect(omlogText(st({ problem: "badAddress" }), CFG).state).toBe("bad");
  });
  it("no connection is a warning, with the detail", () => {
    const r = omlogText(st({ problem: "offline", detail: "connection refused" }), CFG);
    expect(r.state).toBe("warn");
    expect(r.text).toContain("connection refused");
  });
  it("online shows what was sent and what waits", () => {
    const r = omlogText(st({ online: true, sent: 3, pending: 1 }), CFG);
    expect(r.state).toBe("ok");
    expect(r.text).toContain("3");
    expect(r.text).toContain("1 esperando");
  });
});
