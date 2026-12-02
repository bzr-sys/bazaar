/** Every file the package exports exists: a moved file leaves no dead entry */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(readFileSync(dir + "package.json", "utf8")) as {
  exports: Record<string, string>;
};

it("exports only files that exist", () => {
  const missing = Object.entries(pkg.exports)
    .filter(([, target]) => !target.includes("*"))
    .filter(([, target]) => !existsSync(dir + target))
    .map(([name, target]) => `${name} -> ${target}`);
  expect(missing).toEqual([]);
});
