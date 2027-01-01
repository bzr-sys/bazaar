import { describe, it, expect, afterEach } from "vitest";
import { BazaarApp } from "../../src/index";

/** The app ID and server a `BazaarApp` uses */
const used = (bzr: BazaarApp) =>
  bzr as unknown as { appId: string; bazaarUri: string };

describe("app ID and server from the page", () => {
  afterEach(() => {
    document.head.innerHTML = "";
  });
  const meta = (name: string, content: string) => {
    const el = document.createElement("meta");
    el.name = name;
    el.content = content;
    document.head.append(el);
  };

  it("takes <meta name=bazaar-app-id> and bazaar-server without options", () => {
    meta("bazaar-app-id", "from-page");
    meta("bazaar-server", "http://server.test");
    const bzr = new BazaarApp({ loginRedirectUri: location.origin });
    expect(used(bzr).appId).toBe("from-page");
    expect(used(bzr).bazaarUri).toBe("http://server.test");
  });

  it("prefers options", () => {
    meta("bazaar-app-id", "from-page");
    meta("bazaar-server", "http://server.test");
    const bzr = new BazaarApp({
      appId: "from-options",
      bazaarUri: "http://options.test",
      loginRedirectUri: location.origin,
    });
    expect(used(bzr).appId).toBe("from-options");
    expect(used(bzr).bazaarUri).toBe("http://options.test");
  });

  it("refuses to start without an app ID; an empty meta is none", () => {
    meta("bazaar-app-id", "");
    expect(() => new BazaarApp({ loginRedirectUri: location.origin })).toThrow(
      'No app ID: pass `appId`, or set it in <meta name="bazaar-app-id" content="…">',
    );
  });
});
