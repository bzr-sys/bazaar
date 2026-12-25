import { afterEach, describe, expect, it, vi } from "vitest";

const DASHBOARD = "https://cloud.example.test";
const loginSite = vi.hoisted(() => vi.fn());
const loggedIn = vi.hoisted(() => vi.fn());

vi.mock("@/extensions", () => ({
  extensions: { loginSite, accountBusy: () => false },
}));
vi.mock("@/utils/token", async (real) => ({
  ...(await real<object>()),
  isLoggedIn: loggedIn,
}));

import router from "./index";

const CONNECT =
  "/connect?client_id=bzr-cli&redirect_uri=http%3A%2F%2F127.0.0.1%3A4000%2Fcallback&state=s";

describe("router: logged out", () => {
  const replace = vi.fn();

  function at(origin: string) {
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      origin,
      replace,
    } as Location);
  }

  afterEach(() => {
    vi.restoreAllMocks();
    replace.mockReset();
  });

  // The CLI's consent page is at the server's host; the login is on another site
  it("opens the page on the login site when that is another one", async () => {
    loggedIn.mockReturnValue(false);
    loginSite.mockResolvedValue(DASHBOARD);
    at("https://us.example.test");
    await router.push(CONNECT);
    expect(replace).toHaveBeenCalledWith(`${DASHBOARD}${CONNECT}`);
  });

  it("logs in here on the login site itself", async () => {
    loggedIn.mockReturnValue(false);
    loginSite.mockResolvedValue(DASHBOARD);
    at(DASHBOARD);
    await router.push(CONNECT);
    expect(replace).not.toHaveBeenCalled();
    expect(router.currentRoute.value.name).toBe("login");
  });
});
