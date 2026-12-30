<script setup lang="ts">
import { bytesToString } from "@/utils";
import { computed } from "vue";

/** Storage used and its limits (null: none), as `MyUser` and an org's owners get them */
export interface Usage {
  dbStorageUsedBytes: number;
  dbStorageLimitBytes: number | null;
  blobStorageUsedBytes: number;
  blobStorageLimitBytes: number | null;
  appDbStorageUsedBytes: number;
  appDbStorageLimitBytes: number | null;
  appBlobStorageUsedBytes: number;
  appBlobStorageLimitBytes: number | null;
}

const { usage, moreSpace = false } = defineProps<{
  usage: Usage;
  /** Offer "Get more space" when nearly full */
  moreSpace?: boolean;
}>();

const emit = defineEmits<{ moreSpace: [] }>();

/** Percent of `limit` used; 0 without a limit */
function percentOf(used: number, limit: number | null): number {
  if (used === 0 || limit == null || limit <= 0) return 0;
  return Math.floor((used / limit) * 100);
}

const dataUsedPercent = computed(() =>
  percentOf(usage.dbStorageUsedBytes, usage.dbStorageLimitBytes),
);

const blobUsedPercent = computed(() =>
  percentOf(usage.blobStorageUsedBytes, usage.blobStorageLimitBytes),
);

const appPercent = computed(() =>
  percentOf(usage.appDbStorageUsedBytes, usage.appDbStorageLimitBytes),
);

// An app storage pool to show: a limit the deployment gives
const hasAppPool = computed(() => (usage.appDbStorageLimitBytes ?? 0) > 0);
</script>

<template>
  <div
    class="grid gap-4 sm:gap-8"
    :class="hasAppPool ? 'grid-cols-3' : 'grid-cols-2'"
  >
    <div aria-label="Database" role="group" class="flex flex-col gap-1">
      <div class="eyebrow">Database</div>
      <div class="text-lg font-semibold tabular-nums sm:text-2xl">
        {{ bytesToString(usage.dbStorageUsedBytes) }}
      </div>
      <!-- Without a limit, usage only -->
      <template v-if="usage.dbStorageLimitBytes != null">
        <progress
          class="progress progress-primary h-1.5"
          :value="dataUsedPercent"
          max="100"
        ></progress>
        <div class="text-xs opacity-60">
          {{ dataUsedPercent }}% of
          {{ bytesToString(usage.dbStorageLimitBytes) }}
        </div>
      </template>
      <div class="pt-2" v-if="dataUsedPercent > 79 && moreSpace">
        <button class="btn btn-sm btn-primary" @click="emit('moreSpace')">
          Get more space
        </button>
      </div>
    </div>
    <div aria-label="Files" role="group" class="flex flex-col gap-1">
      <div class="eyebrow">Files</div>
      <div class="text-lg font-semibold tabular-nums sm:text-2xl">
        {{ bytesToString(usage.blobStorageUsedBytes) }}
      </div>
      <template v-if="usage.blobStorageLimitBytes != null">
        <progress
          class="progress progress-primary h-1.5"
          :value="blobUsedPercent"
          max="100"
        ></progress>
        <div class="text-xs opacity-60">
          {{ blobUsedPercent }}% of
          {{ bytesToString(usage.blobStorageLimitBytes) }}
        </div>
      </template>
      <div class="pt-2" v-if="blobUsedPercent > 79 && moreSpace">
        <button class="btn btn-sm btn-primary" @click="emit('moreSpace')">
          Get more space
        </button>
      </div>
    </div>
    <div
      v-if="hasAppPool"
      aria-label="Apps' own data"
      role="group"
      class="flex flex-col gap-1"
    >
      <div class="eyebrow">Apps</div>
      <div class="text-lg font-semibold tabular-nums sm:text-2xl">
        {{ bytesToString(usage.appDbStorageUsedBytes) }}
      </div>
      <progress
        class="progress progress-primary h-1.5"
        :value="appPercent"
        max="100"
      ></progress>
      <div class="text-xs opacity-60">
        {{ appPercent }}% of
        {{ bytesToString(usage.appDbStorageLimitBytes ?? 0) }}
        <span class="max-sm:hidden"
          >· files {{ bytesToString(usage.appBlobStorageUsedBytes) }} of
          {{ bytesToString(usage.appBlobStorageLimitBytes ?? 0) }}</span
        >
      </div>
    </div>
  </div>
</template>
