<script setup lang="ts">
import { computed, ref } from "vue";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import PageHeader from "@/components/PageHeader.vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import type { StorageItem } from "@/types";
import { bytesToString } from "@/utils";

const store = useStateStore();

const items = ref<StorageItem[] | null>(null);

void (async () => {
  try {
    items.value = (await http.get("/users/storage")).data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
})();

const size = (i: { dbBytes: number | null; fileBytes: number }) =>
  (i.dbBytes ?? 0) + i.fileBytes;

/** Per app, biggest first */
const apps = computed(() => {
  const byApp = new Map<
    string,
    {
      id: string;
      name: string;
      dbBytes: number;
      fileBytes: number;
      items: StorageItem[];
    }
  >();
  for (const i of items.value ?? []) {
    const app = byApp.get(i.appId) ?? {
      id: i.appId,
      name: i.appName,
      dbBytes: 0,
      fileBytes: 0,
      items: [],
    };
    byApp.set(i.appId, app);
    app.dbBytes += i.dbBytes ?? 0;
    app.fileBytes += i.fileBytes;
    app.items.push(i);
  }
  return [...byApp.values()].sort((a, b) => size(b) - size(a));
});

const biggest = computed(() => Math.max(1, ...apps.value.map(size)));

function label(i: StorageItem): string {
  switch (i.kind) {
    case "own":
      return "Your personal data";
    case "team":
      return `${i.teamName ?? "Team"} team data`;
    case "app":
      return "The app's own data";
    case "site":
      return "Site";
  }
}

/** DB size, "—" when it has none (sites) or isn't measured */
const db = (i: StorageItem) =>
  i.dbBytes !== null && i.dbBytes > 0 ? bytesToString(i.dbBytes) : "\u2014";
</script>

<template>
  <div class="mx-auto max-w-2xl pt-8 sm:pt-10">
    <PageHeader
      title="Your data"
      description="What you store now, by app: databases, their files, and sites. The dashboard's totals update every hour."
      :back="{ to: { name: 'home' }, label: 'Dashboard' }"
    >
      <template #meta>
        <p class="pt-1 text-sm opacity-60">
          Personal and team data and sites count against your database and file
          storage; an app's own data against app storage.
        </p>
      </template>
    </PageHeader>
    <LoadingIndicator v-if="items === null" />
    <p v-else-if="apps.length === 0" class="opacity-70">No data yet.</p>
    <ul v-else class="flex flex-col gap-2">
      <li
        v-for="app in apps"
        :key="app.id"
        class="card bg-base-300 flex flex-col gap-1 p-3 text-sm sm:p-5"
      >
        <div class="flex items-baseline justify-between gap-3">
          <h2 class="min-w-0 truncate font-medium">{{ app.name }}</h2>
          <span class="shrink-0 text-right font-semibold tabular-nums">{{
            bytesToString(size(app))
          }}</span>
        </div>
        <progress
          aria-hidden="true"
          class="progress progress-primary h-1.5"
          :value="size(app)"
          :max="biggest"
        ></progress>
        <table class="text-xs">
          <thead class="opacity-60">
            <tr>
              <th class="pt-1 text-left font-normal">
                <span class="sr-only">Part</span>
              </th>
              <th class="w-20 pt-1 text-right font-normal">Database</th>
              <th class="w-20 pt-1 text-right font-normal">Files</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(i, n) in app.items" :key="n">
              <th class="pt-1 text-left font-normal opacity-60">
                {{ label(i) }}
              </th>
              <td class="pt-1 text-right tabular-nums">{{ db(i) }}</td>
              <td class="pt-1 text-right tabular-nums">
                {{ bytesToString(i.fileBytes) }}
              </td>
            </tr>
          </tbody>
        </table>
      </li>
    </ul>
  </div>
</template>
