<script setup lang="ts">
import HandleText from "@/components/HandleText.vue";
import LogoIconSVG from "@/components/LogoIconSVG.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { logoutUtil } from "@/utils";

/**
 * Another server (a peer) asks who the user is, to log them in there: the
 * OpenID authorization endpoint, answered through POST /peer-login/authorize
 * (server/peer/provider.ts).
 */
const route = useRoute();
const store = useStateStore();

const params = [
  "client_id",
  "redirect_uri",
  "state",
  "nonce",
  "code_challenge",
  "code_challenge_method",
] as const;
const query = Object.fromEntries(
  params
    .map((p) => [p, route.query[p]] as const)
    .filter(([, v]) => typeof v === "string"),
) as Record<string, string>;

const error = ref("");
const busy = ref(false);

const peerHost = computed(() => {
  try {
    return new URL(query.client_id ?? "").host;
  } catch {
    return "";
  }
});

async function answer(allow: boolean) {
  busy.value = true;
  try {
    const res = await http.post("/peer-login/authorize", {
      ...query,
      ...(allow ? {} : { deny: true }),
    });
    // The server checked it's the peer's own
    window.location.href = res.data.redirectURL;
  } catch (e) {
    error.value = getHttpErrorMessage(e);
    busy.value = false;
  }
}
</script>

<template>
  <div
    class="mx-auto flex max-w-[400px] flex-col items-center gap-4 pt-5 pb-10 sm:gap-[22px] sm:pt-14"
  >
    <LogoIconSVG class="h-8 w-auto sm:h-10" />
    <section
      class="flex w-full flex-col gap-4 rounded-box border border-[var(--color-line)] bg-base-300 p-[22px] sm:p-7"
    >
      <p v-if="!peerHost" class="text-sm text-error">
        This sign-in link is broken.
      </p>
      <template v-else>
        <h1
          class="text-[22px] leading-tight font-bold tracking-tight text-strong"
        >
          Sign in to {{ peerHost }}
        </h1>
        <p class="-mt-1.5 text-sm text-muted">
          <span class="font-mono text-strong">{{ peerHost }}</span> asks who you
          are. Allow only if you just signed in there.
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
            <div class="truncate text-strong">{{ store.info.name }}</div>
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
        <p class="text-sm leading-snug">
          It learns your handle and name, not your email. Your account stays
          here.
        </p>
        <p v-if="error" class="text-sm text-error">{{ error }}</p>
        <div class="flex gap-2">
          <button
            class="btn flex-1"
            type="button"
            :disabled="busy"
            @click="answer(false)"
          >
            Cancel
          </button>
          <button
            class="btn btn-primary flex-1"
            type="button"
            :disabled="busy"
            @click="answer(true)"
          >
            Allow
          </button>
        </div>
      </template>
    </section>
  </div>
</template>
