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
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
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
});
