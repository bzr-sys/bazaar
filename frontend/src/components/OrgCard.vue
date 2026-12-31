<script setup lang="ts">
import HandleText from "./HandleText.vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import ProfileLink from "./ProfileLink.vue";
import AvatarInitials from "./AvatarInitials.vue";
import CopyField from "./CopyField.vue";
import OrgDatabases from "./OrgDatabases.vue";
import OrgDomains from "./OrgDomains.vue";
import StorageUsage, { type Usage } from "./StorageUsage.vue";
import TeamPermissions from "./TeamPermissions.vue";
import { useOrgStatus } from "@/composables/orgStatus";
import { extensions } from "@/extensions";
import { normalizeOrgDetail, type OrgDetail } from "@/utils/org-detail";

const { orgId, isModal = false } = defineProps<{
  orgId: string;
  isModal?: boolean;
}>();

const store = useStateStore();
const { info, userInfo } = storeToRefs(store);

const showInviteMember = ref(false);
const inviteMemberQuery = ref("");

const org: Ref<OrgDetail | undefined> = ref();
const loadError = ref("");
void fetchOrg();
async function fetchOrg() {
  loadError.value = "";
  try {
    const response = await http.get("/organizations/" + orgId);
    const normalized = normalizeOrgDetail(response.data);
    if (!normalized) {
      loadError.value = "No org with this ID found";
      return;
    }
    org.value = normalized;
    void store.fetchOrgUsersInfo(normalized);
  } catch (e) {
    loadError.value = getHttpErrorMessage(e);
  }
}

// Owners get the org's storage: used, and the limits on it and its apps' pool
const usage: ComputedRef<Usage | null> = computed(() => {
  const o = org.value;
  if (o?.dbStorageUsedBytes == null) return null;
  return {
    dbStorageUsedBytes: o.dbStorageUsedBytes,
    dbStorageLimitBytes: o.dbStorageLimitBytes ?? null,
    blobStorageUsedBytes: o.blobStorageUsedBytes ?? 0,
    blobStorageLimitBytes: o.blobStorageLimitBytes ?? null,
    appDbStorageUsedBytes: o.appDbStorageUsedBytes ?? 0,
    appDbStorageLimitBytes: o.appDbStorageLimitBytes ?? null,
    appBlobStorageUsedBytes: o.appBlobStorageUsedBytes ?? 0,
    appBlobStorageLimitBytes: o.appBlobStorageLimitBytes ?? null,
  };
});

const isOrgAdmin: ComputedRef<boolean> = computed(() => {
  if (!org.value) {
    return false;
  }
  return org.value.admins.includes(info.value.id);
});

// Without a deployment that limits it, an org takes anyone
const takesMembers: ComputedRef<boolean> = computed(
  () => org.value != null && (extensions?.takesMembers(org.value) ?? true),
);

const notInTeam: ComputedRef<boolean> = computed(() => {
  if (!org.value) {
    return false;
  }
  return (
    !org.value.primaryTeam.admins.includes(info.value.id) &&
    !org.value.primaryTeam.members.includes(info.value.id)
  );
});

// Members and owners see who's in the team; others get no lists to show
const canSeeMembers: ComputedRef<boolean> = computed(
  () => isOrgAdmin.value || !notInTeam.value,
);

const requestedMembership: ComputedRef<boolean> = computed(() => {
  if (!org.value) {
    return false;
  }
  return org.value.primaryTeam.requests.includes(info.value.id);
});

function getUserName(id: string) {
  if (userInfo.value[id] !== undefined) {
    return userInfo.value[id].name;
  }
  return id;
}

function getUserHandle(id: string) {
  if (userInfo.value[id] !== undefined) {
    return userInfo.value[id].handle;
  }
  return "";
}

const isTeamAdmin: ComputedRef<boolean> = computed(() => {
  if (!org.value) {
    return false;
  }
  return org.value.primaryTeam.admins.includes(info.value.id);
});

// Owners can make any admin or member an owner
const ownerCandidates = computed(() => {
  if (!org.value) return [];
  const team = org.value.primaryTeam;
  return [...new Set([...team.admins, ...team.members])].filter(
    (id) => !org.value!.admins.includes(id),
  );
});
const newOwnerId = ref("");
const confirmingOwnerRemoval = ref<string | null>(null);

// Keys of the actions whose request runs: their buttons stay disabled
const busy = ref(new Set<string>());

async function run(key: string, request: () => Promise<unknown>) {
  if (busy.value.has(key)) return;
  busy.value.add(key);
  try {
    await request();
    await fetchOrg();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  } finally {
    busy.value.delete(key);
  }
}

async function addOwner() {
  if (!newOwnerId.value) return;
  await run("addOwner", async () => {
    await http.put(`/organizations/${orgId}/addAdmin`, {
      userId: newOwnerId.value,
    });
    newOwnerId.value = "";
    await store.fetchOrgs();
  });
}

async function removeOwner(userId: string) {
  await run(`owner:${userId}`, async () => {
    await http.put(`/organizations/${orgId}/removeAdmin`, { userId });
    await store.fetchOrgs();
  });
  confirmingOwnerRemoval.value = null;
}

// GET /apps lists apps of orgs you own
const orgApps = computed(() =>
  store.apps.filter((a) => a.ownerType === "org" && a.ownerId === orgId),
);
if (!isModal) {
  void store.fetchApps();
}

// The org's DB in one app: which app to look at, of those it has a DB in
const permissionsAppId = ref("");
const permissionsApps = ref<{ id: string; name: string }[] | null>(null);
watch(
  isTeamAdmin,
  async (admin) => {
    if (!admin || isModal || permissionsApps.value !== null) return;
    try {
      const response = await http.get(`/teams/${orgId}/permissions/apps`);
      permissionsApps.value = response.data.apps;
    } catch (e) {
      store.addAlert(getHttpErrorMessage(e));
    }
  },
  { immediate: true },
);

function demoteAdmin(teamId: string, userId: string) {
  return run(`admin:${userId}`, () =>
    http.put(`/teams/${teamId}/demoteAdmin`, { userId }),
  );
}

function requestMembership(teamId: string) {
  return run("requestMembership", () =>
    http.put(`/teams/${teamId}/requestMembership`),
  );
}

async function inviteMember(teamId: string) {
  if (inviteMemberQuery.value === "") {
    return;
  }
  await run("inviteMember", async () => {
    await http.put(`/teams/${teamId}/inviteMember`, {
      query: inviteMemberQuery.value,
    });
    showInviteMember.value = false;
    inviteMemberQuery.value = "";
  });
}

function promoteAdmin(teamId: string, userId: string) {
  return run(`member:${userId}`, () =>
    http.put(`/teams/${teamId}/promoteAdmin`, { userId }),
  );
}

function removeMember(teamId: string, userId: string) {
  return run(`member:${userId}`, () =>
    http.put(`/teams/${teamId}/removeMember`, { userId }),
  );
}

function leaveMembership(teamId: string) {
  return run(`member:${info.value.id}`, () =>
    http.put(`/teams/${teamId}/leaveMembership`),
  );
}

function acceptInvite(teamId: string) {
  return run(`invite:${info.value.id}`, () =>
    http.put(`/teams/${teamId}/acceptInvite`),
  );
}

function rescindInvite(teamId: string, userId: string) {
  return run(`invite:${userId}`, () =>
    http.put(`/teams/${teamId}/rescindInvite`, { userId }),
  );
}

function acceptRequest(teamId: string, userId: string) {
  return run(`request:${userId}`, () =>
    http.put(`/teams/${teamId}/acceptRequest`, { userId }),
  );
}
</script>

<template>
  <div v-if="loadError">
    <p>{{ loadError }}</p>
  </div>
  <div v-else-if="!org">
    <p class="opacity-60">Loading...</p>
  </div>
  <div v-else class="flex flex-col gap-6">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div class="flex min-w-0 items-center gap-4">
        <AvatarInitials :name="org.name" size="lg" />
        <div class="min-w-0">
          <h1 class="flex flex-wrap items-center gap-2 text-xl font-semibold">
            {{ org.name }}
            <span
              v-if="useOrgStatus(org) !== ''"
              class="badge badge-sm"
              :class="
                useOrgStatus(org) === 'active'
                  ? 'badge-success'
                  : 'badge-neutral'
              "
              aria-label="organization-status"
              >{{ useOrgStatus(org) }}</span
            >
          </h1>
          <ProfileLink
            :isModal="isModal"
            :handle="org.handle"
            class="link link-hover text-sm opacity-60"
            ><HandleText :handle="org.handle"
          /></ProfileLink>
        </div>
      </div>
      <component
        :is="extensions.orgActions"
        v-if="extensions && isOrgAdmin"
        :org="org"
        :isModal="isModal"
        :compact="false"
      />
    </div>

    <div class="grid gap-x-4 gap-y-3 sm:grid-cols-[1fr_auto]">
      <div class="min-w-0">
        <label for="org-id" class="label pt-0">Organization ID</label>
        <CopyField id="org-id" :value="org.id" />
      </div>
      <component :is="extensions.orgDetails" v-if="extensions" :org="org" />
    </div>

    <!-- Owners: invitees and up get them -->
    <section v-if="org.admins.length > 0">
      <h2 class="eyebrow flex items-center gap-2">
        Owners
        <span class="badge badge-xs badge-neutral">{{
          org.admins.length
        }}</span>
      </h2>
      <ul class="rows">
        <li
          v-for="admin in org.admins"
          :key="admin"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="getUserName(admin)" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ getUserName(admin) }}</div>
              <ProfileLink
                v-if="getUserHandle(admin)"
                :isModal="isModal"
                :handle="getUserHandle(admin)"
                class="link link-hover block truncate text-xs opacity-50"
              >
                <HandleText :handle="getUserHandle(admin)" />
              </ProfileLink>
            </div>
          </div>
          <div
            v-if="isOrgAdmin && !isModal && org.admins.length > 1"
            class="ml-auto flex gap-1"
          >
            <template v-if="confirmingOwnerRemoval === admin">
              <button
                class="btn btn-ghost btn-xs"
                @click="confirmingOwnerRemoval = null"
              >
                Keep
              </button>
              <button
                class="btn btn-xs btn-error"
                :disabled="busy.has(`owner:${admin}`)"
                @click="removeOwner(admin)"
              >
                {{ admin === info.id ? "Stop being owner" : "Remove owner" }}
              </button>
            </template>
            <button
              v-else
              class="btn btn-ghost btn-xs text-error"
              @click="confirmingOwnerRemoval = admin"
            >
              Remove
            </button>
          </div>
        </li>
      </ul>
      <form
        v-if="isOrgAdmin && !isModal && ownerCandidates.length > 0"
        class="flex flex-col gap-2 pt-2 sm:flex-row"
        @submit.prevent="addOwner"
      >
        <label class="sr-only" for="new-owner">New owner</label>
        <select
          id="new-owner"
          v-model="newOwnerId"
          class="select select-sm grow"
          required
        >
          <option value="" disabled>Choose an admin or member</option>
          <option v-for="id in ownerCandidates" :key="id" :value="id">
            {{ getUserName(id) }}
            {{ getUserHandle(id) ? `(@${getUserHandle(id)})` : "" }}
          </option>
        </select>
        <button class="btn btn-sm" :disabled="busy.has('addOwner')">
          Make owner
        </button>
      </form>
      <p v-if="isOrgAdmin && !isModal" class="pt-1 text-xs opacity-50">
        Owners manage the org's apps and email domains, and export its data.
      </p>
    </section>

    <!-- <h1 class="card-title pt-3">
        <div class="flex flex-col md:flex-row justify-between gap-4 w-full">
          <div>
            Teams <span class="badge badge-neutral">{{ orgTeams[org.id].length || 0 }}</span>
          </div>
          <div class="flex flex-col sm:flex-row gap-2" v-if="!showCreateTeam && isOrgAdmin">
            <button class="btn btn-xs btn-outline" @click="showCreateTeam = true">Create Team</button>
          </div>
        </div>
      </h1>
      <div v-if="showCreateTeam" class="pb-4">
        <form @submit.prevent="createTeam(org.id)" class="grid gap-2">
          <label class="input flex items-center gap-2">
            <input type="text" class="grow" placeholder="Name" v-model="createTeamName" minlength="4" required />
          </label>
          <button class="btn btn-xs btn-outline btn-success">Create Team</button>
          <button class="btn btn-xs btn-outline" @click="showCreateTeam = false">Cancel</button>
        </form>
      </div>

      <div v-if="orgTeams[org.id]">
        <div v-for="team in orgTeams[org.id]">
          <p class="cursor-pointer" @click="selectedTeam = team">
            {{ team.name }} <span class="badge badge-neutral capitalize">{{ role(team) }}</span>
          </p>
        </div>
      </div>
    </BaseCard>

    <BaseCard v-if="selectedTeam" :title="selectedTeam.name"> -->

    <!-- Admins: invitees and up get them -->
    <section v-if="org.primaryTeam.admins.length > 0">
      <h2 class="eyebrow flex items-center gap-2">
        Admins
        <span class="badge badge-xs badge-neutral">{{
          org.primaryTeam.admins.length
        }}</span>
      </h2>
      <ul class="rows">
        <li
          v-for="admin in org.primaryTeam.admins"
          :key="admin"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="getUserName(admin)" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ getUserName(admin) }}</div>
              <ProfileLink
                v-if="getUserHandle(admin)"
                :isModal="isModal"
                :handle="getUserHandle(admin)"
                class="link link-hover block truncate text-xs opacity-50"
              >
                <HandleText :handle="getUserHandle(admin)" />
              </ProfileLink>
            </div>
          </div>
          <div
            v-if="isTeamAdmin && org.primaryTeam.admins.length > 1"
            class="ml-auto"
          >
            <button
              class="btn btn-ghost btn-xs"
              :disabled="busy.has(`admin:${admin}`)"
              @click="demoteAdmin(org.primaryTeam.id, admin)"
            >
              Demote
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Members -->
    <section>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="eyebrow flex items-center gap-2">
          Members
          <span v-if="canSeeMembers" class="badge badge-xs badge-neutral">{{
            org.primaryTeam.members.length
          }}</span>
        </h2>
        <button
          v-if="isTeamAdmin && takesMembers"
          class="btn btn-xs"
          @click="showInviteMember = true"
        >
          Invite Member
        </button>
        <button
          v-else-if="notInTeam && !requestedMembership"
          class="btn btn-xs btn-primary"
          :disabled="busy.has('requestMembership')"
          @click="requestMembership(org.primaryTeam.id)"
        >
          Request Membership
        </button>
        <div v-if="requestedMembership" class="px-2 py-1 text-xs opacity-60">
          Requested membership
        </div>
      </div>

      <div
        v-if="showInviteMember"
        class="mt-2 rounded-field border border-[var(--color-line)] p-3"
      >
        <form
          @submit.prevent="inviteMember(org.primaryTeam.id)"
          class="flex flex-col gap-2 sm:flex-row"
        >
          <label class="input input-sm flex grow items-center gap-2">
            <input
              type="text"
              class="grow"
              placeholder="User handle or email"
              v-model="inviteMemberQuery"
              minlength="1"
              required
            />
          </label>
          <div class="flex gap-2">
            <button
              class="btn btn-sm btn-ghost"
              type="button"
              @click="showInviteMember = false"
            >
              Cancel
            </button>
            <button
              class="btn btn-sm btn-primary"
              :disabled="busy.has('inviteMember')"
            >
              Invite Member
            </button>
          </div>
        </form>
      </div>

      <ul v-if="canSeeMembers" class="rows">
        <li
          v-for="member in org.primaryTeam.members"
          :key="member"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="getUserName(member)" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ getUserName(member) }}</div>
              <ProfileLink
                v-if="getUserHandle(member)"
                :isModal="isModal"
                :handle="getUserHandle(member)"
                class="link link-hover block truncate text-xs opacity-50"
              >
                <HandleText :handle="getUserHandle(member)" />
              </ProfileLink>
            </div>
          </div>
          <div class="ml-auto flex gap-1">
            <button
              v-if="isTeamAdmin"
              class="btn btn-ghost btn-xs"
              :disabled="busy.has(`member:${member}`)"
              @click="promoteAdmin(org.primaryTeam.id, member)"
            >
              Promote
            </button>
            <button
              v-if="isTeamAdmin"
              class="btn btn-ghost btn-xs text-error"
              :disabled="busy.has(`member:${member}`)"
              @click="removeMember(org.primaryTeam.id, member)"
            >
              Remove
            </button>
            <button
              v-if="member === info.id"
              class="btn btn-ghost btn-xs text-error"
              :disabled="busy.has(`member:${member}`)"
              @click="leaveMembership(org.primaryTeam.id)"
            >
              Leave Membership
            </button>
          </div>
        </li>
      </ul>
      <p
        v-if="canSeeMembers && org.primaryTeam.members.length === 0"
        class="pt-1 text-sm opacity-50"
      >
        No members yet.
      </p>
    </section>

    <!-- Invited -->
    <section v-if="org.primaryTeam.invites.length > 0">
      <h3 class="eyebrow flex items-center gap-2">
        Invited
        <span class="badge badge-xs badge-neutral">{{
          org.primaryTeam.invites.length
        }}</span>
      </h3>
      <ul class="rows">
        <li
          v-for="invite in org.primaryTeam.invites"
          :key="invite"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="getUserName(invite)" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ getUserName(invite) }}</div>
              <ProfileLink
                v-if="getUserHandle(invite)"
                :isModal="isModal"
                :handle="getUserHandle(invite)"
                class="link link-hover block truncate text-xs opacity-50"
              >
                <HandleText :handle="getUserHandle(invite)" />
              </ProfileLink>
            </div>
          </div>
          <div class="ml-auto flex gap-1">
            <button
              v-if="isTeamAdmin"
              class="btn btn-ghost btn-xs text-error"
              :disabled="busy.has(`invite:${invite}`)"
              @click="rescindInvite(org.primaryTeam.id, invite)"
            >
              Rescind
            </button>
            <button
              v-else-if="invite === info.id"
              class="btn btn-xs btn-primary"
              :disabled="busy.has(`invite:${invite}`)"
              @click="acceptInvite(org.primaryTeam.id)"
            >
              Accept
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Requests -->
    <section v-if="isTeamAdmin">
      <h2 class="eyebrow flex items-center gap-2">
        Requests
        <span class="badge badge-xs badge-neutral">{{
          org.primaryTeam.requests.length
        }}</span>
      </h2>
      <ul class="rows">
        <li
          v-for="request in org.primaryTeam.requests"
          :key="request"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="getUserName(request)" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ getUserName(request) }}</div>
              <ProfileLink
                v-if="getUserHandle(request)"
                :isModal="isModal"
                :handle="getUserHandle(request)"
                class="link link-hover block truncate text-xs opacity-50"
              >
                <HandleText :handle="getUserHandle(request)" />
              </ProfileLink>
            </div>
          </div>
          <button
            class="btn btn-xs btn-primary ml-auto"
            :disabled="busy.has(`request:${request}`)"
            @click="acceptRequest(org.primaryTeam.id, request)"
          >
            Accept
          </button>
        </li>
      </ul>
      <p
        v-if="org.primaryTeam.requests.length === 0"
        class="pt-1 text-sm opacity-50"
      >
        No pending requests.
      </p>
    </section>

    <!-- Apps the org owns -->
    <section v-if="isOrgAdmin && !isModal">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="eyebrow flex items-center gap-2">
          Apps
          <span class="badge badge-xs badge-neutral">{{ orgApps.length }}</span>
        </h2>
        <RouterLink
          :to="{ name: 'appCreate', query: { orgId: org.id } }"
          class="btn btn-xs"
          >Create App</RouterLink
        >
      </div>
      <ul class="rows">
        <li v-for="app in orgApps" :key="app.id">
          <RouterLink
            :to="{ name: 'app', params: { appId: app.id } }"
            class="flex items-center gap-3 py-2 hover:opacity-80"
          >
            <AvatarInitials :name="app.name" size="sm" />
            <div class="min-w-0">
              <div class="truncate text-sm">{{ app.name }}</div>
              <div class="truncate font-mono text-xs opacity-50">
                {{ app.url }}
              </div>
            </div>
          </RouterLink>
        </li>
      </ul>
      <p v-if="orgApps.length === 0" class="pt-1 text-sm opacity-50">
        This organization doesn't own any apps yet.
      </p>
    </section>

    <!-- The org's storage, to its owners -->
    <section v-if="usage && !isModal">
      <h2 class="eyebrow pb-2">Storage</h2>
      <StorageUsage :usage="usage" />
    </section>

    <!-- The org's data in apps -->
    <section v-if="isOrgAdmin && !isModal">
      <h2 class="eyebrow">Data</h2>
      <p class="pt-1 text-sm opacity-60">
        What apps store for this organization and its teams. Download each
        database as a SQLite file and its files as a zip.
      </p>
      <OrgDatabases :org-id="org.id" />
    </section>

    <!-- Email sending domains -->
    <section v-if="isOrgAdmin && !isModal">
      <h2 class="eyebrow">Email domains</h2>
      <p class="pb-2 pt-1 text-sm opacity-60">
        Once a domain is verified, emails that apps send for members with an
        address at that domain come from their own address instead of a shared
        notifications address.
      </p>
      <OrgDomains :org-id="org.id" />
    </section>

    <!-- Org DB permissions, per app -->
    <section v-if="isTeamAdmin && !isModal">
      <h2 class="eyebrow">Org DB permissions</h2>
      <p class="pb-2 pt-1 text-sm opacity-60">
        Each app keeps a separate database for this organization. Apps set up
        who can access it through the SDK. If its default permissions were
        deleted, nobody can get in: restore them here.
      </p>
      <p v-if="permissionsApps?.length === 0" class="text-sm opacity-50">
        No app has a database for this organization yet.
      </p>
      <template v-else-if="permissionsApps !== null">
        <label class="sr-only" for="permissions-app">App</label>
        <select
          id="permissions-app"
          v-model="permissionsAppId"
          class="select select-sm w-full"
        >
          <option value="" disabled>Choose an app…</option>
          <option v-for="a in permissionsApps" :key="a.id" :value="a.id">
            {{ a.name }}
          </option>
        </select>
      </template>
      <div v-if="permissionsAppId" class="pt-3">
        <TeamPermissions
          :key="permissionsAppId"
          :team-id="org.id"
          :app-id="permissionsAppId"
          auto-load
        />
      </div>
    </section>
  </div>
</template>

<style scoped></style>
