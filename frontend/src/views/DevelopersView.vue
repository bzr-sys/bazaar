<script setup lang="ts">
import HandleText from "../components/HandleText.vue";
import { storeToRefs } from "pinia";
import { computed } from "vue";
import type { App } from "@/types";
import { useStateStore } from "@/stores/state";
import BaseCard from "@/components/BaseCard.vue";
import PageHeader from "@/components/PageHeader.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";

const store = useStateStore();

const { apps, orgs } = storeToRefs(store);

// Personal apps first, then one group per org that owns apps
const groups = computed(() => {
  const personal = apps.value.filter((a) => a.ownerType !== "org");
  const byOrg = new Map<string, App[]>();
  for (const app of apps.value) {
    if (app.ownerType !== "org" || app.ownerId == null) continue;
    byOrg.set(app.ownerId, [...(byOrg.get(app.ownerId) ?? []), app]);
  }
  const orgGroups = [...byOrg.entries()]
    .map(([orgId, list]) => {
      const org = orgs.value.find((o) => o.id === orgId);
      return {
        key: orgId,
        label: org?.name ?? "Organization",
        handle: org?.handle,
        apps: list,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return [
    ...(personal.length > 0
      ? [
          {
            key: "personal",
            label: "Personal",
            handle: undefined,
            apps: personal,
          },
        ]
      : []),
    ...orgGroups,
  ];
});

void (async () => {
  const appsError = await store.fetchApps();
  if (appsError != null) {
    store.addAlert(appsError);
  }
})();
</script>

<template>
  <div class="mx-auto max-w-3xl pt-8 sm:pt-10">
    <PageHeader
      title="Apps"
      description="Apps you build on Bazaar. Users sign in to them with their Bazaar account."
    >
      <router-link
        v-if="apps && apps.length > 0"
        class="btn btn-sm btn-primary"
        :to="{ name: 'appCreate' }"
        >Create App</router-link
      >
    </PageHeader>

    <BaseCard v-if="apps && apps.length === 0">
      <div class="py-6 text-center">
        <p class="text-lg font-medium">Ready to build your first Bazaar app!</p>
        <p class="pb-5 pt-1 text-sm opacity-60">
          Create an app to get started.
        </p>
        <router-link class="btn btn-primary" :to="{ name: 'appCreate' }"
          >Create App</router-link
        >
        <p class="pt-4 text-sm">
          <a class="link opacity-70" href="https://bzr.dev/docs/"
            >Read the docs</a
          >
        </p>
      </div>
    </BaseCard>

    <div v-if="apps && apps.length > 0" class="flex flex-col gap-6">
      <section v-for="group in groups" :key="group.key">
        <h2 class="eyebrow flex items-center gap-2 pb-2">
          {{ group.label }}
          <span
            v-if="group.handle"
            class="font-mono normal-case tracking-normal"
            ><HandleText :handle="group.handle"
          /></span>
          <span class="badge badge-xs badge-neutral">{{
            group.apps.length
          }}</span>
        </h2>
        <div class="card bg-base-300">
          <ul class="rows p-2">
            <li v-for="app of group.apps" :key="app.id">
              <router-link
                class="flex items-center gap-3 rounded-field px-3 py-3 hover:bg-base-200"
                :to="{ name: 'app', params: { appId: app.id } }"
              >
                <AvatarInitials :name="app.name" size="sm" />
                <div class="min-w-0 flex-1">
                  <div class="truncate font-medium">{{ app.name }}</div>
                  <div class="truncate font-mono text-xs opacity-50">
                    {{ app.url }}
                  </div>
                </div>
                <span aria-hidden="true" class="opacity-40">&rsaquo;</span>
              </router-link>
            </li>
          </ul>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped></style>
