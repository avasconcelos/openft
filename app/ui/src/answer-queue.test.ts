import { describe, expect, it } from "vitest";
import { QUEUE_KEEP_MS, updateQueue, withoutCall } from "./answer-queue";

const me = { call: "PY4KS", grid: "GH64" };
const h = (message: string, slotMs: number, snr = -10) => ({ message, snr, freq: 1200, slotMs });

describe("answer queue", () => {
  it("keeps callers in arrival order and refreshes their latest message in place", () => {
    let q = updateQueue([], [h("PY4KS LU1XYZ GF05", 0), h("CQ K1ABC FN42", 0)], me, [], 0);
    q = updateQueue(q, [h("PY4KS K1ABC FN42", 15_000), h("PY4KS LU1XYZ -08", 15_000)], me, [], 15_000);
    expect(q.map((w) => w.call)).toEqual(["LU1XYZ", "K1ABC"]);
    expect(q[0].heard.message).toBe("PY4KS LU1XYZ -08");
    expect(q[0].firstMs).toBe(0);
  });

  it("leaves out the station in contact, the one just worked, and goodbyes", () => {
    const q = updateQueue([], [h("PY4KS PY2AAA GG66", 0), h("PY4KS JA1XYZ 73", 0), h("PY4KS W1AW RR73", 0), h("PY4KS LU1XYZ GF05", 0)], me, ["PY2AAA", null], 0);
    expect(q.map((w) => w.call)).toEqual(["LU1XYZ"]);
  });

  it("drops a station not heard for two minutes", () => {
    const q = updateQueue([], [h("PY4KS LU1XYZ GF05", 0)], me, [], 0);
    expect(updateQueue(q, [], me, [], QUEUE_KEEP_MS - 15_000)).toHaveLength(1);
    expect(updateQueue(q, [], me, [], QUEUE_KEEP_MS)).toHaveLength(0);
  });

  it("knows a hashed call as the same station", () => {
    const q = updateQueue([], [h("PY4KS <AM150H> GG66", 0)], me, [], 0);
    expect(q.map((w) => w.call)).toEqual(["AM150H"]);
  });

  it("takes one out by hand", () => {
    const q = updateQueue([], [h("PY4KS LU1XYZ GF05", 0), h("PY4KS K1ABC FN42", 0)], me, [], 0);
    expect(withoutCall(q, "LU1XYZ").map((w) => w.call)).toEqual(["K1ABC"]);
  });
});
