#!/usr/bin/env node
/* global process, console, fetch */
// Release-age gate check. Fails when the gate setting is missing, or when the
// lockfile holds a registry version published less than the gate ago.
// pnpm: `minimumReleaseAge` (minutes) in pnpm-workspace.yaml, excludes from
// `minimumReleaseAgeExclude`. npm: `min-release-age` (days) in .npmrc.
// The installers only gate new resolutions; this also covers lockfiles.
// Usage: node scripts/check-release-age.mjs [dir]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? ".";
const read = (f) =>
  existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null;
const fail = (msg) => {
  console.error(`release-age: ${msg}`);
  process.exit(1);
};

const ws = read("pnpm-workspace.yaml");
const npmrc = read(".npmrc");
let minutes,
  excludes = [],
  lockfile;
if (read("pnpm-lock.yaml") !== null) {
  lockfile = "pnpm-lock.yaml";
  const m = ws?.match(/^minimumReleaseAge:\s*(\d+)/m);
  if (!m) fail("pnpm-workspace.yaml needs `minimumReleaseAge: 10080`");
  minutes = Number(m[1]);
  const ex = ws.match(/^minimumReleaseAgeExclude:\n((?:\s+(?:-.*|#.*)\n?)+)/m);
  if (ex)
    excludes = [...ex[1].matchAll(/^\s+-\s*['"]?([^'"#\s]+)/gm)].map(
      (x) => x[1],
    );
} else if (read("package-lock.json") !== null) {
  lockfile = "package-lock.json";
  const m = npmrc?.match(/^min-release-age\s*=\s*(\d+)/m);
  if (!m) fail(".npmrc needs `min-release-age=7`");
  minutes = Number(m[1]) * 1440;
} else fail(`no pnpm-lock.yaml or package-lock.json in ${dir}`);
if (minutes < 10080)
  fail(`gate is ${minutes} minutes, needs at least 10080 (7 days)`);

const entries = (text) => {
  const out = new Set();
  if (!text) return out;
  if (lockfile === "pnpm-lock.yaml") {
    const pkgs = text.split(/^packages:\n/m)[1]?.split(/^\S/m)[0] ?? "";
    for (const m of pkgs.matchAll(
      /^ {2}'?((?:@[^/@\s]+\/)?[^@'\s]+)@(\d[^'():\s]*)'?:/gm,
    ))
      out.add(`${m[1]}@${m[2]}`);
  } else {
    for (const [path, p] of Object.entries(JSON.parse(text).packages ?? {})) {
      if (
        !path ||
        p.link ||
        !p.version ||
        !p.resolved?.startsWith("https://registry.npmjs.org/")
      )
        continue;
      out.add(`${path.split("node_modules/").pop()}@${p.version}`);
    }
  }
  return out;
};

const todo = entries(read(lockfile));
const ours = (name) => name.startsWith("@bzr/"); // our own packages install the day they're published
const excluded = (e, name) =>
  ours(name) || excludes.some((x) => x === name || x === e);
const list = [...todo]
  .map((e) => [e, e.slice(0, e.lastIndexOf("@"))])
  .filter(([e, name]) => !excluded(e, name));

const cutoff = Date.now() - minutes * 60_000;
const tooNew = [];
const queue = [...list];
await Promise.all(
  Array.from({ length: 16 }, async () => {
    for (let item; (item = queue.shift());) {
      const [e, name] = item;
      const res = await fetch(
        `https://registry.npmjs.org/${name.replace("/", "%2f")}`,
      );
      if (!res.ok) fail(`${name}: registry answered ${res.status}`);
      const published = (await res.json()).time?.[e.slice(name.length + 1)];
      if (!published) fail(`${e}: no publish time in registry`);
      if (Date.parse(published) > cutoff)
        tooNew.push(`${e} (${published.slice(0, 10)})`);
    }
  }),
);
if (tooNew.length)
  fail(
    `younger than ${minutes / 1440} days in ${lockfile}:\n  ${tooNew.sort().join("\n  ")}`,
  );
console.log(
  `release-age: ${list.length} versions checked in ${join(dir, lockfile)}, all at least ${minutes / 1440} days old`,
);
