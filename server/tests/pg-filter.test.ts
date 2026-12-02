import { pgFilter, escKey, jsonbField } from "../db/filter/pg-filter.ts";

describe("escKey", () => {
  it("returns normal keys unchanged", () => {
    expect(escKey("name")).toBe("name");
  });

  it("escapes single quotes by doubling them", () => {
    expect(escKey("it's")).toBe("it''s");
  });

  it("escapes multiple single quotes", () => {
    expect(escKey("a'b'c")).toBe("a''b''c");
  });

  it("leaves double quotes unchanged", () => {
    expect(escKey('a"b')).toBe('a"b');
  });
});

describe("jsonbField", () => {
  it("reads a top-level field", () => {
    expect(jsonbField("name")).toEqual({
      json: "(data->'name')",
      text: "(data->>'name')",
    });
  });

  it("reads nested fields and array elements by path", () => {
    expect(jsonbField("a.b[0]").json).toBe(`(data#>'{"a","b","0"}')`);
  });

  it("escapes quotes in keys", () => {
    expect(jsonbField("it's").text).toBe("(data->>'it''s')");
    expect(jsonbField(`a.b"'c`).json).toBe(`(data#>'{"a","b\\"''c"}')`);
  });
});

// Behavior is tested against Postgres in filter-equivalence.test.ts
describe("pgFilter", () => {
  it("compares values as jsonb, so types must match", () => {
    expect(pgFilter.eq("age", 25)).toEqual({
      sql: "(data->'age') = ?::jsonb",
      params: ["25"],
    });
    expect(pgFilter.eq("age", "25").params).toEqual(['"25"']);
  });

  it("matches null to null and missing fields", () => {
    expect(pgFilter.eq("name", null).sql).toBe("(data->>'name') IS NULL");
  });

  it("keeps a missing field unmatched under NOT", () => {
    expect(pgFilter.ne("name", "Alice").sql).toBe(
      "(NOT COALESCE((data->'name') = ?::jsonb, FALSE))",
    );
  });

  it("returns constants for empty and/or", () => {
    expect(pgFilter.and([]).sql).toBe("TRUE");
    expect(pgFilter.or([]).sql).toBe("FALSE");
    expect(pgFilter.in("x", []).sql).toBe("FALSE");
  });
});
