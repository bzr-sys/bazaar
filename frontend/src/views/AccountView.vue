<script setup lang="ts">
import BaseCard from "@/components/BaseCard.vue";
import ConnectedTools from "@/components/ConnectedTools.vue";
import ServerRegistry from "@/components/ServerRegistry.vue";
import TrashIconSVG from "@/components/TrashIconSVG.vue";
import AppNotifications from "@/components/AppNotifications.vue";
import ProfileLink from "@/components/ProfileLink.vue";
import PageHeader from "@/components/PageHeader.vue";
import { useStateStore } from "@/stores/state";
import { formatDate, logoutUtil } from "@/utils";
import { extensions } from "@/extensions";
import { getHttpErrorMessage, http } from "@/http";
import { AlertType, type Session } from "@/types";
import { ref, watch } from "vue";
import { storeToRefs } from "pinia";

const store = useStateStore();
const { info } = storeToRefs(store);

const name = ref(info.value.name);
watch(
  () => info.value.name,
  (n) => (name.value = n),
);
const savingName = ref(false);

async function saveName() {
  savingName.value = true;
  const error = await store.updateMyName(name.value.trim());
  savingName.value = false;
  if (error != null) {
    store.addAlert(error);
  } else {
    store.addAlert("Name saved", AlertType.SUCCESS);
  }
}

/** Dashboard logins, this device's first */
const logins = ref<Session[]>([]);

async function loadLogins() {
  try {
    const all: Session[] = (await http.get("/sessions")).data;
    logins.value = all
      .filter((s) => s.appId === "")
      .sort((a, b) => Number(b.current === true) - Number(a.current === true));
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}
void loadLogins();

/** Ends another device's login */
async function logOutDevice(id: string) {
  try {
    await http.delete(`/sessions/${id}`);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  await loadLogins();
}

const loggingOut = ref(false);

/** Ends every dashboard login, this one included */
async function logoutEverywhere() {
  loggingOut.value = true;
  try {
    await http.post("/users/logout-everywhere");
    logoutUtil();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
    loggingOut.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-2xl pt-8 sm:pt-10">
    <PageHeader title="Account" />
    <div class="flex flex-col gap-4">
      <BaseCard title="Profile" heading-level="h2">
        <template #actions>
          <ProfileLink :handle="info.handle" class="btn btn-ghost btn-xs"
            >Public Profile</ProfileLink
          >
        </template>
        <div class="grid gap-x-4 gap-y-3 sm:grid-cols-2">
          <form @submit.prevent="saveName">
            <label for="name" class="label">Name</label>
            <div class="flex gap-2">
              <input
                id="name"
                type="text"
                class="input"
                v-model="name"
                required
              />
              <button
                v-if="name.trim() !== info.name"
                class="btn btn-primary"
                :disabled="savingName || name.trim() === ''"
              >
                Save
              </button>
            </div>
          </form>
          <div>
            <label for="handle" class="label">Handle</label>
            <input
              id="handle"
              type="text"
              class="input read-only:opacity-70"
              readonly
              :value="info.handle"
            />
          </div>
          <div class="sm:col-span-2">
            <label for="email" class="label">Email</label>
            <input
              id="email"
              type="text"
              class="input read-only:opacity-70"
              readonly
              :value="info.email"
            />
            <div class="pt-1 text-xs opacity-60">
              Visible only to connected contacts
            </div>
          </div>
          <!-- Both columns, unless a deployment adds a field after it -->
          <div class="sm:col-span-2 sm:[&:has(+*)]:col-span-1">
            <label for="user-id" class="label">User ID</label>
            <input
              id="user-id"
              type="text"
              class="input font-mono text-sm read-only:opacity-70"
              readonly
              :value="info.id"
            />
          </div>
          <component
            :is="extensions.accountFields"
            v-if="extensions"
            :info="info"
          />
        </div>
      </BaseCard>

      <component
        :is="card"
        v-for="(card, i) in extensions?.accountCards ?? []"
        :key="i"
      />

      <AppNotifications />
      <ConnectedTools />
      <ServerRegistry />

      <BaseCard title="Logins" heading-level="h2">
        <ul v-if="logins.length > 0" class="rows mb-3">
          <li
            v-for="l of logins"
            :key="l.id"
            class="flex items-center justify-between gap-3 py-2.5"
          >
            <div class="min-w-0">
              <div class="text-sm">
                Signed in {{ formatDate(l.created, true) }}
                <span v-if="l.current" class="badge badge-sm ml-1"
                  >This device</span
                >
              </div>
              <div class="font-mono text-xs opacity-50">{{ l.userIp }}</div>
            </div>
            <button
              v-if="!l.current"
              class="btn btn-ghost btn-xs btn-square opacity-60 hover:text-error hover:opacity-100"
              @click="logOutDevice(l.id)"
            >
              <span class="sr-only">Log out this device</span>
              <TrashIconSVG size="14" />
            </button>
          </li>
        </ul>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-sm opacity-80">
            Log out on every device, this one included, and end every connected
            tool.
          </p>
          <button
            class="btn btn-sm"
            :disabled="loggingOut"
            @click="logoutEverywhere"
          >
            Log out everywhere
          </button>
        </div>
      </BaseCard>
    </div>
  </div>
</template>

<style scoped></style>
