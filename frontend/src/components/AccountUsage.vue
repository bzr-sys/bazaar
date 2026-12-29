<script setup lang="ts">
import { useStateStore } from "@/stores/state";
import { bytesToString } from "@/utils";
import { storeToRefs } from "pinia";
import { type ComputedRef, computed } from "vue";
import { useRouter } from "vue-router";
import { extensions } from "@/extensions";

const store = useStateStore();

const { info } = storeToRefs(store);

/** Percent of `limit` used; 0 without a limit */
function percentOf(used: number, limit: number | null): number {
  if (used === 0 || limit == null || limit <= 0) return 0;
  return Math.floor((used / limit) * 100);
}

const dataUsedPercent: ComputedRef<number> = computed(() =>
  percentOf(info.value.dbStorageUsedBytes, info.value.dbStorageLimitBytes),
);

const blobUsedPercent: ComputedRef<number> = computed(() =>
  percentOf(info.value.blobStorageUsedBytes, info.value.blobStorageLimitBytes),
);

const appPercent: ComputedRef<number> = computed(() =>
  percentOf(
    info.value.appDbStorageUsedBytes,
    info.value.appDbStorageLimitBytes,
  ),
);

// An app storage pool to show: a limit the deployment gives
const hasAppPool: ComputedRef<boolean> = computed(
  () => (info.value.appDbStorageLimitBytes ?? 0) > 0,
);

const router = useRouter();
const moreSpace = extensions?.moreSpace ?? null;

function getMoreSpace() {
  if (moreSpace != null) void router.push(moreSpace);
}
</script>

<template>
  <section aria-label="Your data" class="card bg-base-300">
    <div class="card-body gap-2 p-3 sm:gap-3 sm:p-5">
      <div class="flex items-start justify-between gap-2">
        <h2 class="eyebrow">Your data</h2>
        <RouterLink :to="{ name: 'storage' }" class="btn btn-ghost btn-xs"
          >Details</RouterLink
        >
      </div>
      <div
        class="grid gap-4 sm:gap-8"
        :class="hasAppPool ? 'grid-cols-3' : 'grid-cols-2'"
      >
        <div aria-label="Database" role="group" class="flex flex-col gap-1">
          <div class="eyebrow">Database</div>
          <div class="text-lg font-semibold tabular-nums sm:text-2xl">
            {{ bytesToString(info.dbStorageUsedBytes) }}
          </div>
          <!-- Without a limit, usage only -->
          <template v-if="info.dbStorageLimitBytes != null">
            <progress
              class="progress progress-primary h-1.5"
              :value="dataUsedPercent"
              max="100"
            ></progress>
            <div class="text-xs opacity-60">
              {{ dataUsedPercent }}% of
              {{ bytesToString(info.dbStorageLimitBytes) }}
            </div>
          </template>
          <div class="pt-2" v-if="dataUsedPercent > 79 && moreSpace != null">
            <button class="btn btn-sm btn-primary" @click="getMoreSpace()">
              Get more space
            </button>
          </div>
        </div>
        <div aria-label="Files" role="group" class="flex flex-col gap-1">
          <div class="eyebrow">Files</div>
          <div class="text-lg font-semibold tabular-nums sm:text-2xl">
            {{ bytesToString(info.blobStorageUsedBytes) }}
          </div>
          <template v-if="info.blobStorageLimitBytes != null">
            <progress
              class="progress progress-primary h-1.5"
              :value="blobUsedPercent"
              max="100"
            ></progress>
            <div class="text-xs opacity-60">
              {{ blobUsedPercent }}% of
              {{ bytesToString(info.blobStorageLimitBytes) }}
            </div>
          </template>
          <div class="pt-2" v-if="blobUsedPercent > 79 && moreSpace != null">
            <button class="btn btn-sm btn-primary" @click="getMoreSpace()">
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
            {{ bytesToString(info.appDbStorageUsedBytes) }}
          </div>
          <progress
            class="progress progress-primary h-1.5"
            :value="appPercent"
            max="100"
          ></progress>
          <div class="text-xs opacity-60">
            {{ appPercent }}% of
            {{ bytesToString(info.appDbStorageLimitBytes ?? 0) }}
            <span class="max-sm:hidden"
              >· files {{ bytesToString(info.appBlobStorageUsedBytes) }} of
              {{ bytesToString(info.appBlobStorageLimitBytes ?? 0) }}</span
            >
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
