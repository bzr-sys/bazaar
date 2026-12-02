<script setup lang="ts">
import { computed, ref } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import type { ApiUsageSummary } from "@/types";
import { bytesToString } from "@/utils";

const store = useStateStore();

const usage = ref<ApiUsageSummary | null>(null);

void (async () => {
  try {
    usage.value = (await http.get("/users/api-usage")).data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
})();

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

const monthName = computed(() =>
  usage.value
    ? new Date(`${usage.value.month}-01T00:00:00Z`).toLocaleString(undefined, {
        month: "long",
        timeZone: "UTC",
      })
    : "",
);

const n = (value: number) => value.toLocaleString();
</script>

<template>
  <section aria-label="Traffic" class="card bg-base-300">
    <div class="card-body gap-2 p-3 sm:gap-3 sm:p-5">
      <div class="flex items-start justify-between gap-2">
        <h2 class="eyebrow">
          Traffic{{ monthName ? ` in ${monthName}` : "" }}
          <span class="max-sm:hidden">· updated every minute</span>
        </h2>
        <RouterLink :to="{ name: 'apiUsage' }" class="btn btn-ghost btn-xs"
          >Details</RouterLink
        >
      </div>
      <div v-if="usage" class="grid grid-cols-2 gap-4 sm:gap-8">
        <div aria-label="API calls" role="group" class="flex flex-col gap-1">
          <div class="eyebrow">API calls</div>
          <div class="text-lg font-semibold tabular-nums sm:text-2xl">
            {{ n(usage.total) }}
          </div>
          <!-- Without a limit, usage only -->
          <template v-if="usage.limit != null">
            <progress
              class="progress progress-primary h-1.5"
              :value="percent"
              max="100"
            ></progress>
            <div class="text-xs opacity-60">
              {{ percent }}% of {{ n(usage.limit) }}
            </div>
          </template>
        </div>
        <div aria-label="Downloads" role="group" class="flex flex-col gap-1">
          <div class="eyebrow">Downloads</div>
          <div class="text-lg font-semibold tabular-nums sm:text-2xl">
            {{ bytesToString(usage.downloadBytes) }}
          </div>
          <template v-if="usage.downloadLimitBytes != null">
            <progress
              class="progress progress-primary h-1.5"
              :value="downloadPercent"
              max="100"
            ></progress>
            <div class="text-xs opacity-60">
              {{ downloadPercent }}% of
              {{ bytesToString(usage.downloadLimitBytes) }}
            </div>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
