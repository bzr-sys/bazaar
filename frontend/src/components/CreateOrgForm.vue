<script setup lang="ts">
import { ref, watch } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { extensions } from "@/extensions";
import { useStateStore } from "@/stores/state";
import { useRoute, useRouter } from "vue-router";

export interface Props {
  isModal?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  isModal: false,
});

const router = useRouter();
const route = useRoute();
const store = useStateStore();

const name = ref("");
const handle = ref("");
/** What a deployment's own fields add to the request */
const extra = ref<Record<string, unknown>>({});
const invalidHandleMessage = ref("");
const handleInput = ref<HTMLInputElement | null>(null);

watch(handle, (newHandle) => {
  invalidHandleMessage.value = "";
  handleInput.value?.setCustomValidity("");
  if (!newHandle) return;
  checkHandle();
});

let timer: NodeJS.Timeout | undefined;

function checkHandle() {
  if (handle.value.length < 4) {
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(() => {
    void http
      .post("/check-handle", { handle: handle.value })
      .then((response) => {
        if (response.data != null) {
          if (response.data.valid === true) {
            invalidHandleMessage.value = "";
            handleInput.value?.setCustomValidity("");
            return;
          }
          invalidHandleMessage.value = response.data.message;
          handleInput.value?.setCustomValidity(response.data.message);
          return;
        }
        invalidHandleMessage.value = "Handle availability check failed";
        handleInput.value?.setCustomValidity(
          "Handle availability check failed",
        );
      });
  }, 500);
}

const emit = defineEmits(["hideCreateOrg"]);

async function createOrg() {
  if (name.value === "" || handle.value === "") {
    return;
  }
  try {
    const response = await http.post("/organizations", {
      name: name.value,
      handle: handle.value,
      ...extra.value,
    });
    const orgId = response.data.id;
    await store.fetchOrgs();
    await store.fetchTeams();
    name.value = "";
    handle.value = "";
    // The deployment may have a next step for a new org; else open it here
    const next = extensions?.afterOrgCreated(orgId, props.isModal);
    emit("hideCreateOrg");
    void router.push(next ?? { query: { ...route.query, orgId } });
  } catch (e) {
    console.log("createOrg", e);
    store.addAlert(getHttpErrorMessage(e));
  }
}
</script>

<template>
  <h1 class="card-title">Create Organization</h1>
  <form @submit.prevent="createOrg">
    <div class="pb-4">
      <label class="label" for="name">Name</label>
      <input
        id="name"
        class="input"
        type="text"
        v-model="name"
        minlength="4"
        required
      />
    </div>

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

    <component :is="extensions.orgFields" v-if="extensions" v-model="extra" />

    <div class="flex flex-wrap justify-end gap-2 pt-4">
      <button
        class="btn btn-ghost"
        @click="$emit('hideCreateOrg')"
        type="button"
      >
        Cancel
      </button>
      <button class="btn btn-primary" type="submit">Create Organization</button>
    </div>
  </form>
</template>

<style scoped></style>
