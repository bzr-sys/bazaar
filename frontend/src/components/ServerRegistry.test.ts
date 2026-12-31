import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/http", () => ({
  http: { get, post, defaults: { headers: { common: {} } } },
  getHttpErrorMessage: () => "error",
}));

import ServerRegistry from "./ServerRegistry.vue";

const settle = async () => {
  for (let i = 0; i < 5; i++) await nextTick();
};

describe("ServerRegistry", () => {
  let host: HTMLDivElement;
  let app: App;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    get.mockReset();
    post.mockReset();
  });

  const mount = async () => {
    host = document.createElement("div");
    document.body.append(host);
    app = createApp(ServerRegistry);
    app.use(createPinia());
    app.mount(host);
    await settle();
  };

  it("shows nothing to a user who isn't this server's admin", async () => {
    const response = {
      status: 403,
      statusText: "",
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() },
    };
    get.mockRejectedValue(
      new AxiosError("403", "ERR", undefined, undefined, response),
    );
    await mount();
    expect(host.textContent).toBe("");
  });

  it("joins a registry with its code", async () => {
    get.mockResolvedValue({ data: { registry: null } });
    post.mockResolvedValue({ data: { registry: "https://r.example" } });
    await mount();
    expect(host.textContent).toContain("in no registry");
    const [url, code] = host.querySelectorAll("input");
    url!.value = "https://r.example";
    url!.dispatchEvent(new Event("input"));
    code!.value = "k7f3";
    code!.dispatchEvent(new Event("input"));
    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await settle();
    expect(post).toHaveBeenCalledWith("/registry", {
      registry: "https://r.example",
      code: "k7f3",
    });
    expect(host.textContent).toContain("in the registry at https://r.example");
  });
});
