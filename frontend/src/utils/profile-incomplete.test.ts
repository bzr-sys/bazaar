import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { profileIncompleteErrorType } from "@bzr/bazaar-server/utils/profile.js";
import {
  isProfileIncompleteResponse,
  sendToOnboarding,
} from "@/utils/profile-incomplete";

const ORIGIN = "http://localhost:3377";

describe("isProfileIncompleteResponse", () => {
  it("recognises the server's unfinished-profile answer", () => {
    expect(
      isProfileIncompleteResponse({
        status: 403,
        data: { type: profileIncompleteErrorType, message: "Finish" },
      }),
    ).toBe(true);
  });

  it.each([
    ["another 403", { status: 403, data: { message: "Not an admin" } }],
    ["a 401", { status: 401, data: { type: profileIncompleteErrorType } }],
    ["no response", undefined],
    ["an empty body", { status: 403, data: "" }],
  ])("ignores %s", (_label, response) => {
    expect(isProfileIncompleteResponse(response)).toBe(false);
  });
});

describe("sendToOnboarding", () => {
  let fakeLocation: { href: string; origin: string; pathname: string };
  const realLocation = window.location;

  function at(path: string) {
    const url = new URL(path, ORIGIN);
    fakeLocation = { href: url.href, origin: ORIGIN, pathname: url.pathname };
    Object.defineProperty(window, "location", {
      value: fakeLocation,
      configurable: true,
    });
  }

  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: realLocation,
      configurable: true,
    });
  });

  it("goes to onboarding and comes back to the refused page", () => {
    at("/l/link-1");

    sendToOnboarding();

    expect(fakeLocation.href).toBe("/onboarding");
    expect(sessionStorage.getItem("authReturnTo")).toBe(`${ORIGIN}/l/link-1`);
  });

  it("does nothing on the onboarding page itself", () => {
    at("/onboarding");

    sendToOnboarding();

    expect(fakeLocation.href).toBe(`${ORIGIN}/onboarding`);
    expect(sessionStorage.getItem("authReturnTo")).toBeNull();
  });
});
