import { describe, it, expect, vi, afterEach } from "vitest";
import { Auth } from "../../src/auth/index";
import { LoginType } from "../../src/types/index";

const auth = () =>
  new Auth(
    { appId: "a", bazaarUri: "http://x", loginRedirectUri: location.origin },
    async () => {},
    async () => {},
  );

describe("login", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const popup = () => {
    const open = vi.fn(() => ({ closed: true, focus: vi.fn() }));
    vi.stubGlobal("open", open);
    return open;
  };
  const installed = (matches: boolean) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: matches && query === "(display-mode: standalone)",
    }));

  /** Where the page goes */
  const redirect = () => {
    const href = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      origin: location.origin,
      set href(url: string) {
        href(url);
      },
    } as Location);
    return href;
  };

  it("in a browser tab opens a popup", async () => {
    installed(false);
    const open = popup();
    await auth().login();
    expect(open).toHaveBeenCalledOnce();
  });

  it("installed on the device goes by redirect, as a popup can't come back", async () => {
    installed(true);
    const open = popup();
    const href = redirect();
    await auth().login();
    expect(open).not.toHaveBeenCalled();
    expect(href.mock.calls[0]![0]).toMatch(/^http:\/\/x\//);
  });

  it("installed on an iPhone too", async () => {
    vi.stubGlobal("matchMedia", undefined);
    Object.defineProperty(navigator, "standalone", {
      value: true,
      configurable: true,
    });
    const open = popup();
    const href = redirect();
    await auth().login();
    delete (navigator as { standalone?: boolean }).standalone;
    expect(open).not.toHaveBeenCalled();
    expect(href).toHaveBeenCalledOnce();
  });

  it("an app that asks for a popup gets one, installed or not", async () => {
    installed(true);
    const open = popup();
    await auth().login({ type: LoginType.POPUP });
    expect(open).toHaveBeenCalledOnce();
  });

  describe("at the user's home", () => {
    const home = "https://home.example";
    /** The token endpoints asked, and the answer they give */
    const tokenEndpoint = () => {
      const asked = vi.fn(
        async (_url: string, _init?: RequestInit) =>
          new Response(
            JSON.stringify({
              access_token: "t",
              token_type: "Bearer",
              api_uri: home,
              app_uri: "http://x",
            }),
            { headers: { "Content-Type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", asked);
      return asked;
    };
    const complete = async (query: string, state: string | null = "s") => {
      if (state !== null) localStorage.setItem("bazaar_pkce_state", state);
      localStorage.setItem("bazaar_pkce_code_verifier", "v");
      const errors: string[] = [];
      const a = new Auth(
        {
          appId: "a",
          bazaarUri: "http://x",
          loginRedirectUri: location.origin,
        },
        async () => {},
        async (message) => {
          errors.push(message);
        },
      );
      await (
        a as unknown as { completeLogin: (q: string) => Promise<void> }
      ).completeLogin(query);
      return errors;
    };

    it("swaps the code there, and keeps the app's server for its market", async () => {
      const asked = tokenEndpoint();
      expect(
        await complete(`?code=c&state=s&iss=${encodeURIComponent(home)}`),
      ).toEqual([]);
      expect(String(asked.mock.calls[0]![0])).toBe(
        `${home}/api/v1/oauth2/token`,
      );
      expect(localStorage.getItem("bazaar_api_uri")).toBe(home);
      expect(localStorage.getItem("bazaar_app_uri")).toBe("http://x");
    });

    it("only for the login this app started", async () => {
      const asked = tokenEndpoint();
      expect(
        await complete(`?code=c&state=s&iss=${encodeURIComponent(home)}`, null),
      ).toEqual([`Login from an unexpected server: ${home}`]);
      expect(
        await complete(`?code=c&state=other&iss=${encodeURIComponent(home)}`),
      ).toHaveLength(1);
      expect(asked).not.toHaveBeenCalled();
      expect(localStorage.getItem("bazaar_token")).toBeNull();
    });

    it("never over plain http but on this machine", async () => {
      const asked = tokenEndpoint();
      expect(
        await complete("?code=c&state=s&iss=http%3A%2F%2Fhome.example"),
      ).toEqual(["Login from an unexpected server: http://home.example"]);
      expect(asked).not.toHaveBeenCalled();
    });

    it("the app's own server naming itself is no other server", async () => {
      const asked = tokenEndpoint();
      expect(await complete("?code=c&state=s&iss=http%3A%2F%2Fx")).toEqual([]);
      expect(String(asked.mock.calls[0]![0])).toBe(
        "http://x/api/v1/oauth2/token",
      );
    });
  });
});
