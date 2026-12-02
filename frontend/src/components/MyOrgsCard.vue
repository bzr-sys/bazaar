<script setup lang="ts">
import HandleText from "./HandleText.vue";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useStateStore } from "@/stores/state";
import { useOrgStatus } from "@/composables/orgStatus";
import type { Org } from "@/types";
import BaseCard from "./BaseCard.vue";
import { getHttpErrorMessage, http } from "@/http";
import AvatarInitials from "./AvatarInitials.vue";

const store = useStateStore();
const { info, orgs } = storeToRefs(store);

void (async () => {
  const orgsError = await store.fetchOrgs();
  if (orgsError != null) {
    store.addAlert(orgsError);
  }
})();

// `GET /organizations` also returns orgs the user is only invited to or has
// requested to join. Migrated orgs can omit `admins` and the team arrays.
function role(org: Org): "Owner" | "Admin" | "Member" | null {
  const userId = info.value.id;
  if (org.admins?.includes(userId) === true) return "Owner";
  if (org.primaryTeam?.admins?.includes(userId)) return "Admin";
  if (org.primaryTeam?.members?.includes(userId)) return "Member";
  return null;
}

const myOrgs = computed(() =>
  orgs.value.flatMap((org) => {
    const r = role(org);
    return r ? [{ org, role: r, status: useOrgStatus(org) }] : [];
  }),
);

// `GET /organizations` includes orgs that invited you; you accept from here
const invitations = computed(() =>
  orgs.value.filter(
    (org) =>
      role(org) === null && org.primaryTeam?.invites?.includes(info.value.id),
  ),
);

async function acceptInvite(org: Org): Promise<void> {
  try {
    await http.put(`/teams/${org.primaryTeam.id}/acceptInvite`);
    const error = await store.fetchOrgs();
    if (error != null) store.addAlert(error);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}
</script>

<template>
  <BaseCard title="Organizations" heading-level="h2">
    <template v-if="myOrgs.length > 0" #actions>
      <RouterLink :to="{ name: 'org' }" class="btn btn-ghost btn-xs"
        >Manage</RouterLink
      >
    </template>
    <ul
      v-if="invitations.length > 0"
      aria-label="Invitations"
      class="flex flex-col gap-2"
    >
      <li
        v-for="org in invitations"
        :key="org.id"
        class="flex flex-wrap items-center gap-3 rounded-field border border-primary/40 bg-base-200 px-3 py-2.5"
      >
        <AvatarInitials :name="org.name" size="sm" />
        <div class="min-w-0 flex-1">
          <div class="truncate font-medium">{{ org.name }}</div>
          <div class="text-xs opacity-60">invited you to join</div>
        </div>
        <div class="ml-auto flex gap-1">
          <RouterLink
            :to="{ name: 'org', query: { orgId: org.id } }"
            class="btn btn-ghost btn-xs"
            >View</RouterLink
          >
          <button class="btn btn-xs btn-primary" @click="acceptInvite(org)">
            Accept invite
          </button>
        </div>
      </li>
    </ul>
    <ul
      v-if="myOrgs.length > 0"
      aria-label="Your organizations"
      class="rows -mx-2"
    >
      <li v-for="{ org, role: orgRole, status } in myOrgs" :key="org.id">
        <RouterLink
          :to="{ name: 'org', query: { orgId: org.id } }"
          class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 rounded-field px-2 py-2.5 hover:bg-base-200 sm:grid-cols-[auto_1fr_auto]"
        >
          <AvatarInitials :name="org.name" size="sm" />
          <div class="min-w-0">
            <div class="truncate font-medium">{{ org.name }}</div>
            <div class="truncate text-xs opacity-50">
              <HandleText :handle="org.handle" />
            </div>
          </div>
          <div class="col-start-2 flex items-center gap-1 sm:col-start-3">
            <span class="badge badge-sm badge-ghost">{{ orgRole }}</span>
            <span
              v-if="status !== ''"
              class="badge badge-sm"
              :class="status === 'active' ? 'badge-success' : 'badge-neutral'"
              >{{ status }}</span
            >
          </div>
        </RouterLink>
      </li>
    </ul>
    <div v-else>
      <p class="pb-4 text-sm opacity-60">
        You're not part of any organization yet.
      </p>
      <RouterLink :to="{ name: 'org' }" class="btn btn-sm btn-primary">
        Create or join an organization
      </RouterLink>
    </div>
  </BaseCard>
</template>

<style scoped></style>
