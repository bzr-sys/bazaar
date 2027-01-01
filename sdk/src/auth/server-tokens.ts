import { apiUriKeyName, tokenKeyName } from "../constants/index.js";
import { BazaarError, ErrorTypes } from "../utils/index.js";

/** A token for one server, and when it runs out (ms since the epoch) */
export type ServerToken = { token: string; expiresAt: number };

type Held = ServerToken & { login: string };

/** Swapped again this long before it runs out */
export const renewBeforeMs = 2 * 60_000;

/**
 * Tokens for servers other than the user's own: the login token never
 * leaves the server that issued it. Swapped for one per server there (OAuth
 * token exchange), good for minutes, and swapped again before it runs out.
 * @internal
 */
export class ServerTokens {
  private tokens = new Map<string, Held>();
  private asking = new Map<string, Promise<ServerToken>>();

  /**
   * A token good at `server` for a while yet, of the login stored now.
   * `fresh`: a new one, e.g. after the server refused the one held
   */
  async get(server: string, fresh = false): Promise<ServerToken> {
    const held = this.tokens.get(server);
    if (
      !fresh &&
      held !== undefined &&
      held.login === localStorage.getItem(tokenKeyName) &&
      held.expiresAt - Date.now() > renewBeforeMs
    ) {
      return held;
    }
    let asking = this.asking.get(server);
    if (asking === undefined) {
      asking = this.swap(server).finally(() => this.asking.delete(server));
      this.asking.set(server, asking);
    }
    return asking;
  }

  private async swap(server: string): Promise<ServerToken> {
    const issuer = localStorage.getItem(apiUriKeyName);
    const login = localStorage.getItem(tokenKeyName);
    if (issuer === null || login === null) {
      throw new BazaarError(ErrorTypes.Unspecified, "Not logged in");
    }
    let response: Response;
    try {
      response = await fetch(`${issuer}/api/v1/oauth2/token`, {
        method: "POST",
        // Form-encoded, as OAuth's token endpoints take it
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token: login,
          subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
          audience: server,
        }),
      });
    } catch {
      throw new BazaarError(ErrorTypes.Offline, "No network connection");
    }
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string; type?: number };
    };
    if (!response.ok || typeof body.access_token !== "string") {
      throw new BazaarError(
        body.error?.type ??
          (response.status >= 500
            ? ErrorTypes.Unspecified
            : ErrorTypes.NoPermission),
        body.error?.message ?? `Token exchange failed: ${response.status}`,
      );
    }
    const token = {
      token: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 0) * 1000,
      login,
    };
    this.tokens.set(server, token);
    return token;
  }
}
