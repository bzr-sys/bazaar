import { BazaarApp } from "@bzr/bazaar";
import { ref } from "vue";

/** index.html's <meta name="…">, which @bzr/vite writes */
const meta = (name: string) =>
  document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ||
  undefined;

// The app ID: .env.development in dev; in a deploy, the ID of the app
// `bzr apps deploy` deploys to. The server: VITE_BAZAAR_SERVER, else Bazaar's
export const bzr = new BazaarApp({
  appId: meta("bazaar-app-id") ?? "",
  bazaarUri: meta("bazaar-server"),
  loginRedirectUri: location.origin + import.meta.env.BASE_URL,
});

export const loggedIn = ref(bzr.isLoggedIn());
bzr.onLogin(async () => {
  loggedIn.value = true;
});
