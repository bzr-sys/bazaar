import "dotenv/config";

import {
  jsFilter,
  getFilter,
  setIds,
  setCurrentTime,
  matchFilter,
  mergeFilters,
  FilterError,
} from "../db/filter/filter.ts";

describe("jsFilter", () => {
  describe("comparison operators", () => {
    describe("eq", () => {
      it("returns true for equal values", () => {
        const predicate = jsFilter.eq("name", "Alice");
        expect(predicate({ name: "Alice" })).toBe(true);
      });

      it("returns false for non-equal values", () => {
        const predicate = jsFilter.eq("name", "Alice");
        expect(predicate({ name: "Bob" })).toBe(false);
      });

      it("handles numeric equality", () => {
        const predicate = jsFilter.eq("age", 25);
        expect(predicate({ age: 25 })).toBe(true);
        expect(predicate({ age: 30 })).toBe(false);
      });

      it("matches null and missing fields to null", () => {
        const predicate = jsFilter.eq("value", null);
        expect(predicate({ value: null })).toBe(true);
        expect(predicate({ value: undefined })).toBe(true);
        expect(predicate({})).toBe(true);
        expect(predicate({ value: 0 })).toBe(false);
      });

      it("handles undefined fields", () => {
        const predicate = jsFilter.eq("missing", "value");
        expect(predicate({ other: "field" })).toBe(false);
      });
    });

    describe("ne", () => {
      it("returns true for non-equal values", () => {
        const predicate = jsFilter.ne("name", "Alice");
        expect(predicate({ name: "Bob" })).toBe(true);
      });

      it("returns false for equal values", () => {
        const predicate = jsFilter.ne("name", "Alice");
        expect(predicate({ name: "Alice" })).toBe(false);
      });
    });

    describe("gt", () => {
      it("returns true when field is greater", () => {
        const predicate = jsFilter.gt("age", 18);
        expect(predicate({ age: 25 })).toBe(true);
      });

      it("returns false when field is equal", () => {
        const predicate = jsFilter.gt("age", 18);
        expect(predicate({ age: 18 })).toBe(false);
      });

      it("returns false when field is less", () => {
        const predicate = jsFilter.gt("age", 18);
        expect(predicate({ age: 10 })).toBe(false);
      });
    });

    describe("ge", () => {
      it("returns true when field is greater", () => {
        const predicate = jsFilter.ge("age", 18);
        expect(predicate({ age: 25 })).toBe(true);
      });

      it("returns true when field is equal", () => {
        const predicate = jsFilter.ge("age", 18);
        expect(predicate({ age: 18 })).toBe(true);
      });

      it("returns false when field is less", () => {
        const predicate = jsFilter.ge("age", 18);
        expect(predicate({ age: 10 })).toBe(false);
      });
    });

    describe("lt", () => {
      it("returns true when field is less", () => {
        const predicate = jsFilter.lt("age", 18);
        expect(predicate({ age: 10 })).toBe(true);
      });

      it("returns false when field is equal", () => {
        const predicate = jsFilter.lt("age", 18);
        expect(predicate({ age: 18 })).toBe(false);
      });

      it("returns false when field is greater", () => {
        const predicate = jsFilter.lt("age", 18);
        expect(predicate({ age: 25 })).toBe(false);
      });
    });

    describe("le", () => {
      it("returns true when field is less", () => {
        const predicate = jsFilter.le("age", 18);
        expect(predicate({ age: 10 })).toBe(true);
      });

      it("returns true when field is equal", () => {
        const predicate = jsFilter.le("age", 18);
        expect(predicate({ age: 18 })).toBe(true);
      });

      it("returns false when field is greater", () => {
        const predicate = jsFilter.le("age", 18);
        expect(predicate({ age: 25 })).toBe(false);
      });
    });

    describe("contains", () => {
      it("returns true when array contains value", () => {
        const predicate = jsFilter.contains("tags", "javascript");
        expect(predicate({ tags: ["javascript", "python", "go"] })).toBe(true);
      });

      it("returns false when array does not contain value", () => {
        const predicate = jsFilter.contains("tags", "rust");
        expect(predicate({ tags: ["javascript", "python", "go"] })).toBe(false);
      });

      it("returns false when field is not an array", () => {
        const predicate = jsFilter.contains("tags", "javascript");
        expect(predicate({ tags: "javascript" })).toBe(false);
      });

      it("returns false when field is undefined", () => {
        const predicate = jsFilter.contains("tags", "javascript");
        expect(predicate({ other: "field" })).toBe(false);
      });

      it("handles numeric values in array", () => {
        const predicate = jsFilter.contains("numbers", 42);
        expect(predicate({ numbers: [1, 42, 100] })).toBe(true);
        expect(predicate({ numbers: [1, 2, 3] })).toBe(false);
      });
    });

    describe("in", () => {
      it("returns true when value is in array", () => {
        const predicate = jsFilter.in("status", [
          "active",
          "pending",
          "completed",
        ]);
        expect(predicate({ status: "active" })).toBe(true);
      });

      it("returns false when value not in array", () => {
        const predicate = jsFilter.in("status", [
          "active",
          "pending",
          "completed",
        ]);
        expect(predicate({ status: "deleted" })).toBe(false);
      });

      it("rejects a value that isn't an array", () => {
        expect(() =>
          getFilter(jsFilter)({ status: { $in: "active" } }),
        ).toThrow(FilterError);
      });

      it("handles numeric values", () => {
        const predicate = jsFilter.in("age", [18, 21, 25]);
        expect(predicate({ age: 21 })).toBe(true);
        expect(predicate({ age: 30 })).toBe(false);
      });
    });
  });

  describe("logical operators", () => {
    describe("and", () => {
      it("returns true when all conditions match", () => {
        const predicate = jsFilter.and([
          jsFilter.gt("age", 18),
          jsFilter.lt("age", 65),
        ]);
        expect(predicate({ age: 30 })).toBe(true);
      });

      it("returns false when any condition fails", () => {
        const predicate = jsFilter.and([
          jsFilter.gt("age", 18),
          jsFilter.lt("age", 65),
        ]);
        expect(predicate({ age: 70 })).toBe(false);
        expect(predicate({ age: 10 })).toBe(false);
      });

      it("returns true for empty array", () => {
        const predicate = jsFilter.and([]);
        expect(predicate({ any: "value" })).toBe(true);
      });
    });

    describe("or", () => {
      it("returns true when any condition matches", () => {
        const predicate = jsFilter.or([
          jsFilter.eq("status", "active"),
          jsFilter.eq("status", "pending"),
        ]);
        expect(predicate({ status: "active" })).toBe(true);
        expect(predicate({ status: "pending" })).toBe(true);
      });

      it("returns false when no conditions match", () => {
        const predicate = jsFilter.or([
          jsFilter.eq("status", "active"),
          jsFilter.eq("status", "pending"),
        ]);
        expect(predicate({ status: "deleted" })).toBe(false);
      });

      it("returns false for empty array", () => {
        const predicate = jsFilter.or([]);
        expect(predicate({ any: "value" })).toBe(false);
      });
    });

    describe("not", () => {
      it("inverts the result of a filter", () => {
        const predicate = jsFilter.not(jsFilter.eq("active", true));
        expect(predicate({ active: false })).toBe(true);
        expect(predicate({ active: true })).toBe(false);
      });

      it("inverts complex filters", () => {
        const predicate = jsFilter.not(
          jsFilter.and([jsFilter.gt("age", 18), jsFilter.lt("age", 65)]),
        );
        expect(predicate({ age: 30 })).toBe(false);
        expect(predicate({ age: 70 })).toBe(true);
      });
    });
  });

  describe("nested filters", () => {
    it("handles complex nested $and/$or combinations", () => {
      // (age > 18 AND age < 65) OR (status = 'vip')
      const predicate = jsFilter.or([
        jsFilter.and([jsFilter.gt("age", 18), jsFilter.lt("age", 65)]),
        jsFilter.eq("status", "vip"),
      ]);
      expect(predicate({ age: 30, status: "regular" })).toBe(true);
      expect(predicate({ age: 80, status: "vip" })).toBe(true);
      expect(predicate({ age: 80, status: "regular" })).toBe(false);
    });

    it("handles $not with nested conditions", () => {
      // NOT (status = 'deleted' OR status = 'archived')
      const predicate = jsFilter.not(
        jsFilter.or([
          jsFilter.eq("status", "deleted"),
          jsFilter.eq("status", "archived"),
        ]),
      );
      expect(predicate({ status: "active" })).toBe(true);
      expect(predicate({ status: "deleted" })).toBe(false);
      expect(predicate({ status: "archived" })).toBe(false);
    });
  });
});

describe("getFilter", () => {
  const parseFilter = getFilter(jsFilter);

  it("parses simple equality filter", () => {
    const predicate = parseFilter({ name: "Alice" });
    expect(predicate({ name: "Alice" })).toBe(true);
    expect(predicate({ name: "Bob" })).toBe(false);
  });

  it("parses filter with $eq operator", () => {
    const predicate = parseFilter({ name: { $eq: "Alice" } });
    expect(predicate({ name: "Alice" })).toBe(true);
    expect(predicate({ name: "Bob" })).toBe(false);
  });

  it("parses filter with comparison operators", () => {
    const predicate = parseFilter({
      age: { $gt: 18, $lt: 65 },
    });
    expect(predicate({ age: 30 })).toBe(true);
    expect(predicate({ age: 10 })).toBe(false);
    expect(predicate({ age: 70 })).toBe(false);
  });

  it("parses filter with $and", () => {
    const predicate = parseFilter({
      $and: [{ age: { $gt: 18 } }, { status: "active" }],
    });
    expect(predicate({ age: 25, status: "active" })).toBe(true);
    expect(predicate({ age: 25, status: "inactive" })).toBe(false);
    expect(predicate({ age: 10, status: "active" })).toBe(false);
  });

  it("parses filter with $or", () => {
    const predicate = parseFilter({
      $or: [{ status: "active" }, { status: "pending" }],
    });
    expect(predicate({ status: "active" })).toBe(true);
    expect(predicate({ status: "pending" })).toBe(true);
    expect(predicate({ status: "deleted" })).toBe(false);
  });

  it("parses filter with $not", () => {
    const predicate = parseFilter({
      $not: { status: "deleted" },
    });
    expect(predicate({ status: "active" })).toBe(true);
    expect(predicate({ status: "deleted" })).toBe(false);
  });

  it("parses filter with $contains", () => {
    const predicate = parseFilter({
      tags: { $contains: "featured" },
    });
    expect(predicate({ tags: ["featured", "new"] })).toBe(true);
    expect(predicate({ tags: ["old"] })).toBe(false);
  });

  it("parses filter with $in", () => {
    const predicate = parseFilter({
      status: { $in: ["active", "pending"] },
    });
    expect(predicate({ status: "active" })).toBe(true);
    expect(predicate({ status: "deleted" })).toBe(false);
  });

  it("combines multiple fields with AND", () => {
    const predicate = parseFilter({
      name: "Alice",
      age: { $gt: 18 },
      status: "active",
    });
    expect(predicate({ name: "Alice", age: 25, status: "active" })).toBe(true);
    expect(predicate({ name: "Bob", age: 25, status: "active" })).toBe(false);
    expect(predicate({ name: "Alice", age: 10, status: "active" })).toBe(false);
  });

  it("handles complex nested filters", () => {
    const predicate = parseFilter({
      $or: [{ height: { $gt: 80 } }, { weight: { $gt: 10 } }],
      age: { $lt: 12 },
    });
    expect(predicate({ height: 100, weight: 5, age: 10 })).toBe(true);
    expect(predicate({ height: 50, weight: 15, age: 10 })).toBe(true);
    expect(predicate({ height: 100, weight: 5, age: 15 })).toBe(false);
  });
});

describe("setIds", () => {
  it("replaces $user with actual userId", () => {
    const filter = { userId: "$user" };
    const result = setIds(filter, "user-123");
    expect(result).toEqual({ userId: "user-123" });
  });

  it("replaces $teams with team IDs array", () => {
    const filter = { teamId: { $in: "$teams" } };
    const result = setIds(filter, "user-123", ["team-1", "team-2"]);
    expect(result).toEqual({ teamId: { $in: ["team-1", "team-2"] } });
  });

  it("replaces $groups with group IDs array", () => {
    const filter = { groupId: { $in: "$groups" } };
    const result = setIds(filter, "user-123", [], ["group-1", "group-2"]);
    expect(result).toEqual({ groupId: { $in: ["group-1", "group-2"] } });
  });

  it("replaces $purchases with purchase IDs array", () => {
    const filter = { purchaseId: { $in: "$purchases" } };
    const result = setIds(
      filter,
      "user-123",
      [],
      [],
      ["purchase-1", "purchase-2"],
    );
    expect(result).toEqual({
      purchaseId: { $in: ["purchase-1", "purchase-2"] },
    });
  });

  it("handles nested objects correctly", () => {
    const filter = {
      $or: [{ ownerId: "$user" }, { teamIds: { $contains: "$user" } }],
    };
    const result = setIds(filter, "user-123");
    expect(result).toEqual({
      $or: [{ ownerId: "user-123" }, { teamIds: { $contains: "user-123" } }],
    });
  });

  it("handles arrays containing patterns", () => {
    const filter = {
      $and: [{ userId: "$user" }, { teamId: { $in: "$teams" } }],
    };
    const result = setIds(filter, "user-123", ["team-1", "team-2"]);
    expect(result).toEqual({
      $and: [{ userId: "user-123" }, { teamId: { $in: ["team-1", "team-2"] } }],
    });
  });

  it("returns original filter when no patterns present", () => {
    const filter = { status: "active", age: { $gt: 18 } };
    const result = setIds(filter, "user-123");
    expect(result).toEqual({ status: "active", age: { $gt: 18 } });
  });

  it("returns filter unchanged when filter is null", () => {
    const result = setIds(null, "user-123");
    expect(result).toBe(null);
  });

  it("returns filter unchanged when filter is undefined", () => {
    const result = setIds(undefined, "user-123");
    expect(result).toBe(undefined);
  });

  it("handles multiple pattern replacements in same filter", () => {
    const filter = {
      $or: [
        { userId: "$user" },
        { teamId: { $in: "$teams" } },
        { groupId: { $in: "$groups" } },
      ],
    };
    const result = setIds(filter, "user-123", ["team-1"], ["group-1"]);
    expect(result).toEqual({
      $or: [
        { userId: "user-123" },
        { teamId: { $in: ["team-1"] } },
        { groupId: { $in: ["group-1"] } },
      ],
    });
  });
});

describe("setCurrentTime", () => {
  it("replaces $now with the current time as an ISO string", () => {
    const beforeTime = new Date();
    const doc = { createdAt: "$now" };
    const result = setCurrentTime(doc);
    const afterTime = new Date();

    expect(typeof result.createdAt).toBe("string");
    expect(Date.parse(result.createdAt)).toBeGreaterThanOrEqual(
      beforeTime.getTime(),
    );
    expect(Date.parse(result.createdAt)).toBeLessThanOrEqual(
      afterTime.getTime(),
    );
  });

  it("handles nested $now values", () => {
    const beforeTime = new Date();
    const doc = {
      metadata: {
        timestamps: {
          created: "$now",
        },
      },
    };
    const result = setCurrentTime(doc);
    const afterTime = new Date();

    expect(typeof result.metadata.timestamps.created).toBe("string");
    expect(
      Date.parse(result.metadata.timestamps.created),
    ).toBeGreaterThanOrEqual(beforeTime.getTime());
    expect(Date.parse(result.metadata.timestamps.created)).toBeLessThanOrEqual(
      afterTime.getTime(),
    );
  });

  it("handles $now in arrays", () => {
    const beforeTime = new Date();
    const doc = {
      events: [{ type: "created", timestamp: "$now" }],
    };
    const result = setCurrentTime(doc);
    const afterTime = new Date();

    expect(typeof result.events[0].timestamp).toBe("string");
    expect(Date.parse(result.events[0].timestamp)).toBeGreaterThanOrEqual(
      beforeTime.getTime(),
    );
    expect(Date.parse(result.events[0].timestamp)).toBeLessThanOrEqual(
      afterTime.getTime(),
    );
  });

  it("returns doc unchanged when doc is null", () => {
    const result = setCurrentTime(null);
    expect(result).toBe(null);
  });

  it("returns doc unchanged when doc is undefined", () => {
    const result = setCurrentTime(undefined);
    expect(result).toBe(undefined);
  });

  it("does not modify fields without $now", () => {
    const doc = { name: "test", value: 123 };
    const result = setCurrentTime(doc);
    expect(result).toEqual({ name: "test", value: 123 });
  });
});

describe("matchFilter", () => {
  it("returns true when doc matches filter", () => {
    const doc = { name: "Alice", age: 25, status: "active" };
    const filter = { name: "Alice", status: "active" };
    expect(matchFilter(doc, filter)).toBe(true);
  });

  it("returns false when doc does not match filter", () => {
    const doc = { name: "Bob", age: 25, status: "active" };
    const filter = { name: "Alice" };
    expect(matchFilter(doc, filter)).toBe(false);
  });

  it("returns true when filter is null", () => {
    const doc = { name: "Alice" };
    expect(matchFilter(doc, null)).toBe(true);
  });

  it("returns true when filter is undefined", () => {
    const doc = { name: "Alice" };
    expect(matchFilter(doc, undefined)).toBe(true);
  });

  it("handles complex filters", () => {
    const doc = { age: 30, status: "active" };
    const filter = {
      $and: [{ age: { $gt: 18 } }, { status: { $in: ["active", "pending"] } }],
    };
    expect(matchFilter(doc, filter)).toBe(true);
  });

  it("handles $or filters", () => {
    const doc = { status: "pending" };
    const filter = {
      $or: [{ status: "active" }, { status: "pending" }],
    };
    expect(matchFilter(doc, filter)).toBe(true);
  });
});

describe("mergeFilters", () => {
  it("returns null for empty array", () => {
    const result = mergeFilters([]);
    expect(result).toBe(null);
  });

  it("returns single filter unchanged", () => {
    const filter = { status: "active" };
    const result = mergeFilters([filter]);
    expect(result).toEqual({ status: "active" });
  });

  it("combines multiple filters with $and", () => {
    const filter1 = { status: "active" };
    const filter2 = { age: { $gt: 18 } };
    const result = mergeFilters([filter1, filter2]);
    expect(result).toEqual({
      $and: [{ status: "active" }, { age: { $gt: 18 } }],
    });
  });

  it("filters out null filters", () => {
    const filter1 = { status: "active" };
    const result = mergeFilters([null, filter1, null]);
    expect(result).toEqual({ status: "active" });
  });

  it("filters out undefined filters", () => {
    const filter1 = { status: "active" };
    const result = mergeFilters([undefined, filter1, undefined]);
    expect(result).toEqual({ status: "active" });
  });

  it("returns null when all filters are null/undefined", () => {
    const result = mergeFilters([null, undefined, null]);
    expect(result).toBe(null);
  });

  it("combines multiple valid filters ignoring nulls", () => {
    const filter1 = { status: "active" };
    const filter2 = { age: { $gt: 18 } };
    const result = mergeFilters([null, filter1, undefined, filter2]);
    expect(result).toEqual({
      $and: [{ status: "active" }, { age: { $gt: 18 } }],
    });
  });
});
