<script setup lang="ts">
import { ref } from "vue";
import { useRoute } from "vue-router";
import { getHttpErrorMessage, http } from "@/http";
import { isLoggedIn } from "@/utils/token";
import { loginElsewhere } from "@/router/login-site";
import { useStateStore } from "@/stores/state";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import BaseCard from "@/components/BaseCard.vue";
import TermsPrivacy from "@/components/TermsPrivacy.vue";
import LoginFlow from "@/components/LoginFlow.vue";
import { externalAppUrl } from "@/utils";

const route = useRoute();
const store = useStateStore();

const loaded = ref(false);
const loggedIn = ref(false);
const appName = ref("");
const appUrl = ref<string | null>(null);
const ownerId = ref("");
const ownerName = ref("");
/** Why the link can't be used (it doesn't exist, or was refused) */
const problem = ref<string | null>(null);

const activateLink = async () => {
  try {
    // activate link
    const activateResp = await http.put(`/links/${route.params.linkId}`);

    if (activateResp.data.error != null) {
      problem.value = activateResp.data.error.message;
      loaded.value = true;
      return;
    }
    const appUrl = externalAppUrl(activateResp.data.redirectURL);
    if (appUrl === null) {
      const errorMessage = "App URL is not valid";
      store.addAlert(errorMessage);
      loaded.value = true;
      return;
    }

    window.location.href = appUrl;
    return;
  } catch (e) {
    // Suppress the error. No need to do anything.
    console.log("Unknown error:", e);
  }
};

/**
 * A link opened on another site than the one logins are on: open it there.
 * True if leaving.
 */
async function toDashboard(): Promise<boolean> {
  const there = await loginElsewhere(route.fullPath);
  if (there == null) return false;
  window.location.replace(there);
  return true;
}

void (async () => {
  loggedIn.value = isLoggedIn();
  if (!loggedIn.value && (await toDashboard())) return;
  if (loggedIn.value) {
    await activateLink();
    if (problem.value != null) return;
  }

  // Not logged in or not authorized, request scopes
  let linkResp;
  try {
    linkResp = await http.get(`/links/${route.params.linkId}`);
  } catch (e) {
    problem.value = getHttpErrorMessage(e);
    loaded.value = true;
    return;
  }

  if (linkResp.data.error != null) {
    problem.value = linkResp.data.error.message;
    loaded.value = true;
    return;
  }
  const linkInfo = linkResp.data.data;
  ownerId.value = linkInfo.ownerId;
  ownerName.value = linkInfo.ownerName;
  appName.value = linkInfo.appName;
  appUrl.value = externalAppUrl(linkInfo.appUrl);

  loaded.value = true;
  return;
})();

async function doLogin(): Promise<void> {
  await activateLink();
}
</script>

<template>
  <div class="mx-auto max-w-sm pt-10 sm:pt-20">
    <BaseCard>
      <LoadingIndicator v-if="!loaded" />
      <template v-else-if="problem != null">
        <h1 class="text-xl font-semibold">This link doesn't work</h1>
        <p class="text-sm opacity-80">{{ problem }}</p>
      </template>
      <template v-else>
        <template v-if="loggedIn">
          <h1 class="text-xl font-semibold">Activated link</h1>
          <a v-if="appUrl" class="btn btn-primary" :href="appUrl"
            >Go To {{ appName }}</a
          >
        </template>
        <template v-else>
          <h1 class="text-xl font-semibold">
            Log In <span class="text-primary font-normal">or</span> Sign Up
          </h1>
          <p class="text-sm opacity-80">
            <strong>{{ ownerName }}</strong> created this link to share a
            <strong>{{ appName }}</strong> resource.
          </p>
          <p class="pb-2 text-sm opacity-60">
            Log in with your Bazaar account to continue.
          </p>
          <LoginFlow :do-login="doLogin" />
        </template>
      </template>
    </BaseCard>
    <TermsPrivacy />
  </div>
</template>

<style scoped></style>
