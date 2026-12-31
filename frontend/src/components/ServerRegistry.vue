<script setup lang="ts">
import BaseCard from "@/components/BaseCard.vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { AlertType } from "@/types";
import axios from "axios";
import { ref } from "vue";

/**
 * The registry this server joined, for its admins (server/peer/registry.ts):
 * hidden from everyone else
 */
const store = useStateStore();
/** undefined: not an admin (or not loaded); null: no registry */
const registry = ref<string | null | undefined>(undefined);
const url = ref("");
const code = ref("");
const joining = ref(false);

async function load() {
  try {
    registry.value = (await http.get("/registry")).data.registry;
  } catch (e) {
    if (axios.isAxiosError(e) && e.response?.status === 403) return;
    store.addAlert(getHttpErrorMessage(e));
  }
}
void load();

async function join() {
  joining.value = true;
  try {
    registry.value = (
      await http.post("/registry", { registry: url.value, code: code.value })
    ).data.registry;
    code.value = "";
    url.value = "";
    store.addAlert("Joined the registry", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  joining.value = false;
}
</script>

<template>
  <BaseCard v-if="registry !== undefined" title="Registry" heading-level="h2">
    <p v-if="registry" class="text-sm opacity-80">
      This server is in the registry at
      <span class="font-mono break-all">{{ registry }}</span>. Its users log in
      at the other servers there, and theirs here.
    </p>
    <p v-else class="text-sm opacity-80">
      This server is in no registry: its users log in here only. Join one with
      the code it gave you.
    </p>
    <form
      class="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
      @submit.prevent="join"
    >
      <div>
        <label for="registry-url" class="label">Registry</label>
        <input
          id="registry-url"
          v-model="url"
          type="url"
          class="input"
          placeholder="https://"
          required
        />
      </div>
      <div>
        <label for="registry-code" class="label">Code</label>
        <input
          id="registry-code"
          v-model="code"
          type="text"
          class="input font-mono"
          autocomplete="off"
          required
        />
      </div>
      <button class="btn btn-primary" :disabled="joining">
        {{ registry ? "Join instead" : "Join" }}
      </button>
    </form>
  </BaseCard>
</template>
