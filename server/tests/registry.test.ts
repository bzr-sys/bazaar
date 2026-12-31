import { vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { server } from "../server.ts";
import { unwrap } from "../types/result.ts";
import { serverKey } from "../oauth2/signed.ts";
import type { ServerConfig } from "../types/config.ts";
import {
  CACHE_MS,
  federates,
  joinRegistry,
  notARegistryMessage,
  register,
  registryLink,
} from "../peer/registry.ts";
import { noSuchAccountMessage } from "../peer/login.ts";
import { isPeer } from "../peer/peer.ts";
import { emailKey } from "../utils/email-key.ts";
import { createRemoteUser } from "../utils/users.ts";
import request from "supertest";
import { getDbCases } from "./helpers/db-cases.ts";
import { useTestContext } from "./helpers/context.ts";
import { fakeRegistry, type FakeRegistry } from "./helpers/fake-registry.ts";

for (const { factory, name } of getDbCases()) {
  describe(`Registry - ${name}`, () => {
    const ctx = useTestContext({ factory });
    let registry: FakeRegistry;
    const open: http.Server[] = [];
    beforeEach(async () => {
      registry = await fakeRegistry();
    });
    afterEach(() => {
      registry.close();
      for (const s of open.splice(0)) s.close();
    });

    /** A running server's config: the registry checks its keys */
    const config = async (
      more: Partial<ServerConfig> = {},
    ): Promise<ServerConfig> => {
      let url = "";
      const c: ServerConfig = {
        ...ctx().serverConfig,
        ...more,
        frontendDir: "./",
        publicUrl: () => url,
        serverKey: unwrap(serverKey()),
        issuerKeys: undefined,
      };
      const srv = server(c);
      open.push(srv);
      await new Promise<void>((resolve) => srv.listen(0, resolve));
      url = `http://localhost:${(srv.address() as AddressInfo).port}`;
      return c;
    };
    const peer = "https://peer.example";

    it("joins with a one-time code, one link only", async () => {
      const c = await config();
      expect(unwrap(await registryLink(c))).toBeNull();
      // Not a code it gave
      expect(await joinRegistry(c, registry.url, "nope")).toMatchObject({
        success: false,
        error: { status: 403, message: "No such code" },
      });
      expect(unwrap(await registryLink(c))).toBeNull();
      registry.codes.add("one");
      unwrap(await joinRegistry(c, `${registry.url}/`, "one"));
      expect(unwrap(await registryLink(c))).toBe(registry.url);
      // Once
      expect(await joinRegistry(c, registry.url, "one")).toMatchObject({
        success: false,
        error: { status: 403 },
      });
      // Another registry replaces it
      const second = await fakeRegistry();
      try {
        second.codes.add("two");
        unwrap(await joinRegistry(c, second.url, "two"));
        expect(unwrap(await registryLink(c))).toBe(second.url);
        expect(unwrap(await c.stores.registry.getAll())).toHaveLength(1);
      } finally {
        second.close();
      }
    });

    it("joins only a registry at an https URL (or this machine)", async () => {
      const c = await config();
      for (const url of ["http://registry.example", "ftp://x", "nope"]) {
        expect(await joinRegistry(c, url, "one")).toMatchObject({
          success: false,
          error: { status: 400, message: notARegistryMessage },
        });
      }
      // Unreachable
      expect(await joinRegistry(c, "http://localhost:1", "one")).toMatchObject({
        success: false,
        error: { status: 502 },
      });
    });

    it("takes as peers the registry's active backends only", async () => {
      const c = await config();
      const accepts = c.acceptsPeer!;
      // Without a registry: none
      expect(await federates({ ...c, acceptsPeer: accepts })).toBe(false);
      expect(await accepts(peer)).toBe(false);
      registry.codes.add("one");
      unwrap(await joinRegistry(c, registry.url, "one"));
      expect(await federates({ ...c, acceptsPeer: accepts })).toBe(true);

      const servers = {
        "https://a.example": { active: true, tier: "backend" },
        "https://b.example": { active: false, tier: "backend" },
        "https://c.example": { active: true, tier: "node" },
      } as const;
      for (const [url, listed] of Object.entries(servers)) {
        registry.servers.set(url, listed);
      }
      expect(await accepts("https://a.example")).toBe(true);
      expect(await accepts("https://b.example")).toBe(false);
      expect(await accepts("https://c.example")).toBe(false);
      // Not in it
      expect(await accepts("https://d.example")).toBe(false);
    });

    it("keeps the registry's answer a while, the last one while it's unreachable", async () => {
      const c = await config();
      const accepts = c.acceptsPeer!;
      registry.codes.add("one");
      unwrap(await joinRegistry(c, registry.url, "one"));
      registry.servers.set(peer, { active: true, tier: "backend" });
      expect(await accepts(peer)).toBe(true);
      const asked = registry.asked;
      registry.servers.set(peer, { active: false, tier: "backend" });
      expect(await accepts(peer)).toBe(true);
      expect(registry.asked).toBe(asked);

      const now = Date.now();
      const later = vi.spyOn(Date, "now").mockReturnValue(now + CACHE_MS + 1);
      try {
        expect(await accepts(peer)).toBe(false);
        expect(registry.asked).toBe(asked + 1);
        // Unreachable: the last answer
        registry.servers.set(peer, { active: true, tier: "backend" });
        later.mockReturnValue(now + 2 * CACHE_MS + 2);
        expect(await accepts(peer)).toBe(true);
        registry.close();
        later.mockReturnValue(now + 3 * CACHE_MS + 3);
        expect(await accepts(peer)).toBe(true);
      } finally {
        later.mockRestore();
      }
    });

    it("asks the registry of servers named by their origin only", async () => {
      const c = await config();
      registry.codes.add("one");
      unwrap(await register(c, registry.url, "one"));
      registry.servers.set(peer, { active: true, tier: "backend" });
      const asked = registry.asked;
      for (const url of [`${peer}/x`, `${peer}//x`, `${peer}?q=1`]) {
        expect(await isPeer(c, url)).toBe(false);
      }
      expect(registry.asked).toBe(asked);
      expect(await isPeer(c, peer)).toBe(true);
      expect(await isPeer(c, `${peer}/`)).toBe(true);
    });

    it("federates when acceptsPeer comes from elsewhere", async () => {
      expect(
        await federates({ ...(await config()), acceptsPeer: () => true }),
      ).toBe(true);
      expect(
        await federates({ ...(await config()), acceptsPeer: undefined }),
      ).toBe(false);
    });

    /** A user signed up at `at` by dev login: their token */
    const signUp = async (at: string, email: string, handle?: string) => {
      const res = await request(at)
        .post("/api/v1/auth/dev-login")
        .send({ email, ...(handle != null && { handle, name: handle }) });
      expect(res.body).toMatchObject({ token: expect.any(String) });
      return res.body.token as string;
    };

    it("lists all its users once it joins, then each who signs up", async () => {
      const c = await config();
      const at = c.publicUrl!()!;
      const host = new URL(at).host;
      await signUp(at, "Ada@example.com", "adaa");
      // No handle yet: not signed up
      const bea = await signUp(at, "bea@example.com");
      // A peer's user: listed by their home
      unwrap(
        await createRemoteUser(c.stores, {
          id: "0b0e7a52-8a3b-4b7e-9d43-5d6c7a1e2f30",
          handle: "zedd@peer.example",
          name: "Zed",
          home: "https://peer.example",
        }),
      );
      await signUp(at, "cid@example.com", "cidd");
      // Not in a registry: no one listed, no peers
      expect(registry.users.size).toBe(0);
      expect((await request(at).get("/api/v1/auth/config")).body.peers).toBe(
        undefined,
      );

      registry.codes.add("one");
      expect(unwrap(await register(c, registry.url, "one"))).toBe(registry.url);
      expect(
        [...registry.users.values()].sort((a, b) =>
          a.handle.localeCompare(b.handle),
        ),
      ).toEqual([
        {
          id: expect.any(String),
          handle: `adaa@${host}`,
          emailHash: emailKey("ada@example.com"),
          home: at,
        },
        {
          id: expect.any(String),
          handle: `cidd@${host}`,
          emailHash: emailKey("cid@example.com"),
          home: at,
        },
      ]);
      expect((await request(at).get("/api/v1/auth/config")).body.peers).toBe(
        true,
      );

      // Signing up now: listed at once
      await signUp(at, "dan@example.com", "danny");
      const done = await request(at)
        .post("/api/v1/auth/complete-profile")
        .set("Authorization", `Bearer ${bea}`)
        .send({ handle: "beatrice", name: "Bea" });
      expect(done.status).toBe(200);
      expect([...registry.users.values()].map((u) => u.handle).sort()).toEqual([
        `adaa@${host}`,
        `beatrice@${host}`,
        `cidd@${host}`,
        `danny@${host}`,
      ]);
      // A user someone else's server listed isn't taken over
      const ada = [...registry.users.values()].find((u) =>
        u.handle.startsWith("adaa@"),
      )!;
      registry.users.set(ada.id, { ...ada, home: "https://peer.example" });
      unwrap(
        await register(c, registry.url, (registry.codes.add("two"), "two")),
      );
      expect(registry.users.get(ada.id)?.home).toBe("https://peer.example");
    });

    it("finds the home of a user of another server by handle or email", async () => {
      const home = await config();
      const here = await config();
      const homeUrl = home.publicUrl!()!;
      const at = here.publicUrl!()!;
      await signUp(homeUrl, "ada@example.com", "adaa");
      for (const [c, code] of [
        [home, "one"],
        [here, "two"],
      ] as const) {
        registry.codes.add(code);
        unwrap(await register(c, registry.url, code));
      }
      const login = (account: string) =>
        request(at).post("/api/v1/auth/peer").send({ account });
      // Case and spaces don't count
      for (const account of [
        ` ADAA@${new URL(homeUrl).host}`,
        "ada@example.com",
        " ADA@example.com",
      ]) {
        const res = await login(account);
        expect(res.status).toBe(200);
        expect(res.body.server).toBe(homeUrl);
        expect(res.body.url).toMatch(new RegExp(`^${homeUrl}/`));
      }
      // The registry got emails only as their hash, and never a handle
      expect(registry.finds).not.toContainEqual(
        expect.objectContaining({ handle: expect.anything() }),
      );
      expect(JSON.stringify(registry.finds)).not.toMatch(/example\.com/);
      expect(registry.finds).toContainEqual({
        emailHash: emailKey("ada@example.com"),
      });
      for (const account of ["eve@example.com", "adaa@elsewhere.example"]) {
        const res = await login(account);
        expect([res.status, res.body.message]).toEqual([
          404,
          noSuchAccountMessage,
        ]);
      }
      // Two homes with this email: neither
      registry.users.set("9f8e7d6c-5b4a-4321-8fed-cba987654321", {
        id: "9f8e7d6c-5b4a-4321-8fed-cba987654321",
        handle: "ada@peer.example",
        emailHash: emailKey("ada@example.com"),
        home: "https://peer.example",
      });
      expect((await login("ada@example.com")).status).toBe(404);
      // A home the registry no longer takes as a peer: its handles name no one
      registry.servers.set(homeUrl, { active: false, tier: "backend" });
      const later = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + CACHE_MS + 1);
      try {
        const res = await login(`adaa@${new URL(homeUrl).host}`);
        expect([res.status, res.body.message]).toEqual([
          404,
          noSuchAccountMessage,
        ]);
      } finally {
        later.mockRestore();
      }
    });
  });
}
