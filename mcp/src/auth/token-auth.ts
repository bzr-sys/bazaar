import { DashboardClient } from "../bazaar-client/dashboard.ts";
import { BazaarToolError } from "../errors.ts";
import type { AuthProvider } from "./provider.ts";

/**
 * The tools as the holder of a tool token (a tool login with `apps:read`, `apps:write` and
 * `data:read` or `data:write`): the account API with the token, and each app's data over the socket
 * with the same token, naming the app.
 */
export class TokenAuth implements AuthProvider {
  private opts: {
    baseUrl: string | (() => Promise<string>);
    token: () => Promise<string | undefined>;
  };

  /** `token` is asked for on every call, so a new login is picked up; undefined means not connected. */
  constructor(opts: {
    baseUrl: string | (() => Promise<string>);
    token: () => Promise<string | undefined>;
  }) {
    this.opts = opts;
  }

  private async base(): Promise<string> {
    const b = this.opts.baseUrl;
    return (typeof b === "string" ? b : await b()).replace(/\/+$/, "");
  }

  private async token(): Promise<string> {
    const token = await this.opts.token();
    if (token == null) throw new BazaarToolError("not_connected");
    return token;
  }

  async dashboard(): Promise<DashboardClient> {
    return new DashboardClient(await this.base(), await this.token());
  }

  async appSession(
    appId: string,
  ): Promise<{ token: string; dataUri: string; appId: string }> {
    return { token: await this.token(), dataUri: await this.base(), appId };
  }

  /** Nothing cached: the tool token is asked for on each call. */
  async invalidateAppSession(_appId: string): Promise<void> {}
}
