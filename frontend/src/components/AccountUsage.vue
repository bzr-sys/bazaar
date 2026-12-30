<script setup lang="ts">
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import { useRouter } from "vue-router";
import { extensions } from "@/extensions";
import StorageUsage from "./StorageUsage.vue";

const store = useStateStore();

const { info } = storeToRefs(store);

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
      <StorageUsage
        :usage="info"
        :more-space="moreSpace != null"
        @more-space="getMoreSpace"
      />
    </div>
  </section>
</template>
