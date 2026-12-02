/** API_INVARIANTS.md is what the specs generate (spec/doc.ts) */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { socketRoutes } from "../api-spec/rules.ts";
import { blocks, docPath, render } from "./doc.ts";

describe("API_INVARIANTS.md", () => {
  const doc = readFileSync(docPath, "utf8");

  it("is up to date with the specs: run `pnpm spec:doc` in server/", () => {
    expect(render(doc)).toBe(doc);
  });

  it("has every block and every event the specs have", () => {
    for (const name of Object.keys(blocks)) {
      expect(doc, name).toContain(`<!-- spec:${name} -->`);
    }
    for (const event of Object.keys(socketRoutes)) {
      expect(doc, event).toMatch(new RegExp(`^\\| \`v1:${event}\` \\|`, "m"));
    }
  });
});
