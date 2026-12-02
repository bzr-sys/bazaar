/** Each mutant's text is still in its file exactly once (spec/mutants.ts) */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Mutant } from "./mutants.ts";

const specs = readdirSync("tests")
  .filter((d) => d.endsWith("-spec"))
  .map((d) => d.slice(0, -"-spec".length));

describe("spec mutants", () => {
  it.each(specs)("%s: every text occurs once in its file", async (spec) => {
    const { mutants } = (await import(`../${spec}-spec/mutants.ts`)) as {
      mutants: Mutant[];
    };
    const stale = mutants
      .map(([name, file, text]) => {
        const count = readFileSync(file, "utf8").split(text).length - 1;
        return count === 1
          ? ""
          : `${spec}: "${name}": text ${count}× in ${file}`;
      })
      .filter(Boolean);
    expect(stale).toEqual([]);
  });
});
