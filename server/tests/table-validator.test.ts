import { describe, it, expect } from "vitest";
import {
  validateColumnDef,
  validateColumnType,
} from "../utils/table-validator.ts";
import type { ColumnDef } from "@bzr/bazaar-types";

describe("validateColumnType", () => {
  it("validates string type", () => {
    expect(validateColumnType("hello", "string")).toBe(true);
    expect(validateColumnType(123, "string")).toBe(false);
    expect(validateColumnType(null, "string")).toBe(true); // null always valid
  });

  it("validates number type", () => {
    expect(validateColumnType(42, "number")).toBe(true);
    expect(validateColumnType(3.14, "number")).toBe(true);
    expect(validateColumnType(NaN, "number")).toBe(false);
    expect(validateColumnType(Infinity, "number")).toBe(false);
    expect(validateColumnType("42", "number")).toBe(false);
  });

  it("validates boolean type", () => {
    expect(validateColumnType(true, "boolean")).toBe(true);
    expect(validateColumnType(false, "boolean")).toBe(true);
    expect(validateColumnType(1, "boolean")).toBe(false);
  });

  it("validates datetime type", () => {
    expect(validateColumnType("2024-01-01T00:00:00Z", "datetime")).toBe(true);
    expect(validateColumnType("not-a-date", "datetime")).toBe(false);
    expect(validateColumnType(123, "datetime")).toBe(false);
  });

  it("validates json type (accepts anything)", () => {
    expect(validateColumnType({ a: 1 }, "json")).toBe(true);
    expect(validateColumnType([1, 2, 3], "json")).toBe(true);
    expect(validateColumnType("hello", "json")).toBe(true);
    expect(validateColumnType(42, "json")).toBe(true);
  });
});

describe("validateColumnDef", () => {
  it("accepts valid column def", () => {
    const result = validateColumnDef({
      name: "title",
      type: "string",
      required: true,
    });
    expect(result.success).toBe(true);
  });

  it("rejects reserved name 'id'", () => {
    const result = validateColumnDef({ name: "id", type: "string" });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("reserved");
  });

  it("rejects invalid type", () => {
    const result = validateColumnDef({
      name: "x",
      type: "invalid" as ColumnDef["type"],
    });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("Invalid column type");
  });

  it("rejects default value that doesn't match type", () => {
    const result = validateColumnDef({
      name: "x",
      type: "number",
      default: "not-a-number",
    });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("Default value");
  });

  it("accepts valid default value", () => {
    const result = validateColumnDef({
      name: "count",
      type: "number",
      default: 0,
    });
    expect(result.success).toBe(true);
  });
});
