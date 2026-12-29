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

/** Whose data, for the row labels */
function owner(i: StorageItem): string {
  switch (i.kind) {
    case "team":
      return `${i.teamName ?? "Team"} team`;
    case "app":
      return "App";
    default:
      return "Personal";
  }
}

/** A part's rows: its database and its files, or a site's files */
function rows(i: StorageItem): { label: string; amount: string }[] {
  if (i.kind === "site") {
    return [{ label: "Site", amount: bytesToString(i.fileBytes) }];
  }
  return [
    {
      label: `${owner(i)} database`,
      // Null: the backend can't measure it
      amount: i.dbBytes === null ? "\u2014" : bytesToString(i.dbBytes),
    },
    { label: `${owner(i)} files`, amount: bytesToString(i.fileBytes) },
  ];
}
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
        <ul class="text-xs">
          <li
            v-for="(r, n) in app.items.flatMap(rows)"
            :key="n"
            class="flex items-baseline justify-between gap-3 pt-1"
          >
            <span class="min-w-0 opacity-60">{{ r.label }}</span>
            <span class="shrink-0 tabular-nums">{{ r.amount }}</span>
          </li>
        </ul>
      </li>
    </ul>
  </div>
</template>
