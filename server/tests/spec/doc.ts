/**
 * API_INVARIANTS.md from the specs: each event row's permission column
 * from `socketRoutes`, and each `<!-- spec:<block> -->` … `<!-- /spec -->`
 * block from its rules. `pnpm spec:doc` (in server/) writes it; doc.test.ts
 * fails while the file differs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { Dims, Rule } from "./decide.ts";
import * as perm from "../perm-spec/rules.ts";
import * as api from "../api-spec/rules.ts";
import * as db from "../db-spec/rules.ts";

export const docPath = new URL("../../../API_INVARIANTS.md", import.meta.url);

export const code = (s: string) => `\`${s}\``;
export const list = (xs: readonly string[]) => xs.map(code).join(", ");

/** A decision table: each rule's sentence, the values it holds for, its outcome */
export function table<D extends Dims, T>(
  dims: D,
  rules: readonly Rule<D, T>[],
  outcome: (then: T) => string,
): string {
  const used = Object.keys(dims).filter((d) => rules.some((r) => d in r.when));
  const head = ["Rule", ...used, "Outcome"];
  const rows = rules.map((r) => [
    r.text,
    ...used.map((d) => {
      const values = r.when[d] as readonly string[] | undefined;
      return values == null ? "any" : values.join(", ");
    }),
    outcome(r.then),
  ]);
  return [head, head.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");
}

const orgView = (v: perm.OrgView) =>
  `${list(v.org)}; team ${Object.entries(v.team)
    .map(([k, seen]) => `${k}: ${seen}`)
    .join(", ")}`;

export const refusal = (r: { error: string; message: string }) =>
  `${code(r.error)}: ${r.message.replace(/<(\w+)>/g, "{$1}")}`;

/** The generated blocks, by name */
export const blocks: Record<string, () => string> = {
  "perm-access": () =>
    [
      "Access to an app DB (`perm-spec`). Owner: as the caller sees it (`none`/`empty`: no `ownerId`); grants: those that apply (next table).",
      "",
      table(perm.accessDims, perm.accessRules, (t) =>
        "ok" in t ? `${t.ok} access` : refusal(t),
      ),
    ].join("\n"),
  "perm-grants": () =>
    [
      "When a grant applies. Grantee `orgOtherTeam`: an org the caller is in only by another of its teams.",
      "",
      table(perm.grantDims, perm.grantRules, (t) =>
        t ? "applies" : "doesn't apply",
      ),
      "",
      "Tokens in a grant's filter:",
      "",
      ...Object.entries(perm.tokens).map(([k, v]) => `- ${code(k)}: ${v}`),
    ].join("\n"),
  "perm-defaults": () =>
    [
      "A new DB's grants (`<owner>`: its owner):",
      "",
      "| Collection | Grantee | Types | Filter |",
      "|---|---|---|---|",
      ...perm.defaultGrants.map(
        (g) =>
          `| ${code(g.collectionName)} | ${g.granteeType}${"granteeId" in g ? ` ${code(g.granteeId)}` : ""} | ${g.types.join(", ")} | ${code(JSON.stringify(g.filter))} |`,
      ),
    ].join("\n"),
  "perm-shown": () =>
    [
      "What clients see (`perm-spec`, `api-spec`). An org, by viewer (`owner`: in its `admins`; `primaryTeam`: how they stand with its primary team, `unknown`: it has none). Team lists: `all`, the viewer's `own` entry, or `none`:",
      "",
      table(perm.orgViewerDims, perm.orgRules, orgView),
      "",
      `To owners, \`GET /organizations\` (one org, or yours) adds ${list(perm.orgPool)}: used bytes before the org's storage is measured are 0, a limit is null without one.`,
      "",
      "An org, to an app (`organizations:get`; `organizations:list` with its primary team):",
      "",
      table(perm.orgViewerDims, perm.appOrgRules, orgView),
      "",
      "Another user (`self`: the viewer; `connected`: a connected contact of the viewer):",
      "",
      table(perm.userViewerDims, perm.userRules, list),
      "",
      `Your own record: ${list(perm.ownUserFields)}; \`/users\` adds ${list(perm.ownUserPool)}.`,
      "",
      `Never: ${list(perm.secretFields)}.`,
    ].join("\n"),
  "team-routes": () =>
    [
      `${api.rules.team} (\`api-spec\`). Callers: \`owner\` is a user team's user or an org team's org admin, not in the team.`,
      "",
      table(api.teamDims, api.teamRules, (t) =>
        "ok" in t ? "ok" : `${code(String(t.status))} ${t.message}`,
      ),
    ].join("\n"),
  "db-behavior": () =>
    [
      "On every backend (`db-spec`):",
      "",
      ...(
        [
          "order",
          "range",
          "many",
          "missing",
          "insert",
          "update",
          "row",
          "query",
          "schema",
          "subscribe",
          "replay",
        ] as const
      ).map((k) => `- ${db.rules[k]}`),
      "",
      `Types sort: ${db.typeOrder.join(", ")}. Column types take:`,
      "",
      "| Type | Values | Operators |",
      "|---|---|---|",
      ...Object.entries(db.columnValues).map(
        ([t, v]) =>
          `| ${code(t)} | ${v} | ${list(db.columnOps[t as keyof typeof db.columnOps])} |`,
      ),
    ].join("\n"),
};

/** An event's permission, as the doc's tables write it */
function permission([type, target]: [string, api.Target]): string {
  return target === "collection" || target === "table"
    ? code(type)
    : `${code(target)} ${type}`;
}

/** The doc with its generated parts as the specs say */
export function render(md: string): string {
  const rows = md.replace(
    /^\| `v1:([\w:]+)` \|(.*)\| [^|]* \|$/gm,
    (row, event: string, middle: string) => {
      const route = api.socketRoutes[event];
      return route == null
        ? row
        : `| \`v1:${event}\` |${middle}| ${permission(route)} |`;
    },
  );
  return renderBlocks(rows, blocks);
}

/** `md` with each `<!-- spec:<name> -->` block made by `made[name]` */
export function renderBlocks(
  md: string,
  made: Record<string, () => string>,
): string {
  return md.replace(
    /<!-- spec:([\w-]+) -->\n[\s\S]*?<!-- \/spec -->/g,
    (block, name: string) => {
      const make = made[name];
      if (make == null) throw new Error(`No spec block ${name}`);
      return `<!-- spec:${name} -->\n${make()}\n<!-- /spec -->`;
    },
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(docPath, render(readFileSync(docPath, "utf8")));
}
