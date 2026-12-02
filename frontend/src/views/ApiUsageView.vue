<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import PageHeader from "@/components/PageHeader.vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import type { ApiUsageContext, ApiUsageSummary } from "@/types";
import { bytesToString } from "@/utils";

const store = useStateStore();

const usage = ref<ApiUsageSummary | null>(null);
/** The months opened so far, by `YYYY-MM` */
const contexts = reactive(new Map<string, ApiUsageContext[]>());
const open = reactive(new Set<string>());

void (async () => {
  try {
    usage.value = (await http.get("/users/api-usage")).data;
    contexts.set(usage.value!.month, usage.value!.contexts);
    open.add(usage.value!.month);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
})();

async function toggle(month: string) {
  if (open.delete(month)) return;
  open.add(month);
  if (contexts.has(month)) return;
  try {
    const { data } = await http.get("/users/api-usage", { params: { month } });
    contexts.set(month, data.contexts);
  } catch (e) {
    open.delete(month);
    store.addAlert(getHttpErrorMessage(e));
  }
}

const highest = computed(() =>
  Math.max(1, ...(usage.value?.months ?? []).map((m) => m.total)),
);
const highestDownload = computed(() =>
  Math.max(1, ...(usage.value?.months ?? []).map((m) => m.downloadBytes)),
);

const percent = computed(() => {
  if (usage.value === null || (usage.value.limit ?? 0) === 0) return 0;
  return Math.floor((usage.value.total / (usage.value.limit ?? 1)) * 100);
});

const downloadPercent = computed(() => {
  if (usage.value === null || (usage.value.downloadLimitBytes ?? 0) === 0)
    return 0;
  return Math.floor(
    (usage.value.downloadBytes / (usage.value.downloadLimitBytes ?? 1)) * 100,
  );
});

/** A month's calls and downloads per app, most calls first */
function byApp(month: string) {
  const apps = new Map<
    string,
    {
      id: string;
      name: string;
      total: number;
      downloadBytes: number;
      contexts: ApiUsageContext[];
    }
  >();
  for (const c of contexts.get(month) ?? []) {
    const app = apps.get(c.appId) ?? {
      id: c.appId,
      name: c.appName,
      total: 0,
      downloadBytes: 0,
      contexts: [],
    };
    apps.set(c.appId, app);
    app.total += c.count;
    app.downloadBytes += c.downloadBytes;
    app.contexts.push(c);
  }
  return [...apps.values()].sort(
    (a, b) => b.total - a.total || b.downloadBytes - a.downloadBytes,
  );
}

function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function label(c: ApiUsageContext): string {
  switch (c.kind) {
    case "own":
      return "Your personal data";
    case "user":
      return `${c.ownerName ?? "Another user"}'s personal data`;
    case "org":
      return `${c.ownerName ?? "An org"}'s org data`;
    case "team":
      return (c.ownerName ?? "") !== ""
        ? `${c.ownerName} team data${(c.orgName ?? "") !== "" ? ` (${c.orgName})` : ""}`
        : "Team data";
    case "app":
      return "App data";
    default:
      return "Other: account, contacts, notifications, email, failed calls";
  }
}

const n = (value: number) => value.toLocaleString();

/** Calls, and downloads when there are any. Breaks only between the two */
function amounts(calls: number, bytes: number): string {
  const nb = (text: string) => text.replaceAll(" ", "\u00a0");
  const callText = nb(`${n(calls)} calls`);
  return bytes > 0 ? `${callText} · ${nb(bytesToString(bytes))}` : callText;
}
</script>

<template>
  <div class="mx-auto max-w-2xl pt-8 sm:pt-10">
    <PageHeader
      title="Traffic"
      description="Your API calls and downloads per month (UTC), by app. Open a month for its breakdown."
      :back="{ to: { name: 'home' }, label: 'Dashboard' }"
    >
      <template v-if="usage" #meta>
        <p v-if="usage.limit == null" class="pt-1 text-sm opacity-60">
          Updated every minute.
        </p>
        <p v-else class="pt-1 text-sm opacity-60">
          This month: {{ percent }}% of your {{ n(usage.limit ?? 0) }} API
          calls, {{ downloadPercent }}% of your
          {{ bytesToString(usage.downloadLimitBytes ?? 0) }} downloads. Updated
          every minute.
        </p>
      </template>
    </PageHeader>
    <ul v-if="usage" class="flex flex-col gap-2">
      <li v-for="m in usage.months" :key="m.month" class="card bg-base-300">
        <button
          type="button"
          class="flex w-full flex-col gap-1 p-3 text-left sm:p-5"
          :aria-expanded="open.has(m.month)"
          :aria-controls="`api-usage-${m.month}`"
          @click="toggle(m.month)"
        >
          <span class="flex items-baseline justify-between gap-3">
            <span class="font-medium">
              <span aria-hidden="true" class="text-xs opacity-60">{{
                open.has(m.month) ? "▾" : "▸"
              }}</span>
              {{ monthName(m.month) }}
            </span>
            <span class="text-right font-semibold tabular-nums">{{
              amounts(m.total, m.downloadBytes)
            }}</span>
          </span>
          <progress
            aria-hidden="true"
            class="progress progress-primary h-1.5"
            :value="m.total"
            :max="highest"
          ></progress>
          <progress
            v-if="m.downloadBytes > 0"
            aria-hidden="true"
            class="progress progress-secondary h-1"
            :value="m.downloadBytes"
            :max="highestDownload"
          ></progress>
        </button>
        <div
          v-if="open.has(m.month)"
          :id="`api-usage-${m.month}`"
          class="flex flex-col gap-3 px-3 pb-3 text-sm sm:px-5 sm:pb-5"
        >
          <LoadingIndicator v-if="!contexts.has(m.month)" />
          <p
            v-else-if="m.total === 0 && m.downloadBytes === 0"
            class="opacity-70"
          >
            No API calls or downloads.
          </p>
          <section v-for="app in byApp(m.month)" :key="app.id">
            <div class="flex items-baseline justify-between gap-3">
              <h2 class="min-w-0 truncate font-medium">{{ app.name }}</h2>
              <div class="shrink-0 tabular-nums">
                {{ amounts(app.total, app.downloadBytes) }}
              </div>
            </div>
            <ul class="text-xs opacity-60">
              <li
                v-for="c in app.contexts"
                :key="`${c.appId}_${c.ownerId}`"
                class="flex items-baseline justify-between gap-3 pt-1"
              >
                <span class="min-w-0">{{ label(c) }}</span>
                <span class="shrink-0 tabular-nums">{{
                  amounts(c.count, c.downloadBytes)
                }}</span>
              </li>
            </ul>
          </section>
        </div>
      </li>
    </ul>
  </div>
</template>
