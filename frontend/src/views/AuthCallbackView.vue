<script setup lang="ts">
import { onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useStateStore } from "@/stores/state";
import { getHttpErrorMessage, http } from "@/http";
import {
  AUTH_NONCE_STORAGE_KEY,
  AUTH_PEER_STORAGE_KEY,
  resumeAfterLogin,
} from "@/utils/auth-popup";

const route = useRoute();
const router = useRouter();
const store = useStateStore();

onMounted(async () => {
  const code = route.query.code as string;
  const state = route.query.state as string;
  const nonce = sessionStorage.getItem(AUTH_NONCE_STORAGE_KEY);
  sessionStorage.removeItem(AUTH_NONCE_STORAGE_KEY);
  // A login at a peer server: the one this tab sent the user to
  const peer = sessionStorage.getItem(AUTH_PEER_STORAGE_KEY);
  sessionStorage.removeItem(AUTH_PEER_STORAGE_KEY);

  if (!code) {
    store.addAlert("Authentication failed. No authorization code received.");
    void router.push({ name: "login" });
    return;
  }

  try {
    const response = await http.post("/auth/callback", {
      code,
      state,
      nonce,
      ...(peer != null && { peer }),
    });
    const { token, needsOnboarding, apiUrl, logoutUrl } = response.data;

    store.login(token, apiUrl, logoutUrl);

    // Onboarding finishes the login. A popup must not hand the token to its
    // opener before then, or the app resumes with no handle or name.
    if (needsOnboarding === true) {
      void router.push({ name: "onboarding" });
      return;
    }

    if (!resumeAfterLogin(token)) void router.push({ path: "/" });
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
    void router.push({ name: "login" });
  }
});
</script>

<template>
  <div class="mx-auto max-w-md pt-20 text-center">
    <span class="loading loading-spinner" aria-hidden="true"></span>
    <p class="pt-2 text-sm opacity-70">Completing sign in...</p>
  </div>
</template>
