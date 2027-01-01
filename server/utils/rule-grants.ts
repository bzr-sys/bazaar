/**
 * Grants from an app's rules (`permissions:apply`). Each carries
 * `source: "rules"` and an ID made from what it grants, so applying the same
 * rules twice, or from two tabs at once, writes each grant once.
 */
import { createHash } from "node:crypto";
import type {
  FilterObject,
  GranteeType,
  PermissionType,
} from "@bzr/bazaar-types";
import type { PermissionRecord } from "../types/db-records.ts";
import { reservedCollectionName } from "../db/names.ts";

export const rulesSource = "rules";

/** A grant as the rules name it: a permission without its ID */
export interface GrantShape {
  collectionName?: string;
  tableName?: string;
  granteeType: GranteeType;
  granteeId?: string;
  types: PermissionType[];
  filter?: FilterObject;
}

/** Same keys in any order, same JSON */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v != null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, canonical(o[k])]),
    );
  }
  return v;
}

/** What a grant does. Equal keys, equal grants */
export function grantKey(g: GrantShape): string {
  return JSON.stringify(
    canonical([
      g.collectionName ?? null,
      g.tableName ?? null,
      g.granteeType,
      g.granteeId ?? null,
      [...new Set(g.types)].sort(),
      g.filter ?? {},
    ]),
  );
}

export function ruleGrantId(g: GrantShape): string {
  const hash = createHash("sha256").update(grantKey(g)).digest("hex");
  return `rules-${hash.slice(0, 32)}`;
}

export interface RulesDiff {
  /** Rule grants to add */
  create: PermissionRecord[];
  /** Rule grants no longer in the rules, copies of rule grants, retired ones */
  delete: PermissionRecord[];
  /** Collections to create */
  collections: string[];
}

/**
 * What to change so the named collections hold exactly the rules' grants.
 * `existing`: the grants of the named and retired collections. Grants without
 * `source: "rules"` stay, unless they are a copy of a rule grant (it takes
 * their place) or retired.
 */
export function diffRules(
  rules: { collections: Record<string, GrantShape[]>; retire: GrantShape[] },
  existing: PermissionRecord[],
  existingCollections: string[],
): RulesDiff {
  const wanted = new Map<string, PermissionRecord>();
  for (const [collectionName, grants] of Object.entries(rules.collections)) {
    for (const g of grants) {
      const grant: GrantShape = {
        collectionName,
        granteeType: g.granteeType,
        types: [...new Set(g.types)].sort(),
        filter: g.filter ?? {},
      };
      if (g.granteeId != null) grant.granteeId = g.granteeId;
      const id = ruleGrantId(grant);
      wanted.set(id, { id, ...grant, source: rulesSource } as PermissionRecord);
    }
  }
  const wantedKeys = new Set([...wanted.values()].map(grantKey));
  const retiredKeys = new Set(rules.retire.map(grantKey));
  const have = new Set(existing.map((p) => p.id));

  return {
    create: [...wanted.values()].filter((p) => !have.has(p.id)),
    delete: existing.filter((p) =>
      p.source === rulesSource
        ? p.collectionName != null &&
          Object.hasOwn(rules.collections, p.collectionName) &&
          !wanted.has(p.id)
        : wantedKeys.has(grantKey(p as GrantShape)) ||
          retiredKeys.has(grantKey(p as GrantShape)),
    ),
    collections: Object.keys(rules.collections).filter(
      (name) =>
        !reservedCollectionName(name) && !existingCollections.includes(name),
    ),
  };
}
