<script setup lang="ts">
import { ref } from "vue";
import HandleText from "./HandleText.vue";
import type { Org } from "@/types";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";

defineEmits(["selectOrg"]);

const store = useStateStore();

const searchQuery = ref("");
const searchResult = ref<Org | null>(null);
const emptySearchResult = ref(false);

async function findOrg() {
  searchResult.value = null;
  emptySearchResult.value = false;

  if (searchQuery.value === "") {
    return;
  }
  try {
    const response = await http.post("/organizations/find", {
      query: searchQuery.value,
    });

    // Strangers get an org's name and handle, not its people
    if (response.data != null && response.data.length > 0) {
      searchResult.value = response.data[0];
    } else {
      emptySearchResult.value = true;
    }
  } catch (e) {
    console.log("findOrg", e);
    store.addAlert(getHttpErrorMessage(e));
  }
}
</script>

<template>
  <!-- Find org and its teams -->
  <div>
    <h2 class="card-title pb-1">Search all organizations</h2>
    <p class="pb-3 text-sm opacity-60">Find an organization to join.</p>
    <form @submit.prevent="findOrg()">
      <label class="input input-sm flex items-center gap-2">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 16 16"
          fill="currentColor"
          class="h-4 w-4 opacity-50"
          aria-hidden="true"
        >
          <path
            fill-rule="evenodd"
            d="M9.965 11.026a5 5 0 1 1 1.06-1.06l2.755 2.754a.75.75 0 1 1-1.06 1.06l-2.755-2.754ZM10.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z"
            clip-rule="evenodd"
          />
        </svg>
        <input
          type="text"
          class="grow"
          placeholder="Search handle"
          v-model="searchQuery"
          minlength="1"
          required
        />
      </label>
      <button class="sr-only">Search all organizations</button>
    </form>

    <div
      v-if="searchResult"
      class="mt-3 rounded-field border border-[var(--color-line)] p-3"
    >
      <div class="eyebrow pb-2">Search Result</div>
      <button
        class="link link-hover font-medium"
        @click="$emit('selectOrg', searchResult)"
      >
        {{ searchResult.name }}
      </button>
      <div class="truncate text-xs opacity-50">
        <HandleText :handle="searchResult.handle" />
      </div>
    </div>
    <div
      v-if="emptySearchResult"
      class="mt-3 rounded-field border border-[var(--color-line)] p-3"
    >
      <div class="eyebrow pb-1">Search Result</div>
      <div class="text-sm text-warning">No organization found</div>
    </div>
  </div>
</template>

<style scoped></style>
