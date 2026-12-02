/**
 * Proof the specs bite: each spec's mutants.ts lists bugs it must catch.
 * Applies one at a time, runs that spec, puts the source back. Run from the
 * package whose tests/ holds the specs (server/, or one that imports it):
 * `pnpm spec:mutants [spec…]` (e.g. `db perm`; none: all). Files are
 * named from there. `--changed <base>`: only mutants of files changed since
 * <base> (git), and all of a spec's when its folder or tests/spec/ changed
 * (CI, on PRs). Exits 1 if any mutant survives, or a spec fails unmutated.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** [what breaks, file (from the package), text, replacement] */
export type Mutant = [string, string, string, string];
/** A command that runs a spec: [command, args, directory from the package] */
export type Run = [string, string[], string];

const args = process.argv.slice(2);
const at = args.indexOf("--changed");
const base = at === -1 ? undefined : args.splice(at, 2)[1];
const changed =
  base == null
    ? undefined
    : execFileSync(
        "git",
        ["diff", "--name-only", "--relative", `${base}...HEAD`],
        { encoding: "utf8" },
      )
        .split("\n")
        .filter(Boolean);

const specs =
  args.length > 0
    ? args
    : readdirSync("tests")
        .filter((d) => d.endsWith("-spec"))
        .map((d) => d.slice(0, -"-spec".length));

let survived = 0;
for (const spec of specs) {
  const file = resolve("tests", `${spec}-spec`, "mutants.ts");
  const { mutants, runs } = (await import(pathToFileURL(file).href)) as {
    mutants: Mutant[];
    runs?: Run[];
  };
  const affected =
    changed == null ||
    changed.some(
      (f) => f.startsWith(`tests/${spec}-spec/`) || f.startsWith("tests/spec/"),
    )
      ? mutants
      : mutants.filter(([, file]) => changed.includes(file));
  if (affected.length === 0) continue;

  const run = () => {
    for (const [command, args, cwd] of runs ?? [
      ["npx", ["vitest", "run", `tests/${spec}-spec`], "."],
    ]) {
      execFileSync(command, args, {
        cwd,
        stdio: "ignore",
        env: { ...process.env, SPEC_RUNS: "60" },
      });
    }
  };
  // A spec that fails anyway would catch every mutant
  try {
    run();
  } catch {
    console.log(`FAILED    ${spec}: unmutated`);
    process.exit(1);
  }

  for (const [name, file, text, replacement] of affected) {
    const source = readFileSync(file, "utf8");
    if (source.split(text).length !== 2) {
      throw new Error(`${spec}: ${name}: text not found once in ${file}`);
    }
    writeFileSync(file, source.replace(text, replacement));
    try {
      run();
      survived++;
      console.log(`SURVIVED  ${spec}: ${name}`);
    } catch {
      console.log(`caught    ${spec}: ${name}`);
    } finally {
      writeFileSync(file, source);
    }
  }
}
process.exit(survived > 0 ? 1 : 0);
