import { describe, expect, it } from "vitest";
import {
  AUTH_POPUP_MESSAGE,
  authPopupUrl,
  isAuthCompleteMessage,
} from "@/utils/auth-popup";

describe("auth popup", () => {
  it("opens a same-origin login page that will start AuthKit", () => {
    expect(
      authPopupUrl(
        "https://dashboard.example.test/m/org?hasOnMessage",
        "https://dashboard.example.test",
      ),
    ).toBe(
      "https://dashboard.example.test/login?redirectedFrom=%2Fm%2Forg%3FhasOnMessage&authPopup=1",
    );
  });

  it("accepts only a completed auth-popup message", () => {
    expect(
      isAuthCompleteMessage({ type: AUTH_POPUP_MESSAGE, token: "tok" }),
    ).toBe(true);
    expect(isAuthCompleteMessage({ type: AUTH_POPUP_MESSAGE, token: "" })).toBe(
      false,
    );
    expect(
      isAuthCompleteMessage({ command: "calculateSubFramePositioning" }),
    ).toBe(false);
    expect(
      isAuthCompleteMessage({
        type: AUTH_POPUP_MESSAGE,
        token: "tok",
        logoutUrl: "https://auth.example/logout",
      }),
    ).toBe(true);
    expect(
      isAuthCompleteMessage({
        type: AUTH_POPUP_MESSAGE,
        token: "tok",
        logoutUrl: 1,
      }),
    ).toBe(false);
  });
});
