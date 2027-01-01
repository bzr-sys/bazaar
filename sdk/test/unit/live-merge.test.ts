import { describe, it, expect, vi, afterEach } from "vitest";
import { mergeDoc } from "../../../server/db/collection/merge";
import { setCurrentTime } from "../../../server/db/filter/filter";
import { merged } from "../../src/live/optimistic";

afterEach(() => {
  vi.useRealTimers();
});

describe("optimistic merge", () => {
  it("makes the doc updateOne stores", () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00.000Z") });
    const doc = () => ({
      id: "d",
      n: 1,
      s: "x",
      tags: ["a", "b"],
      nested: { a: 1, b: { c: 2 }, list: [1] },
      gone: "kept",
    });
    const changes = [
      { n: 2 },
      { tags: ["c"] },
      { nested: { b: { d: 3 } } },
      { nested: { list: [] } },
      { nested: 5 },
      { n: { x: 1 } },
      { gone: undefined, n: null },
      { at: "$now", deep: { at: "$now" }, list: ["$now"] },
      { fresh: { a: [1, { b: 2 }] } },
    ];
    for (const c of changes) {
      const server = mergeDoc(doc(), setCurrentTime(structuredClone(c))!);
      expect(merged(doc(), c)).toEqual(server);
    }
  });
});
