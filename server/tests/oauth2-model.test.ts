import { model } from "../oauth2/model.ts";

// SQL backends return datetime columns as ISO strings, but
// @node-oauth/oauth2-server requires Date instances.
const iso = "2030-01-01T00:00:00.000Z";

function modelWith(record: Record<string, unknown>) {
  const one = async () => ({ success: true, value: record });
  return model({
    apps: {},
    appAuths: { byCode: one },
    sessions: { byAccessToken: one, byRefreshToken: one },
  } as unknown as Parameters<typeof model>[0]);
}

describe("OAuth2 model with ISO string dates", () => {
  it("returns expiresAt as a Date from getAuthorizationCode", async () => {
    const code = await modelWith({
      userId: "u",
      appId: "a",
      authorizationCode: "c",
      expiresAt: iso,
    }).getAuthorizationCode("c");
    expect(code).toMatchObject({ expiresAt: new Date(iso) });
  });

  it("returns accessTokenExpiresAt as a Date from getAccessToken", async () => {
    const token = await modelWith({
      userId: "u",
      appId: "a",
      accessToken: "t",
      accessTokenExpiresAt: iso,
    }).getAccessToken("t");
    expect(token).toMatchObject({ accessTokenExpiresAt: new Date(iso) });
  });

  it("returns refreshTokenExpiresAt as a Date from getRefreshToken", async () => {
    const token = await modelWith({
      userId: "u",
      appId: "a",
      refreshToken: "r",
      refreshTokenExpiresAt: iso,
    }).getRefreshToken("r");
    expect(token).toMatchObject({ refreshTokenExpiresAt: new Date(iso) });
  });
});
