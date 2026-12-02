import { afterEach, describe, expect, it, vi } from "vitest";
import { postToModalHost } from "@/utils/modal-host";

describe("postToModalHost", () => {
  afterEach(() => {
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: null,
    });
  });

  it("posts a selection to the window that opened the popup", () => {
    const opener = { postMessage: vi.fn() };
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: opener,
    });

    postToModalHost("team-1");

    expect(opener.postMessage).toHaveBeenCalledWith("team-1", "*");
  });

  it("refuses to post when the page is not embedded", () => {
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: null,
    });
    expect(() => postToModalHost("team-1")).toThrow(/host window/);
  });
});
