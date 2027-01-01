import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  BazaarApp,
  ErrorTypes,
  LoginType,
  type AuthSnapshot,
  type BazaarError,
} from "../../src/index";
import {
  createTestClient,
  uniqueEmail,
  uniqueHandle,
} from "./setup/test-client";
import { APP_ID, BAZAAR_URI, LOGIN_REDIRECT_URI } from "./setup/constants";

const STATE = "bazaar_pkce_state";
const VERIFIER = "bazaar_pkce_code_verifier";

/** What the dashboard does: authorizes the app for a new user */
async function authorizeCode(codeChallenge: string, state: string) {
  const login = await fetch(`${BAZAAR_URI}/api/v1/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: uniqueEmail("login"),
      handle: uniqueHandle("login"),
      name: "Login User",
    }),
  }).then((r) => r.json());
  const res = await fetch(`${BAZAAR_URI}/api/v1/oauth2/authorize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${login.token}`,
    },
    body: JSON.stringify({
      client_id: APP_ID,
      redirect_uri: LOGIN_REDIRECT_URI,
      response_type: "code",
      state,
      scope: "openid profile email",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }),
  }).then((r) => r.json());
  return res.data.authorizationCode as string;
}

async function challengeOf(verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fakePopup() {
  return { closed: false, name: "bazaar-login-window", focus: vi.fn() };
}

function newApp(
  options: Partial<ConstructorParameters<typeof BazaarApp>[0]> = {},
) {
  return new BazaarApp({
    appId: APP_ID,
    bazaarUri: BAZAAR_URI,
    loginRedirectUri: LOGIN_REDIRECT_URI,
    ...options,
  });
}

/** The query string the login page redirects back with, as a popup posts it */
async function redirectParams(extra = "") {
  const verifier = localStorage.getItem(VERIFIER)!;
  const state = localStorage.getItem(STATE)!;
  const code = await authorizeCode(await challengeOf(verifier), state);
  return `?code=${code}&state=${state}${extra}`;
}

function answerFromPopup(app: BazaarApp, popup: unknown, data: string) {
  const auth = (
    app as unknown as {
      authFlow: { boundPopupMessageListener: (e: unknown) => void };
    }
  ).authFlow;
  auth.boundPopupMessageListener({
    source: popup,
    origin: new URL(LOGIN_REDIRECT_URI).origin,
    data,
  });
}

describe("Login", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("isn't logged in without a token, and logging out without one does nothing", () => {
    const app = newApp();
    expect(app.isLoggedIn()).toBe(false);
    app.logOut();
    expect(app.isLoggedIn()).toBe(false);
  });

  it("a token without its server needs a new login, and goes nowhere", async () => {
    localStorage.setItem("bazaar_token", "from-an-older-sdk");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const app = newApp();

    expect(app.isLoggedIn()).toBe(false);
    await expect(
      app.files.upload(new Blob(["x"]), { path: "/" }),
    ).rejects.toThrow("Uninitialized data API");
    await expect(app.social.getUser()).rejects.toThrow(
      "Uninitialized data API",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a popup login stores the token, connects and calls onLogin", async () => {
    const onLogin = vi.fn(async () => {});
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const app = newApp({ onLogin });

    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    answerFromPopup(app, popup, await redirectParams());
    await login;

    expect(onLogin).toHaveBeenCalledOnce();
    expect(app.isLoggedIn()).toBe(true);
    expect(localStorage.getItem("bazaar_api_uri")).toBe(BAZAAR_URI);
    expect(localStorage.getItem(VERIFIER)).toBeNull();
    expect(await app.social.getUser()).toEqual(
      expect.objectContaining({ name: "Login User" }),
    );
  });

  it("login settles when the user closes the popup", async () => {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const onLogin = vi.fn(async () => {});
    const app = newApp({ onLogin });

    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    popup.closed = true;
    await login;

    expect(app.isLoggedIn()).toBe(false);
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("the popup closing during the token exchange doesn't end the login early", async () => {
    // An exchange slower than the check for a closed popup
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/oauth2/token")) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return realFetch(input, init);
    });
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const app = newApp();

    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    answerFromPopup(app, popup, await redirectParams());
    popup.closed = true;
    await login;

    expect(app.isLoggedIn()).toBe(true);
  });

  it("a blocked popup rejects when the app opted out of redirects", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await expect(newApp().login({ type: LoginType.POPUP })).rejects.toThrow(
      "Pop-up failed to open",
    );
  });

  it("a login from another origin is refused", async () => {
    const onLoginError = vi.fn(async () => {});
    const app = newApp({
      loginRedirectUri: "https://elsewhere.example",
      onLoginError,
    });
    await app.login();
    expect(onLoginError.mock.calls[0]![1]).toMatch(/doesn't match/);
  });

  it("a redirect login completes on the way back", async () => {
    const onLogin = vi.fn(async () => {});
    vi.spyOn(window, "open").mockReturnValue(fakePopup() as never);
    void newApp().login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    const params = await redirectParams();

    history.replaceState(null, "", `/${params}`);
    const app = newApp({ onLogin });
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(app.isLoggedIn()).toBe(true);
  });

  it("an invalid code reports the server's message", async () => {
    const onLoginError = vi.fn(async () => {});
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const app = newApp({ onLoginError });

    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    const state = localStorage.getItem(STATE)!;
    answerFromPopup(app, popup, `?code=nope&state=${state}`);
    await login;

    expect(app.isLoggedIn()).toBe(false);
    expect(onLoginError).toHaveBeenCalledOnce();
    expect(onLoginError.mock.calls[0]![1]).not.toContain("[object Object]");
  });

  describe("the token's server", () => {
    // The same server under another name stands in for another API
    const other = BAZAAR_URI.replace("localhost", "127.0.0.1");
    const tokenUrl = (hint: string) =>
      `${BAZAAR_URI}/api/v1/oauth2/token?uri=${encodeURIComponent(hint)}`;

    /** The token answer, with `api_uri` added when given */
    function tokenAnswerNames(apiUri?: string) {
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const response = await realFetch(input, init);
        if (apiUri == null || !String(input).includes("/oauth2/token")) {
          return response;
        }
        const body = (await response.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, api_uri: apiUri }), {
          status: response.status,
          headers: { "Content-Type": "application/json" },
        });
      });
    }

    async function logIn(app: BazaarApp, popup: unknown, extra: string) {
      const login = app.login();
      await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
      answerFromPopup(app, popup, await redirectParams(extra));
      await login;
    }

    it("gets the login page's uri as is, at the app's server", async () => {
      tokenAnswerNames();
      const onLogin = vi.fn(async () => {});
      const popup = fakePopup();
      vi.spyOn(window, "open").mockReturnValue(popup as never);
      const app = newApp({ onLogin });

      await logIn(app, popup, `&uri=${encodeURIComponent(other)}`);

      expect(onLogin).toHaveBeenCalledOnce();
      expect(globalThis.fetch).toHaveBeenCalledWith(
        tokenUrl(other),
        expect.anything(),
      );
      expect(localStorage.getItem("bazaar_api_uri")).toBe(BAZAAR_URI);
    });

    it("names the API calls go to", async () => {
      tokenAnswerNames(other);
      const onLogin = vi.fn(async () => {});
      const popup = fakePopup();
      vi.spyOn(window, "open").mockReturnValue(popup as never);
      const app = newApp({ onLogin });

      await logIn(app, popup, `&uri=${encodeURIComponent(other)}`);

      expect(onLogin).toHaveBeenCalledOnce();
      expect(localStorage.getItem("bazaar_api_uri")).toBe(other);
      expect(await app.social.getUser()).toEqual(
        expect.objectContaining({ name: "Login User" }),
      );
    });
  });

  it("logging out drops the token and its API", async () => {
    const client = await createTestClient();
    localStorage.setItem("bazaar_api_uri", BAZAAR_URI);
    client.bzr.logOut();
    expect(client.bzr.isLoggedIn()).toBe(false);
    expect(localStorage.getItem("bazaar_api_uri")).toBeNull();
  });
});

describe("Auth state", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function popupLogin(app: BazaarApp) {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    answerFromPopup(app, popup, await redirectParams());
    await login;
  }

  it("logged out without a token", () => {
    const app = newApp();
    expect(app.auth.status).toBe("loggedOut");
    expect(app.auth.user).toBeNull();
  });

  it("knows the user once login settles, and tells listeners", async () => {
    const app = newApp({ loginRedirectUri: undefined });
    const changes: AuthSnapshot[] = [];
    app.auth.onChange((state) => changes.push(state));
    let userAtOnLogin: unknown;
    app.onLogin(async (bzr) => {
      userAtOnLogin = bzr.auth.user;
    });

    await popupLogin(app);

    expect(app.auth.status).toBe("loggedIn");
    expect(app.auth.user).toEqual(
      expect.objectContaining({ name: "Login User" }),
    );
    expect(userAtOnLogin).toEqual(app.auth.user);
    expect(changes.map((c) => c.status)).toEqual(["loggingIn", "loggedIn"]);
  });

  it("after a reload the user is there at once", async () => {
    await popupLogin(newApp());
    const user = newApp().auth.user;
    expect(user).toEqual(expect.objectContaining({ name: "Login User" }));

    const reloaded = newApp();
    expect(reloaded.auth.status).toBe("loggedIn");
    expect(reloaded.auth.user).toEqual(user);
  });

  it("a user stored for another token isn't this one", async () => {
    await popupLogin(newApp());
    localStorage.setItem("bazaar_token", "another-token");
    const app = newApp();
    expect(app.auth.status).toBe("loggingIn");
    expect(app.auth.user).toBeNull();
  });

  it("a redirect login drops its code from the address bar", async () => {
    vi.spyOn(window, "open").mockReturnValue(fakePopup() as never);
    void newApp().login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    const params = await redirectParams();

    history.replaceState({ route: 1 }, "", `/lists${params}&keep=1#top`);
    const onLogin = vi.fn(async () => {});
    const app = newApp({ onLogin });
    expect(app.auth.status).toBe("loggingIn");
    expect(location.search).toBe("?keep=1");
    expect(location.pathname + location.hash).toBe("/lists#top");
    expect(history.state).toEqual({ route: 1 });

    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(app.auth.status).toBe("loggedIn");
  });

  it("a failed login is logged out again, and its error has a type", async () => {
    const onLoginError = vi.fn(async () => {});
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const app = newApp({ onLoginError });
    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    answerFromPopup(
      app,
      popup,
      `?code=nope&state=${localStorage.getItem(STATE)}`,
    );
    await login;

    expect(app.auth.status).toBe("loggedOut");
    const error = onLoginError.mock.calls[0]![2] as BazaarError;
    expect(error.type).toBe(ErrorTypes.Unspecified);
    expect(error.message).toBe(onLoginError.mock.calls[0]![1]);
  });

  it("a failed login over a logged in user leaves that user logged in", async () => {
    await popupLogin(newApp());
    vi.restoreAllMocks();
    const app = newApp({ onLoginError: async () => {} });
    const user = app.auth.user;
    await vi.waitFor(() => expect(app.isConnected()).toBe(true));

    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup as never);
    const login = app.login();
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    answerFromPopup(
      app,
      popup,
      `?code=nope&state=${localStorage.getItem(STATE)}`,
    );
    await login;

    await vi.waitFor(() => expect(app.auth.status).toBe("loggedIn"));
    expect(app.auth.user).toEqual(user);
  });

  describe("logging out", () => {
    it("reloads the page by default", async () => {
      const client = await createTestClient();
      const reload = vi.fn();
      vi.spyOn(window, "location", "get").mockReturnValue({
        ...window.location,
        reload,
      } as Location);
      client.bzr.logOut();
      expect(client.bzr.auth.status).toBe("loggedOut");
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    });

    it("without a reload closes the connection and tells listeners", async () => {
      await popupLogin(newApp());
      const reload = vi.fn();
      vi.spyOn(window, "location", "get").mockReturnValue({
        ...window.location,
        reload,
      } as Location);
      const app = newApp({ reloadOnLogOut: false });
      await vi.waitFor(() => expect(app.isConnected()).toBe(true));
      const changes: AuthSnapshot[] = [];
      app.auth.onChange((state) => changes.push(state));

      app.logOut();

      expect(changes).toEqual([{ status: "loggedOut", user: null }]);
      await vi.waitFor(() => expect(app.isConnected()).toBe(false));
      expect(reload).not.toHaveBeenCalled();
      expect(newApp().auth.status).toBe("loggedOut");
      await expect(app.social.getUser()).rejects.toThrow(
        "Uninitialized data API",
      );
    });

    it("waits for the SDK's own steps before closing, with the user gone", async () => {
      await popupLogin(newApp());
      const app = newApp({ reloadOnLogOut: false });
      await vi.waitFor(() => expect(app.isConnected()).toBe(true));
      await app.social.getUsers([app.auth.user!.id, "nobody"]);
      const seen: unknown[] = [];
      let finish!: () => void;
      app.beforeLogOut(async () => {
        seen.push(app.auth.status, app.isConnected());
        await new Promise<void>((resolve) => (finish = resolve));
      });

      app.logOut();
      await vi.waitFor(() => expect(seen).toEqual(["loggedOut", true]));
      await new Promise((r) => setTimeout(r, 200));
      expect(app.isConnected()).toBe(true);
      finish();
      await vi.waitFor(() => expect(app.isConnected()).toBe(false));
    });

    it("and logging in again works", async () => {
      await popupLogin(newApp());
      const app = newApp({ reloadOnLogOut: false });
      await vi.waitFor(() => expect(app.isConnected()).toBe(true));
      app.logOut();
      await vi.waitFor(() => expect(app.isConnected()).toBe(false));
      vi.restoreAllMocks();

      await popupLogin(app);

      expect(app.auth.status).toBe("loggedIn");
      expect(app.isConnected()).toBe(true);
    });
  });
});
