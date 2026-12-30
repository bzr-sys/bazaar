/**
 * The mock's config file (`-c bazaar.mock.json`): users and orgs made at
 * start with their limits, products and purchases. Users and orgs not in it
 * have no limits, apart from orgs made while the mock runs (`newOrgs`).
 */
import { readFileSync } from "node:fs";
import Joi from "joi";
import { uuidv4 } from "uuidv7";
import type { BazaarStores } from "@bzr/bazaar-server/bazaar/stores.ts";
import { noLimits, type Limits } from "@bzr/bazaar-server/limits/hooks.ts";
import { ok } from "@bzr/bazaar-server/types/result.ts";
import { createUser } from "@bzr/bazaar-server/utils/users.ts";
import { claimHandle } from "@bzr/bazaar-server/utils/handles.ts";
import { handleValidation } from "@bzr/bazaar-server/controllers/login.ts";
import { isReservedHandle } from "@bzr/bazaar-server/utils/reserved-handles.ts";
import type { MockArgs } from "./run.ts";
import { ownerId } from "./run.ts";
import { buy } from "./market.ts";

export interface FileLimits {
  /** Bytes in their own DBs and files, and in their apps' */
  storageBytes?: number;
  apiCallsPerMonth?: number;
  /** false: the email API refuses them */
  email?: boolean;
}

interface MockFile {
  users?: Record<string, FileLimits & { handle?: string; name?: string }>;
  /** By handle. Admins and members by email, each in "users" */
  orgs?: Record<
    string,
    {
      name?: string;
      admins: string[];
      members?: string[];
      storageBytes?: number;
    }
  >;
  /** Limits of orgs made while the mock runs. Default: none */
  newOrgs?: { storageBytes?: number };
  products?: {
    id: string;
    name: string;
    costInCents: number;
    repeatInterval: string;
    description?: string;
    group?: string;
    /** Email of the seller. Default: the app owner */
    seller?: string;
  }[];
  purchases?: { user: string; product: string; canceled?: boolean }[];
}

const bytes = Joi.number().integer().min(0);
const schema = Joi.object({
  users: Joi.object().pattern(
    Joi.string().email(),
    Joi.object({
      handle: handleValidation,
      name: Joi.string(),
      storageBytes: bytes,
      apiCallsPerMonth: bytes,
      email: Joi.boolean(),
    }),
  ),
  orgs: Joi.object().pattern(
    handleValidation,
    Joi.object({
      name: Joi.string(),
      admins: Joi.array().items(Joi.string().email()).min(1).required(),
      members: Joi.array().items(Joi.string().email()),
      storageBytes: bytes,
    }),
  ),
  newOrgs: Joi.object({ storageBytes: bytes }),
  products: Joi.array().items(
    Joi.object({
      id: Joi.string().required(),
      name: Joi.string().min(3).required(),
      costInCents: Joi.number().integer().min(100).required(),
      repeatInterval: Joi.string()
        .valid("never", "day", "week", "month", "year")
        .required(),
      description: Joi.string().allow(""),
      group: Joi.string().allow(""),
      seller: Joi.string().email(),
    }),
  ),
  purchases: Joi.array().items(
    Joi.object({
      user: Joi.string().email().required(),
      product: Joi.string().required(),
      canceled: Joi.boolean(),
    }),
  ),
});

function fail(message: string): never {
  console.error(`Mock config: ${message}`);
  process.exit(1);
}

export function readMockFile(path: string): MockFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(`cannot read ${path}: ${(e as Error).message}`);
  }
  const { value, error } = schema.validate(raw);
  if (error) fail(error.message);
  return value as MockFile;
}

/** A free handle from the email's name: 4–15 of a–z and 0–9 */
async function claimFrom(
  stores: BazaarStores,
  userId: string,
  email: string,
  wanted?: string,
): Promise<string> {
  const base = (email.split("@")[0] ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 11)
    .padEnd(4, "0");
  const tries =
    wanted != null
      ? [wanted]
      : [base, `${base}1`, `${base}2`].filter((h) => !isReservedHandle(h));
  for (const handle of tries) {
    const claimed = await claimHandle(stores, handle, userId, "user");
    if (claimed.success && claimed.value) return handle;
  }
  fail(`no free handle for ${email}${wanted != null ? `: ${wanted}` : ""}`);
}

/** Makes the file's users, orgs, products and purchases; limits by user or org ID */
export async function seed(
  stores: BazaarStores,
  file: MockFile,
  args: MockArgs,
): Promise<Map<string, FileLimits>> {
  const ids = new Map<string, string>([[args.ownerEmail, ownerId]]);
  const limits = new Map<string, FileLimits>();
  for (const [email, user] of Object.entries(file.users ?? {})) {
    const { handle, name, ...userLimits } = user;
    let id = ids.get(email);
    if (id == null) {
      const created = await createUser(stores, {
        email,
        emailVerified: true,
      });
      if (!created.success) fail(`${email}: ${created.error.message}`);
      id = created.value.id;
      const claimed = await claimFrom(stores, id, email, handle);
      await stores.users.update({
        id,
        handle: claimed,
        name: name ?? claimed,
      });
      ids.set(email, id);
    }
    limits.set(id, userLimits);
  }
  const idOf = (email: string) => {
    const id = ids.get(email);
    if (id == null) fail(`${email} is not in "users"`);
    return id;
  };

  // As the dashboard creates them: the org's ID is its primary team's
  for (const [handle, org] of Object.entries(file.orgs ?? {})) {
    const orgId = uuidv4();
    const claimed = await claimHandle(stores, handle, orgId, "org");
    if (!claimed.success || !claimed.value)
      fail(`org handle ${handle} is taken`);
    const admins = org.admins.map(idOf);
    const now = new Date();
    const team = await stores.teams.insert({
      id: orgId,
      name: "Entire org",
      ownerType: "org",
      ownerId: orgId,
      primary: true,
      createdAt: now,
      admins,
      members: (org.members ?? []).map(idOf),
      requests: [],
      invites: [],
    });
    if (!team.success) fail(`org ${handle}: ${team.error.message}`);
    const inserted = await stores.orgs.insert({
      id: orgId,
      handle,
      name: org.name ?? handle,
      createdAt: now,
      admins,
    });
    if (!inserted.success) fail(`org ${handle}: ${inserted.error.message}`);
    limits.set(orgId, { storageBytes: org.storageBytes });
  }

  for (const p of file.products ?? []) {
    const inserted = await stores.products.insert({
      id: p.id,
      sellerId: p.seller != null ? idOf(p.seller) : ownerId,
      appId: args.appId,
      name: p.name,
      costInCents: p.costInCents,
      currency: "usd",
      repeatInterval: p.repeatInterval as never,
      description: p.description ?? "",
      group: p.group ?? "",
      active: true,
    });
    if (!inserted.success) fail(`product ${p.id}: ${inserted.error.message}`);
  }
  for (const p of file.purchases ?? []) {
    const product = await stores.products.getById(p.product);
    const bought = await buy(
      stores,
      idOf(p.user),
      product.success ? product.value : null,
      p.canceled,
    );
    if ("message" in bought) {
      fail(`purchase of ${p.product} by ${p.user}: ${bought.message}`);
    }
  }
  return limits;
}

/** No limits, apart from the file's users' and orgs', and `newOrgs` */
export function fileLimits(
  limits: Map<string, FileLimits>,
  newOrgs: MockFile["newOrgs"] = {},
): Limits {
  const storage = (owner: { id: string }, org: boolean) =>
    (limits.get(owner.id) ?? (org ? newOrgs : {})).storageBytes ?? Infinity;
  return {
    ...noLimits,
    storageLimit: (owner, _kind, org) => storage(owner, org),
    appStoragePool: async (_stores, owner) => {
      const bytes = storage(owner, !("email" in owner));
      return { db: bytes, blob: bytes };
    },
    apiCallLimit: async (_stores, user) =>
      ok(limits.get(user.id)?.apiCallsPerMonth ?? Infinity),
    mayEmail: async (_stores, user) => limits.get(user.id)?.email !== false,
  };
}
