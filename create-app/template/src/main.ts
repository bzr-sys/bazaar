import { createApp } from "vue";
import { registerSW } from "virtual:bzr-pwa";
import App from "./App.vue";
import { update } from "./update";
import "./style.css";

createApp(App).mount("#app");

// Offline start, pushes; a new version asks before it reloads the page
void registerSW({
  onUpdate: (apply) => {
    update.value = apply;
  },
});
