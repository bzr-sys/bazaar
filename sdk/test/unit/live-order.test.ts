import { describe, it, expect } from "vitest";
import { rowComparator } from "../../../server/db/order";
import { docComparator } from "../../src/live/order";
import { OrderByType, type OrderBy } from "../../src/index";

const values: unknown[] = [
  null,
  undefined,
  0,
  -1,
  2.5,
  10,
  "",
  "a",
  "B",
  "ä",
  "😀",
  "a😀",
  true,
  false,
  [1],
  { x: 1 },
  "2027-01-01T00:00:00.000Z",
];

function pick<T>(xs: T[], i: number): T {
  return xs[i % xs.length]!;
}

describe("live sort order", () => {
  it("is the server's, on every mix of values", () => {
    const docs = Array.from({ length: 300 }, (_, i) => {
      const doc: Record<string, unknown> = {
        id: `id${(i * 7919) % 97}`,
        a: pick(values, i),
        b: pick(values, i * 31 + 3),
        n: { deep: pick(values, i * 13 + 5) },
        list: [pick(values, i * 17 + 1)],
      };
      if (i % 5 === 0) delete doc.a;
      return doc as { id: string };
    });
    const orders: (OrderBy | undefined)[] = [
      undefined,
      { a: OrderByType.ASC },
      { a: OrderByType.DESC, b: OrderByType.ASC },
      { "n.deep": OrderByType.ASC },
      { "list[0]": OrderByType.DESC },
    ];
    for (const orderBy of orders) {
      const server = [...docs].sort(rowComparator(orderBy));
      const live = [...docs].sort(docComparator(orderBy));
      expect(live).toEqual(server);
    }
  });
});
