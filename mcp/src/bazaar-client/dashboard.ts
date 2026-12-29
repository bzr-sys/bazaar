import { randomBytes } from "node:crypto";
import { BazaarToolError } from "../errors.ts";
import { deploySite, type SiteFile } from "../site-files.ts";
import { request, throwIfErrorBody } from "./http.ts";
import { pkce } from "./pkce.ts";
import type { App, Me, StorageUse } from "./types.ts";

type RawApp = Partial<App> & { id: string };

/** Live `GET /apps` omits ownerType; infer it from who owns the app. */
export function toApp(a: RawApp, userId?: string): App {
  const ownerType: "user" | "org" =
    a.ownerType === "org" || a.ownerType === "user"
      ? a.ownerType
      : a.ownerId === userId
        ? "user"
        : "org";
  return {
    id: a.id,
    name: a.name ?? "",
    url: a.url ?? "",
    redirectUris: a.redirectUris ?? [],
    ownerId: a.ownerId ?? "",
    ownerType,
    ...(a.siteUrl ? { siteUrl: a.siteUrl } : {}),
  };
}

function jwtExpiryMs(token: string): number | undefined {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    return typeof payload.exp === "number" ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

type RawUser = {
  id: string;
  name?: string;
  handle?: string;
  email?: string;
  dbStorageUsedBytes?: number;
  dbStorageLimitBytes?: number | null;
  appDbStorageUsedBytes?: number;
  appDbStorageLimitBytes?: number | null;
};

function use(used: unknown, limit: unknown): StorageUse | undefined {
  if (typeof used !== "number" || (limit !== null && typeof limit !== "number"))
    return undefined;
  return { used, limit: limit as number | null };
}

export function storageOf(u: RawUser): Me["storage"] {
  const own = use(u.dbStorageUsedBytes, u.dbStorageLimitBytes);
  const apps = use(u.appDbStorageUsedBytes, u.appDbStorageLimitBytes);
  return own || apps
    ? { ...(own ? { own } : {}), ...(apps ? { apps } : {}) }
    : undefined;
}

export class DashboardClient {
  private baseUrl: string;
  private token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl;
    this.token = token;
  }

  private userPromise?: Promise<RawUser>;

  private user() {
    this.userPromise ??= this.req<RawUser>("GET", "/api/v1/users");
    this.userPromise.catch(() => {
      this.userPromise = undefined;
    });
    return this.userPromise;
  }

  private async app(raw: RawApp): Promise<App> {
    return toApp(raw, raw.ownerType ? undefined : (await this.user()).id);
  }

  private req<T>(method: string, path: string, json?: unknown): Promise<T> {
    return request<T>(this.baseUrl, this.token, method, path, { json });
  }

  async me(): Promise<Me> {
    const [user, orgs] = await Promise.all([
      this.user(),
      this.req<{ id: string; name?: string }[]>("GET", "/api/v1/organizations"),
    ]);
    return {
      id: user.id,
      name: user.name || user.handle || "",
      email: user.email,
      orgs: (orgs ?? []).map((o) => ({ id: o.id, name: o.name ?? "" })),
      storage: storageOf(user),
    };
  }

  async listApps(): Promise<App[]> {
    const raw = await this.req<RawApp[]>("GET", "/api/v1/apps");
    const uid = raw.some((a) => !a.ownerType)
      ? (await this.user()).id
      : undefined;
    return raw.map((a) => toApp(a, uid));
  }

  async getApp(id: string): Promise<App> {
    return this.app(
      await this.req<RawApp>("GET", `/api/v1/apps/${encodeURIComponent(id)}`),
    );
  }

  /** Unset url and redirectUris: the server defaults them (to the app's site address) */
  async createApp(i: {
    name: string;
    url?: string;
    redirectUris?: string[];
    orgId?: string;
  }): Promise<App> {
    const body: Record<string, unknown> = { name: i.name };
    if (i.url) body.url = i.url;
    if (i.redirectUris) body.redirectUris = i.redirectUris;
    if (i.orgId) body.orgId = i.orgId;
    return this.app(await this.req<RawApp>("POST", "/api/v1/apps", body));
  }

  /** The server's PUT keeps what it isn't sent */
  async updateApp(
    id: string,
    patch: Partial<Pick<App, "name" | "url" | "redirectUris">>,
  ): Promise<App> {
    return this.app(
      await this.req<RawApp>(
        "PUT",
        `/api/v1/apps/${encodeURIComponent(id)}`,
        patch,
      ),
    );
  }

  async deleteApp(id: string): Promise<void> {
    await this.req("DELETE", `/api/v1/apps/${encodeURIComponent(id)}`);
  }

  /** Where to send the app's site as a .tar.gz, once: a path on the server */
  async uploadLink(id: string): Promise<{ path: string; expiresAt: string }> {
    return this.req(
      "POST",
      `/api/v1/apps/${encodeURIComponent(id)}/deploys/upload-link`,
    );
  }

  /** Publish these files as the app's site */
  async deploy(
    id: string,
    files: SiteFile[],
  ): Promise<{ id: string; url?: string }> {
    return deploySite<{ url?: string }>(files, id, (method, path, body) =>
      request(this.baseUrl, this.token, method, `/api/v1${path}`, {
        ...(body instanceof Uint8Array
          ? { bytes: body as Uint8Array<ArrayBuffer> }
          : { json: body }),
      }),
    );
  }

  async authorizeApp(
    appId: string,
    redirectUri: string,
  ): Promise<{ token: string; dataUri: string; expiresAt?: number }> {
    const { verifier, challenge } = await pkce();
    const state = randomBytes(16).toString("base64url");
    const auth = await this.req<{ data?: { authorizationCode?: string } }>(
      "POST",
      "/api/v1/oauth2/authorize",
      {
        client_id: appId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid profile email",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      },
    );
    throwIfErrorBody(auth, this.token);
    const code = auth?.data?.authorizationCode;
    if (!code)
      throw new BazaarToolError("unknown", "authorization returned no code");

    const tok = await request<{ access_token?: string; api_uri?: string }>(
      this.baseUrl,
      this.token,
      "POST",
      "/api/v1/oauth2/token",
      {
        auth: false,
        form: {
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: appId,
          code_verifier: verifier,
        },
      },
    );
    throwIfErrorBody(tok, this.token);
    if (!tok?.access_token)
      throw new BazaarToolError("unknown", "token exchange returned no token");
    return {
      token: tok.access_token,
      dataUri: (tok.api_uri || this.baseUrl).replace(/\/+$/, ""),
      expiresAt: jwtExpiryMs(tok.access_token),
    };
  }
}
