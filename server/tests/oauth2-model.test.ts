import {
  loginByToken,
  startDashboardLogin,
  touchStepMs,
} from "../oauth2/model.ts";
import { hashSecret } from "../utils/secret-hash.ts";

type Sessions = Parameters<typeof loginByToken>[0];

describe("a login by its token", () => {
  const idle = 86_400_000;
  const find = (record: Record<string, unknown> | null) => {
    const asked: string[] = [];
    const sessions = {
      byAccessTokenHash: async (h: string) => {
        asked.push(h);
        return { success: true, value: record };
      },
      update: async () => ({ success: true, value: undefined }),
    } as unknown as Sessions;
    return { found: loginByToken(sessions, "t", idle), asked };
  };
  const row = (extra: Record<string, unknown> = {}) => ({
    id: "s",
    userId: "u",
    appId: "a",
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    ...extra,
  });

  it("is looked up by the token's hash", async () => {
    const { found, asked } = find(null);
    expect(await found).toEqual({ success: true, value: null });
    expect(asked).toEqual([hashSecret("t")]);
  });

  it.each([
    ["an app's", row(), "app"],
    ["a tool's", row({ appId: "", clientId: "bzr-cli" }), "tool"],
    ["the dashboard's", row({ appId: "" }), "dashboard"],
  ])("tells %s login", async (_, record, kind) => {
    const { found } = find(record);
    expect(await found).toMatchObject({
      success: true,
      value: { id: "s", userId: "u", kind },
    });
  });

  it("ends at a Date, though SQL backends answer ISO strings", async () => {
    const iso = "2030-01-01T00:00:00.000Z";
    const { found } = find(row({ accessTokenExpiresAt: iso }));
    expect(await found).toMatchObject({
      value: { accessTokenExpiresAt: new Date(iso) },
    });
  });

  it.each([
    ["an unknown token", null],
    ["a run-out one", row({ accessTokenExpiresAt: new Date(0) })],
    ["one with no end", row({ accessTokenExpiresAt: undefined })],
  ])("none for %s", async (_, record) => {
    expect(await find(record).found).toEqual({ success: true, value: null });
  });

  it("a failed lookup is a failure, not an unknown token", async () => {
    const failed = await loginByToken(
      {
        byAccessTokenHash: async () => ({
          success: false,
          error: { message: "down" },
        }),
      } as unknown as Sessions,
      "t",
      idle,
    );
    expect(failed).toEqual({ success: false, error: { message: "down" } });
  });
});

describe("logins slide", () => {
  const idle = 30 * 86_400_000;
  const step = touchStepMs(idle);

  function modelOf(record: Record<string, unknown>) {
    const updates: unknown[] = [];
    const one = async () => ({ success: true, value: record });
    const sessions = {
      byAccessTokenHash: one,
      update: async (doc: unknown) => {
        updates.push(doc);
        return { success: true, value: undefined };
      },
    } as unknown as Sessions;
    const login = async () => {
      const found = await loginByToken(sessions, "t", idle);
      return found.success ? found.value : undefined;
    };
    return { login, updates };
  }

  const login = (endsIn: number, extra: Record<string, unknown> = {}) => ({
    id: "s",
    userId: "u",
    appId: "a",
    accessTokenExpiresAt: new Date(Date.now() + endsIn),
    ...extra,
  });

  it.each([
    ["an app's", {}],
    ["a tool's", { appId: "", clientId: "bzr-cli" }],
    ["the dashboard's", { appId: "" }],
  ])(
    "%s: a use once due ends it a full idle time from now, written",
    async (_, extra) => {
      const { login: use, updates } = modelOf(login(idle - step - 1000, extra));
      const before = Date.now();
      const ends = (await use())!.accessTokenExpiresAt.getTime();
      expect(ends).toBeGreaterThanOrEqual(before + idle);
      expect(updates).toEqual([
        { id: "s", userId: "u", accessTokenExpiresAt: new Date(ends) },
      ]);
    },
  );

  it("a use before it's due writes nothing", async () => {
    const { login: use, updates } = modelOf(login(idle - step + 60_000));
    await use();
    expect(updates).toEqual([]);
  });

  it("an ended login stays ended", async () => {
    const { login: use, updates } = modelOf(login(-1000));
    expect(await use()).toBeNull();
    expect(updates).toEqual([]);
  });
});

describe("a dashboard login starts", () => {
  it("as a row with its token's hash only, for neither app nor tool", async () => {
    const idle = 86_400_000;
    const inserted: Record<string, unknown>[] = [];
    const sessions = {
      insert: async (doc: Record<string, unknown>) => {
        inserted.push(doc);
        return { success: true, value: { id: "s", ...doc } };
      },
    } as unknown as Sessions;
    const started = await startDashboardLogin(sessions, "u", idle);
    const token = started.success ? started.value : "";
    expect(token).toMatch(/^bzr_dt_[\w-]{43}$/);
    expect(inserted).toEqual([
      {
        userId: "u",
        appId: "",
        accessTokenHash: hashSecret(token),
        accessTokenExpiresAt: expect.any(Date),
        created: expect.any(Date),
      },
    ]);
    const ends = (inserted[0]!.accessTokenExpiresAt as Date).getTime();
    expect(Math.abs(ends - Date.now() - idle)).toBeLessThan(5000);
  });
});
