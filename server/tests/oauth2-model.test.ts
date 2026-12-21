import { appLogin, touchStepMs } from "../oauth2/model.ts";
import { hashSecret } from "../utils/secret-hash.ts";

type Sessions = Parameters<typeof appLogin>[0];

describe("an app login by its token", () => {
  const find = (record: Record<string, unknown> | null) =>
    appLogin(
      {
        byAccessTokenHash: async () => ({ success: true, value: record }),
      } as unknown as Sessions,
      "t",
      86_400_000,
    );

  it("ends at a Date, though SQL backends answer ISO strings", async () => {
    const iso = "2030-01-01T00:00:00.000Z";
    const found = await find({
      id: "s",
      userId: "u",
      appId: "a",
      accessTokenExpiresAt: iso,
    });
    expect(found.success && found.value).toMatchObject({
      sessionId: "s",
      user: { id: "u" },
      client: { id: "a" },
      accessTokenExpiresAt: new Date(iso),
    });
  });

  it("none for an unknown or run-out token, or a row with no end", async () => {
    for (const record of [
      null,
      { id: "s", userId: "u", appId: "a", accessTokenExpiresAt: new Date(0) },
      { id: "s", userId: "u", appId: "a" },
    ]) {
      expect(await find(record)).toEqual({ success: true, value: null });
    }
  });

  it("a failed lookup is a failure, not an unknown token", async () => {
    const failed = await appLogin(
      {
        byAccessTokenHash: async () => ({
          success: false,
          error: { message: "down" },
        }),
      } as unknown as Sessions,
      "t",
      86_400_000,
    );
    expect(failed).toEqual({ success: false, error: { message: "down" } });
  });
});

describe("app logins slide", () => {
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
      const found = await appLogin(sessions, "t", idle);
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

  it("a use once due ends it a full idle time from now, written", async () => {
    const { login: use, updates } = modelOf(login(idle - step - 1000));
    const before = Date.now();
    const ends = (await use())!.accessTokenExpiresAt.getTime();
    expect(ends).toBeGreaterThanOrEqual(before + idle);
    expect(updates).toEqual([
      { id: "s", userId: "u", accessTokenExpiresAt: new Date(ends) },
    ]);
  });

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

  it("a tool's app token never slides", async () => {
    const { login: use, updates } = modelOf(
      login(60_000, { toolGrantId: "g", readOnly: true }),
    );
    expect(await use()).toMatchObject({ toolGrantId: "g", readOnly: true });
    expect(updates).toEqual([]);
  });

  it("a tool's own login is no app token", async () => {
    const { login: use, updates } = modelOf(
      login(60_000, { appId: "", clientId: "bzr-cli", scope: ["data:read"] }),
    );
    expect(await use()).toBeNull();
    expect(updates).toEqual([]);
  });

  it("is looked up by the token's hash", async () => {
    const asked: unknown[] = [];
    const found = await appLogin(
      {
        byAccessTokenHash: async (h: string) => {
          asked.push(h);
          return { success: true, value: null };
        },
      } as unknown as Sessions,
      "secret",
      idle,
    );
    expect(found).toEqual({ success: true, value: null });
    expect(asked).toEqual([hashSecret("secret")]);
  });
});
