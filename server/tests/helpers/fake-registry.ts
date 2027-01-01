/**
 * A registry for tests (peer/registry.ts): takes `register` with one of
 * `codes`, answers `servers.get` from `servers` (or `view`, per caller),
 * keeps the users servers list (`users`), and tells a server that another
 * was removed.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import Joi from "joi";
import {
  issuerKeys,
  jwks,
  jwksPath,
  serverKey,
  type ServerKey,
} from "../../oauth2/signed.ts";
import { sendCall, takeCalls } from "../../node/calls.ts";
import { registryApi } from "../../peer/registry.ts";
import { peerApi } from "../../peer/peer.ts";
import { unwrap } from "../../types/result.ts";

export interface Listed {
  active: boolean;
  tier: "backend" | "node";
}

export interface User {
  id: string;
  handle: string;
  emailHash?: string;
  home: string;
}

export interface FakeRegistry {
  url: string;
  key: ServerKey;
  /** The servers in it, by URL */
  servers: Map<string, Listed>;
  /** Unused one-time codes */
  codes: Set<string>;
  /** What `caller` is told about `url` (default: `servers`) */
  view?: (caller: string, url: string) => Listed | undefined;
  /** The users servers listed, by ID */
  users: Map<string, User>;
  /** Down: answers 503 to `servers.get` */
  down?: boolean;
  /** What `users.find` was asked for */
  finds: object[];
  /** How many `servers.get` it answered */
  asked: number;
  /** Tell `at` that `url` left */
  remove(at: string, url: string): ReturnType<typeof sendCall>;
  close(): void;
}

export async function fakeRegistry(): Promise<FakeRegistry> {
  const key = unwrap(serverKey());
  const app = express();
  const router = express.Router();
  router.use(express.json());
  const self = () => registry.url;
  const take = takeCalls(
    router,
    {
      publicUrl: self,
      issuerKeys: issuerKeys(() => ({ iss: self(), key })),
    },
    registryApi,
  );
  take<{ code: string }>(
    "register",
    Joi.object({ code: Joi.string().required() }),
    async () => true,
    async (caller, { code }) => {
      if (!registry.codes.delete(code)) {
        return { status: 403, body: { error: "No such code" } };
      }
      registry.servers.set(caller, { active: true, tier: "backend" });
      return { status: 200, body: {} };
    },
  );
  take<{ url: string }>(
    "servers.get",
    Joi.object({ url: Joi.string().required() }),
    async (caller) => registry.servers.has(caller),
    async (caller, { url }) => {
      if (registry.down === true) {
        return { status: 503, body: { error: "Down" } };
      }
      registry.asked++;
      const listed = registry.view
        ? registry.view(caller, url)
        : registry.servers.get(url);
      if (listed == null) return { status: 404, body: { error: "None" } };
      return { status: 200, body: { url, ...listed } };
    },
  );
  const active = async (caller: string) =>
    registry.servers.get(caller)?.active === true;
  take<{ users: Omit<User, "home">[] }>(
    "users.put",
    Joi.object({
      users: Joi.array()
        .items(
          Joi.object({
            id: Joi.string().required(),
            handle: Joi.string().required(),
            emailHash: Joi.string(),
          }),
        )
        .max(500)
        .required(),
    }),
    active,
    async (caller, { users }) => {
      const refused: string[] = [];
      for (const user of users) {
        const known = registry.users.get(user.id);
        if (known != null && known.home !== caller) refused.push(user.id);
        else registry.users.set(user.id, { ...user, home: caller });
      }
      return { status: 200, body: refused.length > 0 ? { refused } : {} };
    },
  );
  take<{ handle?: string; emailHash?: string }>(
    "users.find",
    Joi.object({ handle: Joi.string(), emailHash: Joi.string() }).xor(
      "handle",
      "emailHash",
    ),
    active,
    async (_caller, by) => {
      registry.finds.push(by);
      const found = [...registry.users.values()].filter((u) =>
        by.handle != null
          ? u.handle === by.handle
          : u.emailHash === by.emailHash,
      );
      if (found.length > 1) return { status: 409, body: { error: "Several" } };
      if (found[0] == null) return { status: 404, body: { error: "None" } };
      const { id, handle, home } = found[0];
      return { status: 200, body: { id, handle, home } };
    },
  );
  app.get(jwksPath, (_req, res) => {
    res.json(jwks(key));
  });
  app.use(registryApi.path, router);
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, resolve));
  const registry: FakeRegistry = {
    url: `http://localhost:${(srv.address() as AddressInfo).port}`,
    key,
    servers: new Map(),
    users: new Map(),
    finds: [],
    codes: new Set(),
    asked: 0,
    remove: (at, url) =>
      sendCall(key, registry.url, at, "servers.removed", { url }, peerApi),
    close: () => srv.close(),
  };
  return registry;
}
