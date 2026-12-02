<script setup lang="ts">
import HandleText from "./HandleText.vue";
import { getHttpErrorMessage } from "@/http";
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import { ref, watch } from "vue";
import { type Org, type Team } from "@/types";
import { useRoute, useRouter } from "vue-router";
import BaseCard from "@/components/BaseCard.vue";
import CreateOrgForm from "./CreateOrgForm.vue";
import SearchOrg from "./SearchOrg.vue";
import OrgCard from "./OrgCard.vue";
import AvatarInitials from "./AvatarInitials.vue";
import { useOrgStatus } from "@/composables/orgStatus";
import { extensions } from "@/extensions";
import { postToModalHost } from "@/utils/modal-host";

export interface Props {
  isModal?: boolean;
}

withDefaults(defineProps<Props>(), {
  isModal: false,
});

const route = useRoute();

// For modal
const hasOnMessage = ref(false);
if (route.query.hasOnMessage !== undefined) {
  hasOnMessage.value = true;
}

// For modal
async function selectTeam(teamId: string) {
  try {
    postToModalHost(teamId);
  } catch (e) {
    console.log("selectTeam", e);
    store.addAlert(
      `Failed to post message to parent: ${getHttpErrorMessage(e)}`,
    );
  }
}

const store = useStateStore();
const { info, orgs } = storeToRefs(store);

// Load
void (async () => {
  const orgsError = await store.fetchOrgs();
  if (orgsError != null) {
    store.addAlert(orgsError);
  }

  const teamsError = await store.fetchTeams();
  if (teamsError != null) {
    store.addAlert(teamsError);
  }
})();

// create Org
// * add Admin
// * remove Admin
//
// * find Org and its teams
// * request membership
//
// create Team
// list Teams (expand user/org for primary teams, and members for all?)
// * inviteMember (if admin)
// * promoteAdmin (if admin)
// * demoteAdmin (if admin)
// * acceptRequest
// *
//
//
// show invitations + accept invite

const router = useRouter();

function queryOrgId(): string | null {
  const id = route.query.orgId;
  return typeof id === "string" && id !== "" ? id : null;
}

const selectedOrgId = ref<string | null>(queryOrgId());
watch(
  () => route.query.orgId,
  () => (selectedOrgId.value = queryOrgId()),
);

function closeOrg() {
  selectedOrgId.value = null;
  if (route.query.orgId !== undefined) {
    const query = { ...route.query };
    delete query.orgId;
    void router.replace({ query });
  }
}

const showCreateOrg = ref(false);

function role(team: Team | null | undefined) {
  if (!team) return "none";
  const userId = info.value.id;
  // Migrated teams can omit these arrays. A throw here blanks the whole card.
  if (team.admins?.includes(userId)) return "admin";
  if (team.members?.includes(userId)) return "member";
  if (team.requests?.includes(userId)) return "requested";
  if (team.invites?.includes(userId)) return "invited";
  return "none";
}

// Org owners (org admins) show as owners, like on the dashboard
function displayRole(org: Org) {
  if (org.admins?.includes(info.value.id) === true) return "owner";
  return role(org.primaryTeam);
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <template v-if="selectedOrgId">
      <div :class="{ 'px-4 pt-2': isModal }">
        <button
          type="button"
          class="text-sm opacity-60 hover:opacity-100"
          @click="closeOrg"
        >
          &larr; Organizations
        </button>
      </div>
      <BaseCard>
        <OrgCard
          :key="selectedOrgId"
          :orgId="selectedOrgId"
          :isModal="isModal"
        />
      </BaseCard>
    </template>
    <BaseCard v-else-if="showCreateOrg">
      <CreateOrgForm
        @hide-create-org="showCreateOrg = false"
        :isModal="isModal"
      />
    </BaseCard>
    <template v-else>
      <header
        class="flex flex-wrap items-end justify-between gap-3"
        :class="{ 'px-4 pt-2': isModal }"
      >
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Organizations</h1>
          <p v-if="!isModal" class="pt-1 text-sm opacity-60">
            Share apps and data with a team. Organizations have their own
            members and apps.
          </p>
        </div>
        <button
          v-if="orgs.length > 0"
          class="btn btn-sm btn-primary"
          @click="showCreateOrg = true"
        >
          Create Organization
        </button>
      </header>

      <BaseCard>
        <h2 class="card-title">
          My organizations
          <span class="badge badge-sm badge-neutral">{{ orgs.length }}</span>
        </h2>

        <ul v-if="orgs.length > 0" class="rows -mx-2">
          <li
            v-for="org in orgs"
            :key="org.id"
            class="flex flex-wrap items-center gap-3 rounded-field px-2 py-2.5 hover:bg-base-200"
          >
            <!-- One button: avatar, name and handle all open the org -->
            <button
              type="button"
              @click="selectedOrgId = org.id"
              class="flex min-w-40 flex-1 items-center gap-3 text-left"
            >
              <AvatarInitials :name="org.name" size="sm" />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">{{ org.name }}</span>
                <span class="block truncate text-xs opacity-50">
                  <HandleText :handle="org.handle" />
                </span>
              </span>
            </button>
            <div class="flex items-center gap-1">
              <span class="badge badge-sm badge-ghost capitalize">{{
                displayRole(org)
              }}</span>
              <span
                v-if="!['active', ''].includes(useOrgStatus(org))"
                class="badge badge-sm badge-neutral"
                >{{ useOrgStatus(org) }}</span
              >
              <!-- An owner's way to get the org going, from the deployment -->
              <component
                :is="extensions.orgActions"
                v-if="
                  extensions &&
                  role(org.primaryTeam) === 'admin' &&
                  useOrgStatus(org) !== 'active'
                "
                :org="org"
                :isModal="isModal"
                :compact="true"
              />
              <button
                v-else-if="isModal && hasOnMessage"
                class="btn btn-xs btn-outline btn-primary"
                @click="selectTeam(org.id)"
              >
                Select
              </button>
            </div>
          </li>
        </ul>
        <div v-else class="py-6 text-center">
          <p class="pb-4 opacity-70">Create your first organization</p>
          <button class="btn btn-primary" @click="showCreateOrg = true">
            Create Organization
          </button>
        </div>
      </BaseCard>

      <BaseCard>
        <SearchOrg @select-org="(org) => (selectedOrgId = org.id)" />
      </BaseCard>
    </template>
  </div>
</template>

<style scoped></style>
