import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import TermsPrivacy from "./TermsPrivacy.vue";

describe("TermsPrivacy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names no terms without the instance's links", () => {
    vi.stubEnv("VITE_TERMS_URL", "");
    vi.stubEnv("VITE_PRIVACY_URL", "");
    expect(mount(TermsPrivacy).html()).not.toContain("<a");
  });

  it("links the instance's terms and privacy policy", () => {
    vi.stubEnv("VITE_TERMS_URL", "https://example.test/terms");
    vi.stubEnv("VITE_PRIVACY_URL", "https://example.test/privacy");
    const links = mount(TermsPrivacy)
      .findAll("a")
      .map((a) => [a.text(), a.attributes("href")]);
    expect(links).toEqual([
      ["Terms", "https://example.test/terms"],
      ["Privacy Policy", "https://example.test/privacy"],
    ]);
  });
});
