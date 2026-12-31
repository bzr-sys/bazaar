<script setup lang="ts">
import { ref } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { bytesToString } from "@/utils";

/** The org's DBs, per team and app, each to export: the DB, its files */
const { orgId } = defineProps<{ orgId: string }>();

type OrgDatabase = {
  name: string;
  appId: string;
  appName?: string;
  teamName: string;
  bytes: number;
  fileBytes: number;
};

const store = useStateStore();
const databases = ref<OrgDatabase[] | null>(null);
const busy = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    const response = await http.get(`/organizations/${orgId}/databases`);
    databases.value = response.data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}
void load();

async function download(path: string): Promise<void> {
  busy.value = path;
  const error = await store.download(path);
  if (error != null) store.addAlert(error);
  busy.value = null;
}
</script>

<template>
  <ul v-if="databases && databases.length > 0" class="rows">
    <li
      v-for="db in databases"
      :key="db.name"
      class="flex items-center justify-between gap-3 py-2"
    >
      <div class="min-w-0">
        <div class="truncate text-sm">{{ db.appName ?? db.appId }}</div>
        <div class="text-xs opacity-50">
          {{ db.teamName }} ·
          <span class="whitespace-nowrap"
            >Database {{ bytesToString(db.bytes) }}</span
          >
          ·
          <span class="whitespace-nowrap"
            >Files {{ bytesToString(db.fileBytes) }}</span
          >
        </div>
      </div>
      <div class="flex shrink-0 gap-1">
        <button
          class="btn btn-xs"
          :aria-label="`Export ${db.appName ?? db.appId} database`"
          :disabled="busy !== null"
          @click="download(`/organizations/${orgId}/databases/${db.name}`)"
        >
          Database
        </button>
        <button
          v-if="db.fileBytes > 0"
          class="btn btn-xs"
          :aria-label="`Export ${db.appName ?? db.appId} files`"
          :disabled="busy !== null"
          @click="
            download(`/organizations/${orgId}/databases/${db.name}/files`)
          "
        >
          Files
        </button>
      </div>
    </li>
  </ul>
  <p v-else-if="databases" class="pt-1 text-sm opacity-50">
    No app has stored data for this organization yet.
  </p>
</template>
