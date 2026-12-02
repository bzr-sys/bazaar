import { describe, expect, it } from "vitest";
import { externalAppUrl, isHttpUrl } from "@/utils";

describe("externalAppUrl", () => {
  it("opens a registered hostname by adding https", () => {
    expect(externalAppUrl("cloud.koreroapp.com")).toBe(
      "https://cloud.koreroapp.com/",
    );
  });

  it("keeps an absolute http or https url", () => {
    expect(externalAppUrl("https://cloud.koreroapp.com")).toBe(
      "https://cloud.koreroapp.com/",
    );
    expect(externalAppUrl("http://localhost:3000/app")).toBe(
      "http://localhost:3000/app",
    );
  });

  it("returns null when there is no usable external url", () => {
    expect(externalAppUrl("")).toBeNull();
    expect(externalAppUrl("   ")).toBeNull();
    expect(externalAppUrl(undefined)).toBeNull();
    expect(externalAppUrl("/apps/abc")).toBeNull();
    expect(externalAppUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("isHttpUrl", () => {
  it("accepts absolute http and https urls", () => {
    expect(isHttpUrl("https://app.example.com/cb?code=c")).toBe(true);
    expect(isHttpUrl("http://localhost:3000/cb")).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    " javascript:alert(1)",
    "java\tscript:alert(1)",
    "javascript:alert(1)//?code=c",
    "data:text/html,x",
    "blob:https://app.example.com/id",
    "myapp://callback",
    "app.example.com",
    "/relative",
    "",
  ])("refuses %j", (url) => {
    expect(isHttpUrl(url)).toBe(false);
  });
});
