<script setup lang="ts">
import { ref, watch } from "vue";
import { useRouter } from "vue-router";
import { getHttpErrorMessage, http, setApiUrl } from "@/http";
import { extensions } from "@/extensions";
import { useStateStore } from "@/stores/state";
import BaseCard from "@/components/BaseCard.vue";
import { resumeAfterLogin } from "@/utils/auth-popup";
import { getToken } from "@/utils/token";

const router = useRouter();
const store = useStateStore();

const handle = ref("");
const handleInput = ref<HTMLInputElement | null>(null);
const name = ref("");
/** What a deployment's own fields add to the request */
const extra = ref<Record<string, unknown>>({});
const invalidHandleMessage = ref("");
const buttonText = ref("Complete Setup");

watch(handle, (newHandle) => {
  invalidHandleMessage.value = "";
  handleInput.value?.setCustomValidity("");
  if (!newHandle) return;
  checkHandle();
});

let timer: NodeJS.Timeout | undefined;

function checkHandle() {
  if (handle.value.length < 4) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    void http
      .post("/auth/check-handle", { handle: handle.value })
      .then((response) => {
        if (response.data != null) {
          if (response.data.valid === true) {
            invalidHandleMessage.value = "";
            handleInput.value?.setCustomValidity("");
            return;
          }
          invalidHandleMessage.value = response.data.message;
          handleInput.value?.setCustomValidity(response.data.message);
        }
      });
  }, 500);
}

async function submitProfile(): Promise<void> {
  buttonText.value = "Saving...";
  try {
    store.removeAllAlerts();
    const response = await http.post("/auth/complete-profile", {
      handle: handle.value,
      name: name.value,
      ...extra.value,
    });
    // The server names the API to talk to from now on
    if (typeof response.data.apiUrl === "string" && response.data.apiUrl !== "")
      setApiUrl(response.data.apiUrl);
    await store.fetchMyInfo();
    if (!resumeAfterLogin(getToken() ?? "")) {
      void router.push({ path: "/" });
    }
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
    buttonText.value = "Complete Setup";
  }
}
</script>

<template>
  <div class="mx-auto max-w-md pt-10 sm:pt-16">
    <BaseCard>
      <h1 class="text-xl font-semibold">Complete Your Profile</h1>
      <p class="pb-2 text-sm opacity-60">
        Choose a handle and display name to get started.
      </p>

      <form @submit.prevent="submitProfile">
        <div class="pb-4">
          <label class="label" for="handle">Handle</label>
          <input
            id="handle"
            ref="handleInput"
            class="input lowercase"
            :class="{ 'input-error': !!invalidHandleMessage }"
            type="text"
            v-model="handle"
            minlength="4"
            placeholder="e.g. lemon_tree4"
            pattern="^[a-zA-Z0-9]+(_[a-zA-Z0-9]+)*$"
            maxlength="15"
            title="Letters, digits and single underscores between them."
            required
          />
          <div v-if="!!invalidHandleMessage" class="text-sm text-error pt-1">
            {{ invalidHandleMessage }}
          </div>
        </div>

        <div class="pb-4">
          <label class="label" for="name">Name</label>
          <input
            id="name"
            class="input"
            type="text"
            v-model="name"
            minlength="1"
            required
          />
        </div>

        <component
          :is="extensions.profileFields"
          v-if="extensions"
          v-model="extra"
        />

        <button class="btn btn-primary mt-4 w-full" type="submit">
          {{ buttonText }}
        </button>
      </form>
    </BaseCard>
  </div>
</template>
