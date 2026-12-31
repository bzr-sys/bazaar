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
  registryLink,
  notServerAdminMessage,
} from "../peer/registry.ts";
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

    it("federates when acceptsPeer comes from elsewhere", async () => {
      expect(
        await federates({ ...(await config()), acceptsPeer: () => true }),
      ).toBe(true);
      expect(
        await federates({ ...(await config()), acceptsPeer: undefined }),
      ).toBe(false);
    });

    it("is joined in the dashboard by this server's admins only", async () => {
      const c = await config({ serverAdmins: ["ada@example.com"] });
      const at = c.publicUrl!()!;
      const token = async (handle: string, email: string) => {
        const res = await request(at)
          .post("/api/v1/auth/dev-login")
          .send({ email, handle, name: handle });
        expect(res.body).toMatchObject({ token: expect.any(String) });
        return res.body.token as string;
      };
      const ada = await token("adaa", "Ada@example.com");
      const bob = await token("bobb", "bob@example.com");
      for (const t of [bob, ada.slice(1)]) {
        const res = await request(at)
          .get("/api/v1/registry")
          .set("Authorization", `Bearer ${t}`);
        expect(res.status).toBe(t === bob ? 403 : 401);
        if (t === bob) expect(res.body.message).toBe(notServerAdminMessage);
      }
      const refused = await request(at)
        .post("/api/v1/registry")
        .set("Authorization", `Bearer ${bob}`)
        .send({ registry: registry.url, code: "one" });
      expect([refused.status, refused.body.message]).toEqual([
        403,
        notServerAdminMessage,
      ]);

      const none = await request(at)
        .get("/api/v1/registry")
        .set("Authorization", `Bearer ${ada}`);
      expect(none.body).toEqual({ registry: null });
      expect((await request(at).get("/api/v1/auth/config")).body.peers).toBe(
        undefined,
      );
      registry.codes.add("one");
      const joined = await request(at)
        .post("/api/v1/registry")
        .set("Authorization", `Bearer ${ada}`)
        .send({ registry: registry.url, code: " one " });
      expect(joined.body).toEqual({ registry: registry.url });
      const linked = await request(at)
        .get("/api/v1/registry")
        .set("Authorization", `Bearer ${ada}`);
      expect(linked.body).toEqual({ registry: registry.url });
      // Its users may log in at peers now, and theirs here
      expect((await request(at).get("/api/v1/auth/config")).body.peers).toBe(
        true,
      );
      const again = await request(at)
        .post("/api/v1/registry")
        .set("Authorization", `Bearer ${ada}`)
        .send({ registry: registry.url, code: "one" });
      expect([again.status, again.body.message]).toEqual([403, "No such code"]);
    });
  });
}
