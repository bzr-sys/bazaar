/**
 * A registry for tests (peer/registry.ts): takes `register` with one of
 * `codes`, answers `servers.get` from `servers` (or `view`, per caller), and
 * tells a server that another was removed.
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

export interface FakeRegistry {
  url: string;
  key: ServerKey;
  /** The servers in it, by URL */
  servers: Map<string, Listed>;
  /** Unused one-time codes */
  codes: Set<string>;
  /** What `caller` is told about `url` (default: `servers`) */
  view?: (caller: string, url: string) => Listed | undefined;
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
      registry.asked++;
      const listed = registry.view
        ? registry.view(caller, url)
        : registry.servers.get(url);
      if (listed == null) return { status: 404, body: { error: "None" } };
      return { status: 200, body: { url, ...listed } };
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
    codes: new Set(),
    asked: 0,
    remove: (at, url) =>
      sendCall(key, registry.url, at, "servers.removed", { url }, peerApi),
    close: () => srv.close(),
  };
  return registry;
}
