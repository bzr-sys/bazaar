import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { create } from "../index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const version = (dir: string) =>
  (
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "..", dir, "package.json"),
        "utf8",
      ),
    ) as { version: string }
  ).version;

it("writes the template, named, with the packages' versions", () => {
  const root = mkdtempSync(join(tmpdir(), "create-app-"));
  dirs.push(root);
  const target = join(root, "My Notes");
  create(target, "My Notes");

  const pkg = JSON.parse(
    readFileSync(join(target, "package.json"), "utf8"),
  ) as {
    name: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  expect(pkg.name).toBe("my-notes");
  expect(pkg.dependencies["@bzr/bazaar"]).toBe(`^${version("sdk")}`);
  expect(pkg.devDependencies["@bzr/vite"]).toBe(`^${version("vite")}`);
  expect(pkg.devDependencies["@bzr/bazaar-cli"]).toBe(`^${version("cli")}`);
  expect(JSON.stringify(pkg)).not.toContain("workspace:");
  expect(readFileSync(join(target, "index.html"), "utf8")).toContain(
    "<title>My Notes</title>",
  );
  expect(readFileSync(join(target, "vite.config.ts"), "utf8")).toContain(
    'name: "My Notes"',
  );
  expect(existsSync(join(target, ".gitignore"))).toBe(true);
  expect(existsSync(join(target, "_gitignore"))).toBe(false);
  expect(existsSync(join(target, ".env.development"))).toBe(true);
  expect(existsSync(join(target, "src/components/NotesList.vue"))).toBe(true);
  // Not the template's own installs or builds
  expect(existsSync(join(target, "node_modules"))).toBe(false);
  expect(existsSync(join(target, "dist"))).toBe(false);
});

it("refuses a folder that isn't empty", () => {
  const root = mkdtempSync(join(tmpdir(), "create-app-"));
  dirs.push(root);
  mkdirSync(join(root, "taken"));
  writeFileSync(join(root, "taken", "x"), "");
  expect(() => create(join(root, "taken"), "taken")).toThrow(
    `${join(root, "taken")} isn't empty`,
  );
});
