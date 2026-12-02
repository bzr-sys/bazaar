import { createApp } from "vue";
import { createPinia } from "pinia";

import RootApp from "./RootApp.vue";
import router from "./router";
import { setExtensions, type DashboardExtensions } from "./extensions";

/**
 * Mounts the dashboard, with what a deployment adds (`extensions.ts`). The
 * caller imports the styles: `app.css`, or its own that imports it.
 */
export function startDashboard(added?: DashboardExtensions): void {
  setExtensions(added);
  // Before the first navigation, which `app.use(router)` starts
  for (const route of added?.routes ?? []) router.addRoute(route);

  const app = createApp(RootApp);
  app.use(createPinia());
  app.use(router);
  app.mount("#app");
}
