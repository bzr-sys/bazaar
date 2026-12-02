import { describe, it, expect } from "vitest";
import { ErrorTypes as ServerErrorTypes } from "../../../server/errors/api.ts";
import { ErrorTypes } from "../../src/index";

describe("ErrorTypes", () => {
  it("has every type the server answers with", () => {
    for (const [name, type] of Object.entries(ServerErrorTypes)) {
      expect(ErrorTypes[name as keyof typeof ErrorTypes], name).toBe(type);
    }
  });
});
