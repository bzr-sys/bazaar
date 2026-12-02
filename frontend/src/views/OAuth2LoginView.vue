<script setup lang="ts">
import HandleText from "../components/HandleText.vue";
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import { getHttpErrorMessage, http } from "@/http";
import { extensions } from "@/extensions";
import { useStateStore } from "@/stores/state";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import LogoIconSVG from "@/components/LogoIconSVG.vue";
import TermsPrivacy from "@/components/TermsPrivacy.vue";
import LoginFlow from "@/components/LoginFlow.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { isHttpUrl, logoutUtil } from "@/utils";
import { isLoggedIn } from "@/utils/token";

const route = useRoute();
const store = useStateStore();

const loaded = ref(false);
const loggedIn = ref(false);
const appName = ref("");
const authorizeButtonText = ref("Authorize");
const error = ref("");

let queryComplete = true;

const WHATS_BAZAAR_URL = "https://www.bzr.dev/for-users";

/** What a new user gets from this account, under the sign-in button */
const benefits = [
  { strong: "One account for every Bazaar app.", rest: "" },
  {
    strong: "Your data sits in your Bazaar account,",
    rest: " not on the app maker's servers.",
  },
  {
    strong: "This app only gets its own space.",
    rest: " It can't see your other apps' data.",
  },
  { strong: "Download or delete each app's data anytime.", rest: "" },
];

watch(loggedIn, () => {
  store.removeAllAlerts();
});

watch(error, (newError) => {
  if (newError) {
    console.error(newError);
    store.addAlert(newError);
  }
});

/** Missing, repeated or empty */
function badParam(name: string): boolean {
  const value = route.query[name];
  return typeof value !== "string" || value === "";
}

if (badParam("client_id")) {
  queryComplete = false;
  error.value = "Missing or malformed client_id query parameters.";
  loaded.value = true;
}
if (badParam("redirect_uri")) {
  queryComplete = false;
  error.value = "Missing or malformed redirect_uri query parameters.";
  loaded.value = true;
}
if (badParam("response_type")) {
  queryComplete = false;
  error.value = "Missing or malformed response_type query parameters.";
  loaded.value = true;
}
if (badParam("state")) {
  queryComplete = false;
  error.value = "Missing or malformed state query parameters.";
  loaded.value = true;
}
if (badParam("scope")) {
  queryComplete = false;
  error.value = "Missing or malformed scope query parameters.";
  loaded.value = true;
}
if (badParam("code_challenge")) {
  queryComplete = false;
  error.value = "Missing or malformed code_challenge query parameters.";
  loaded.value = true;
}
if (badParam("code_challenge_method")) {
  queryComplete = false;
  error.value = "Missing or malformed code_challenge_method query parameters.";
  loaded.value = true;
}

/** Back to the app. Stored redirect URIs can predate the server's check. */
function redirectToApp(url: string): void {
  if (!isHttpUrl(url)) {
    error.value = "This app's redirect URI is not valid.";
    authorizeButtonText.value = "Authorize";
    loaded.value = true;
    return;
  }
  // A deployment may add to it, for the app's login to pass on to its server
  const back = new URL(url);
  extensions?.appReturn(back);
  window.location.href = back.href;
}

const checkAuthorization = async () => {
  try {
    // Check if app has already been authorized.
    const appAuthResp = await http.get(
      `/oauth2/app_authorization/${route.query.client_id}`,
    );

    if (appAuthResp.data.error != null) {
      // No authorization. Ask user.
      return;
    }

    // Already authorized this app, so lets get the code.
    const authResp = await http.post("/oauth2/authorize", route.query);

    if (authResp.data.error != null) {
      // An  error occurred. Log error.
      console.error(authResp.data.error.message);
      loaded.value = true;
      return;
    }

    // Successfully authorized the app, redirect back to app
    if (authResp.data.redirectURL != null) {
      redirectToApp(authResp.data.redirectURL);
      return;
    }
  } catch (e) {
    // Accepting the login request failed, token might be invalid.
    // Suppress the error. No need to do anything.
    console.log("Unknown error:", e);
  }
};

void (async () => {
  if (!queryComplete) {
    // Arguably we should not even run this function but I like avoiding indents...
    return;
  }

  loggedIn.value = isLoggedIn();
  if (loggedIn.value) {
    await checkAuthorization();
    if (error.value !== "") {
      return;
    }
  }

  // Not logged in or not authorized, request scopes
  let appResp;
  try {
    appResp = await http.get(`/oauth2/app/${route.query.client_id}`);
  } catch (e) {
    error.value = getHttpErrorMessage(e);
    loaded.value = true;
    return;
  }

  if (appResp.data.error != null) {
    // An error occurred. Show error.
    error.value = appResp.data.error.message;
    loaded.value = true;
    return;
  }
  const app = appResp.data.data;
  appName.value = app.name;
  loaded.value = true;
  return;
})();

async function doLogin(): Promise<void> {
  await checkAuthorization();
  loggedIn.value = true;
}

async function submitAuthorize(): Promise<void> {
  store.removeAllAlerts();
  authorizeButtonText.value = "Authorizing...";
  try {
    const authResp = await http.post("/oauth2/authorize", route.query);

    if (authResp.data.error != null) {
      // An error occurred. Show error.
      error.value = authResp.data.error.message;
      loaded.value = true;
      return;
    }

    authorizeButtonText.value = "Authorized!";

    // Successfully authorized the app, redirect back to app
    if (authResp.data.redirectURL != null) {
      redirectToApp(authResp.data.redirectURL);
      return;
    }
  } catch (e) {
    console.error(
      "Error handling OAuth consent request",
      getHttpErrorMessage(e),
    );
  }
}
</script>

<template>
  <div
    class="mx-auto flex max-w-[400px] flex-col items-center gap-4 pt-5 pb-10 sm:gap-[22px] sm:pt-14"
  >
    <LogoIconSVG class="h-8 w-auto sm:h-10" />
    <div class="w-full">
      <section
        class="flex flex-col gap-4 rounded-box border border-[var(--color-line)] bg-base-300 p-[22px] sm:p-7"
      >
        <LoadingIndicator v-if="!loaded" />
        <template v-else-if="loggedIn">
          <h1
            class="text-[22px] leading-tight font-bold tracking-tight text-strong"
          >
            Authorize {{ appName }}
          </h1>
          <p class="-mt-1.5 text-sm text-muted">
            Continue with your Bazaar account.
          </p>
          <div
            v-if="store.info.handle"
            class="flex items-center gap-2.5 rounded-lg bg-neutral px-3 py-2"
          >
            <AvatarInitials
              :name="store.info.name || store.info.handle"
              size="md"
            />
            <div class="min-w-0 flex-1 text-sm leading-snug">
              <div class="truncate text-strong">
                {{ store.info.name }}
              </div>
              <div class="truncate font-mono text-xs text-muted">
                <HandleText :handle="store.info.handle" />
              </div>
            </div>
            <button
              class="cursor-pointer text-[13px] text-muted hover:text-strong"
              type="button"
              @click="logoutUtil"
            >
              Not you?
            </button>
          </div>
          <form @submit.prevent="submitAuthorize">
            <button class="btn btn-primary w-full" type="submit">
              {{ authorizeButtonText }}
            </button>
          </form>
          <p
            class="flex items-start gap-2.5 border-t border-[var(--color-line)] pt-3.5 text-sm leading-snug"
          >
            <span
              aria-hidden="true"
              class="mt-0.5 size-3.5 shrink-0 rounded-[4px] bg-secondary"
            ></span>
            <span
              ><span class="text-strong"
                >{{ appName }} gets its own space in your account.</span
              ><span class="text-muted">
                It can't see your other apps' data.</span
              ></span
            >
          </p>
          <a
            :href="WHATS_BAZAAR_URL"
            target="_blank"
            class="text-sm text-primary no-underline hover:text-secondary"
            >What's Bazaar? &rarr;</a
          >
        </template>
        <template v-else>
          <div v-if="appName" class="flex items-center gap-2.5">
            <AvatarInitials :name="appName" size="sm" />
            <span class="text-[13px] text-muted"
              >{{ appName }} uses Bazaar to sign you in</span
            >
          </div>
          <h1
            class="text-2xl leading-tight font-bold tracking-tight text-strong"
          >
            Log in or sign up
          </h1>
          <p class="-mt-1.5 text-[15px] text-muted">
            Use your Bazaar account to log in to
            <strong class="text-strong">{{ appName }}</strong
            >.
          </p>

          <LoginFlow :do-login="doLogin" />

          <div
            class="flex flex-col gap-3.5 border-t border-[var(--color-line)] pt-4"
          >
            <ul class="flex flex-col gap-2.5 text-[15px] leading-snug">
              <li
                v-for="b in benefits"
                :key="b.strong"
                class="flex items-start gap-2.5"
              >
                <span
                  aria-hidden="true"
                  class="mt-1 size-3.5 shrink-0 rounded-[4px] bg-secondary"
                ></span>
                <span
                  ><span class="text-strong">{{ b.strong }}</span
                  ><span v-if="b.rest" class="text-muted">{{
                    b.rest
                  }}</span></span
                >
              </li>
            </ul>
            <a
              :href="WHATS_BAZAAR_URL"
              target="_blank"
              class="text-sm text-primary no-underline hover:text-secondary"
              >What's Bazaar? &rarr;</a
            >
          </div>
        </template>
      </section>
      <TermsPrivacy />
    </div>
  </div>
</template>

<style scoped></style>
