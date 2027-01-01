<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { authReturnToNavigate, authReturnToStore } from "@/utils/auth-return";
import {
  AUTH_NONCE_STORAGE_KEY,
  AUTH_PEER_STORAGE_KEY,
  AUTH_POPUP_STORAGE_KEY,
  authPopupFeatures,
  authPopupUrl,
  isAuthCompleteMessage,
  isEmbeddedFrame,
} from "@/utils/auth-popup";
const props = defineProps<{
  doLogin: () => void;
  /** Instead of a login here: what a peer's user does at their server */
  atPeer?: (server: string) => Promise<void>;
}>();

const store = useStateStore();
const route = useRoute();

const authMethod = ref<"workos" | "oidc" | "dev" | "none" | null>(null);
/** Login on the provider's page: WorkOS AuthKit or an OpenID provider */
const redirects = () =>
  authMethod.value === "workos" || authMethod.value === "oidc";
const loading = ref(true);
/** This server takes logins of its peers' users (peer/login.ts) */
const peers = ref(false);
const peerServer = ref("");

// Dev login state
const email = ref("");
const loginButtonText = ref("Log In or Sign Up");

let authPopupWindow: Window | null = null;
let authPopupPoll: number | undefined;

function stopAuthPopupWatch() {
  if (authPopupPoll !== undefined) {
    window.clearInterval(authPopupPoll);
    authPopupPoll = undefined;
  }
  window.removeEventListener("message", onAuthPopupMessage);
}

function onAuthPopupMessage(event: MessageEvent) {
  if (event.origin !== window.location.origin) return;
  if (authPopupWindow && event.source !== authPopupWindow) return;
  if (!isAuthCompleteMessage(event.data)) return;
  stopAuthPopupWatch();
  store.login(event.data.token, event.data.apiUrl, event.data.logoutUrl);
  const returnTo = sessionStorage.getItem("authReturnTo");
  sessionStorage.removeItem("authReturnTo");
  const target = authReturnToNavigate(returnTo, window.location.origin);
  window.location.href = target ?? "/";
}

onMounted(async () => {
  try {
    const response = await http.get("/auth/config");
    authMethod.value = response.data.method;
    peers.value = response.data.peers === true;
  } catch {
    // Fallback to dev if config endpoint fails
    authMethod.value = "dev";
  }
  if (redirects() && route.query.authPopup === "1") {
    await redirectAuthPopup();
    return;
  }
  loading.value = false;
});

onUnmounted(() => {
  stopAuthPopupWatch();
});

async function redirectAuthPopup(): Promise<void> {
  try {
    sessionStorage.setItem(AUTH_POPUP_STORAGE_KEY, "1");
    sessionStorage.setItem(
      "authReturnTo",
      authReturnToStore(window.location.href),
    );
    await goToAuthKit();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
    loading.value = false;
  }
}

function startWorkOSLogin(): void {
  // Resume OAuth, link, or management pages after WorkOS. The login page is
  // not a return target — storing it sent a successful sign-in back to the
  // login form.
  const returnTo = authReturnToStore(window.location.href);
  sessionStorage.setItem("authReturnTo", returnTo);

  // AuthKit sends frame-ancestors that exclude this app. A framed login
  // (the old management iframe) must open AuthKit as its own window.
  if (isEmbeddedFrame()) {
    stopAuthPopupWatch();
    const popup = window.open(
      authPopupUrl(returnTo, window.location.origin),
      "bazaar-authkit",
      authPopupFeatures(),
    );
    if (!popup) {
      store.addAlert("Allow pop-ups to sign in.");
      return;
    }
    authPopupWindow = popup;
    window.addEventListener("message", onAuthPopupMessage);
    authPopupPoll = window.setInterval(() => {
      if (authPopupWindow?.closed === true) stopAuthPopupWatch();
    }, 400);
    return;
  }

  void continueWorkOSRedirect();
}

/** The callback in this tab proves with the nonce that it started here */
async function goToAuthKit(): Promise<void> {
  const response = await http.get(`/auth/${authMethod.value}`);
  sessionStorage.setItem(AUTH_NONCE_STORAGE_KEY, response.data.nonce);
  // Not a peer login: one left unfinished mustn't name its server
  sessionStorage.removeItem(AUTH_PEER_STORAGE_KEY);
  window.location.href = response.data.url;
}

async function continueWorkOSRedirect(): Promise<void> {
  try {
    await goToAuthKit();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

/**
 * A user of another server logs in there: it sends them back here. They
 * name their account (email or `name@server`), or their server
 */
async function startPeerLogin(): Promise<void> {
  const typed = peerServer.value.trim();
  try {
    store.removeAllAlerts();
    // An account in the body, so no log has it
    const response = typed.includes("@")
      ? await http.post("/auth/peer", { account: typed })
      : await http.get("/auth/peer", {
          params: {
            // The server as its origin: what its answer names it by
            server: new URL(
              /^https?:\/\//i.test(typed) ? typed : `https://${typed}`,
            ).origin,
          },
        });
    // The user's server, found
    if (props.atPeer != null) {
      await props.atPeer(response.data.server);
      return;
    }
    sessionStorage.setItem(
      "authReturnTo",
      authReturnToStore(window.location.href),
    );
    sessionStorage.setItem(AUTH_NONCE_STORAGE_KEY, response.data.nonce);
    sessionStorage.setItem(AUTH_PEER_STORAGE_KEY, response.data.server);
    window.location.href = response.data.url;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function submitDevLogin(doLogin: () => void): Promise<void> {
  loginButtonText.value = "Signing in...";
  try {
    store.removeAllAlerts();
    const response = await http.post("/auth/dev-login", {
      email: email.value,
    });
    if (response.data?.token != null) {
      store.login(response.data.token, response.data.apiUrl);
      if (
        response.data.requiresHandle === true ||
        response.data.requiresName === true
      ) {
        // Onboarding resumes OAuth, link, or management pages from
        // authReturnTo, like the WorkOS callback does.
        sessionStorage.setItem(
          "authReturnTo",
          authReturnToStore(window.location.href),
        );
        window.location.href = `/onboarding`;
        return;
      }
      doLogin();
    } else {
      store.addAlert("Something went wrong. No token found.");
    }
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  loginButtonText.value = "Log In or Sign Up";
}
</script>

<template>
  <div v-if="loading" class="text-center py-4">Loading...</div>

  <!-- The provider's page: WorkOS AuthKit or an OpenID provider -->
  <div v-else-if="authMethod === 'workos' || authMethod === 'oidc'">
    <button class="btn btn-primary w-full" @click="startWorkOSLogin">
      Sign In
    </button>
  </div>

  <div v-else-if="authMethod === 'none'" class="text-center py-4">
    Sign-in is not available.
  </div>

  <!-- Dev login (non-production) -->
  <form v-else @submit.prevent="submitDevLogin(doLogin)">
    <div class="pb-4">
      <label class="label" for="email">Email</label>
      <input id="email" class="input" type="email" v-model="email" required />
    </div>

    <button class="btn btn-primary w-full" type="submit">
      {{ loginButtonText }}
    </button>
  </form>

  <!-- A user of another server (a peer) -->
  <form
    v-if="!loading && peers"
    class="mt-4 border-t border-[var(--color-line)] pt-4"
    @submit.prevent="startPeerLogin"
  >
    <label class="label" for="peer-server">Account on another server?</label>
    <div class="flex flex-col gap-2 sm:flex-row">
      <input
        id="peer-server"
        v-model="peerServer"
        class="input min-w-0 sm:flex-1"
        type="text"
        inputmode="email"
        autocapitalize="off"
        placeholder="Email, name@server or server"
        required
      />
      <button class="btn" type="submit">Sign in there</button>
    </div>
  </form>
</template>

<style scoped></style>
