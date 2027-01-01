#!/usr/bin/env node
// npm create @bzr/app [dir]: copies template/ to dir, named after it
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** The Bazaar packages the template uses, at the versions this one came with */
const PACKAGES = {
  "@bzr/bazaar": "sdk",
  "@bzr/vite": "vite",
  "@bzr/bazaar-cli": "cli",
};

/** Versions of PACKAGES: published, from versions.json; in the repo, from its packages */
function versions() {
  const file = join(here, "versions.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  /** @type {Record<string, string>} */
  const found = {};
  for (const [name, dir] of Object.entries(PACKAGES)) {
    found[name] = JSON.parse(
      readFileSync(join(here, "..", dir, "package.json"), "utf8"),
    ).version;
  }
  return found;
}

/**
 * Writes the app to `target`: template/, `name` as the package's and app's
 * name, `workspace:^` as the packages' versions
 * @param {string} target
 * @param {string} name
 */
export function create(target, name) {
  if (existsSync(target) && readdirSync(target).length > 0) {
    throw new Error(`${target} isn't empty`);
  }
  const template = join(here, "template");
  cpSync(template, target, {
    recursive: true,
    filter: (src) => !/[/\\](node_modules|dist)$/.test(src),
  });
  renameSync(join(target, "_gitignore"), join(target, ".gitignore"));
  const pkgPath = join(target, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.name =
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "bzr-app";
  const v = versions();
  for (const deps of [pkg.dependencies, pkg.devDependencies]) {
    for (const dep of Object.keys(deps)) {
      if (deps[dep].startsWith("workspace:")) deps[dep] = `^${v[dep]}`;
    }
  }
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  for (const file of ["index.html", "vite.config.ts"]) {
    const path = join(target, file);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replaceAll("Bazaar App", name),
    );
  }
}

const arg = process.argv[2];
if (
  process.argv[1] != null &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (arg === "--write-versions") {
    // prepack: pin the versions the published template asks for
    writeFileSync(
      join(here, "versions.json"),
      JSON.stringify(versions(), null, 2) + "\n",
    );
  } else {
    const dir = arg ?? "bzr-app";
    const target = resolve(dir);
    try {
      create(target, basename(target));
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
    console.log(`Created ${dir}. Next:

  cd ${dir}
  npm install
  npm run dev          # on the mock Bazaar on your machine

Then, on your Bazaar account:

  npx bzr login
  npm run setup        # a dev and a prod app, in bazaar.json
  npm run deploy       # build, serve at the prod app's address
`);
  }
}
