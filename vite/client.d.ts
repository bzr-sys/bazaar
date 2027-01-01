// `/// <reference types="@bzr/vite/client" />` in your vite-env.d.ts
declare module "virtual:bzr-pwa" {
  /**
   * Register the app's service worker (in a build; in dev there's none).
   * `onUpdate` hears of a new version waiting: call `apply` (e.g. from an
   * "Update" button) to switch to it and reload. Without it, the new
   * version starts once every tab of the app is closed
   */
  export function registerSW(options?: {
    onUpdate?: (apply: () => void) => void;
  }): Promise<ServiceWorkerRegistration | undefined>;
}
