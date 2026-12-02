<script setup lang="ts">
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import BaseCard from "@/components/BaseCard.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { hostOf } from "@/utils";

const store = useStateStore();
const { userApps } = storeToRefs(store);

void (async () => {
  if (userApps.value.length > 0) return;

  const databasesError = await store.fetchDatabases();
  if (databasesError != null) {
    store.addAlert(databasesError);
  }

  const authorizationError = await store.fetchAppAuthorizations();
  if (authorizationError != null) {
    store.addAlert(authorizationError);
  }

  const sessionsError = await store.fetchSessions();
  if (sessionsError != null) {
    store.addAlert(sessionsError);
  }
})();
</script>

<template>
  <BaseCard title="Apps you use" heading-level="h2">
    <p class="-mt-2 text-sm opacity-60">
      Apps you signed in to with Bazaar, and the data they store for you.
    </p>
    <ul v-if="userApps && userApps.length > 0" class="rows -mx-2">
      <li v-for="app in userApps" :key="app.id">
        <router-link
          class="flex items-center gap-3 rounded-field px-2 py-2.5 hover:bg-base-200"
          :to="{ name: 'userApp', params: { appId: app.id } }"
        >
          <img
            v-if="app.iconUrl"
            :src="app.iconUrl"
            alt=""
            class="size-7 shrink-0 rounded-box object-cover"
          />
          <AvatarInitials v-else :name="app.name" size="sm" />
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium">{{ app.name }}</div>
            <div v-if="app.error" class="text-sm text-error">
              {{ app.error }}
            </div>
            <div v-else-if="app.deleted" class="text-sm text-warning">
              App is no longer available
            </div>
            <div v-else-if="app.url" class="truncate text-xs opacity-50">
              {{ hostOf(app.url) }}
            </div>
          </div>
          <span aria-hidden="true" class="opacity-40">&rsaquo;</span>
        </router-link>
      </li>
    </ul>
    <p v-else class="text-sm opacity-60">No apps yet.</p>
  </BaseCard>
</template>

<style scoped></style>
