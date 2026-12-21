<script setup lang="ts">
import { ref } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { bytesToString, saveFile } from "@/utils";

/** The org's DBs, per team and app, each to export as a SQLite file */
const { orgId } = defineProps<{ orgId: string }>();

type OrgDatabase = {
  name: string;
  appId: string;
  appName?: string;
  teamName: string;
  bytes: number;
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

async function exportDatabase(name: string): Promise<void> {
  busy.value = name;
  const ret = await store.downloadDatabase(name, orgId);
  if (ret.data != null) saveFile(ret.data, `${name}.zip`);
  else store.addAlert(ret.error ?? "Export failed");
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
        <div class="truncate text-xs opacity-50">
          {{ db.teamName }} · {{ bytesToString(db.bytes) }}
        </div>
      </div>
      <button
        class="btn btn-xs"
        :disabled="busy === db.name"
        @click="exportDatabase(db.name)"
      >
        Export
      </button>
    </li>
  </ul>
  <p v-else-if="databases" class="pt-1 text-sm opacity-50">
    No app has stored data for this organization yet.
  </p>
</template>
