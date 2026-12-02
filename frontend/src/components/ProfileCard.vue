<script setup lang="ts">
import HandleText from "./HandleText.vue";
import { ref, watch, type Ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import { getHttpErrorMessage, http } from "@/http";
import { isLoggedIn } from "@/utils/token";
import BaseCard from "@/components/BaseCard.vue";
import EmailIconSVG from "@/components/EmailIconSVG.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import AppListingCard from "@/components/AppListingCard.vue";
import { extensions } from "@/extensions";

export interface Props {
  isModal?: boolean;
}

withDefaults(defineProps<Props>(), {
  isModal: false,
});

const store = useStateStore();

const route = useRoute();
const router = useRouter();

const { info } = storeToRefs(store);

type ListedApp = {
  id: string;
  name: string;
  url: string;
  tagline?: string;
  iconUrl?: string;
};

type BaseProfile = {
  id: string;
  handle: string;
  name: string;
  apps: ListedApp[];
};

type UserProfile = BaseProfile & {
  type: "user";
  email?: string;
  isContact: boolean;
  isConnected: boolean;
  sentConnectionRequest: boolean;
  receivedConnectionRequest: boolean;
};

type OrgProfile = BaseProfile & {
  type: "org";
};

type Profile = UserProfile | OrgProfile;

const profile: Ref<Profile> = ref({
  id: "",
  handle: "",
  name: "",
  apps: [],
  type: "user",
  email: undefined,
  isContact: false,
  isConnected: false,
  sentConnectionRequest: false,
  receivedConnectionRequest: false,
});

watch(route, (newRoute) => {
  const newHandle = newRoute.params.handle as string | undefined;
  if (newHandle !== undefined && newHandle !== "") {
    handle.value = newHandle;
    void initUserData();
  }
});

const handle = ref(route.params.handle as string);

const loggedIn = ref(isLoggedIn());

async function getDetails(userId: string) {
  if (profile.value.type === "user") {
    const response = await http.get("/users/" + userId);
    profile.value.email = response.data.email;
    profile.value.isContact = response.data.isContact;
    profile.value.isConnected = response.data.isConnected;
    profile.value.sentConnectionRequest = response.data.sentConnectionRequest;
    profile.value.receivedConnectionRequest =
      response.data.receivedConnectionRequest;
    return;
  }
  // TODO get org details
  return;
}

async function initUserData() {
  try {
    const response = await http.get("/profiles/handle/" + handle.value);
    console.log("get init user data", response.data);
    profile.value = response.data;
    // if logged in, potentially get more info
    if (loggedIn.value && profile.value.id) {
      console.log("fetch details");
      await getDetails(profile.value.id);
    }
  } catch (e) {
    // Not found? surface
    store.addAlert(getHttpErrorMessage(e));
  }
}
void initUserData();

async function addContact(): Promise<void> {
  try {
    await http.post("/contacts/", { userId: profile.value.id });
    await getDetails(profile.value.id);
  } catch (e) {
    // Not found? surface
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function deleteContact(): Promise<void> {
  try {
    await http.delete("/contacts/" + profile.value.id);
    await getDetails(profile.value.id);
  } catch (e) {
    // Not found? surface
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function connectContact(): Promise<void> {
  try {
    await http.post("/contacts/connect", { userId: profile.value.id });
    await getDetails(profile.value.id);
  } catch (e) {
    // Not found? surface
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function disconnectContact(): Promise<void> {
  try {
    await http.put("/contacts/" + profile.value.id);
    await getDetails(profile.value.id);
  } catch (e) {
    // Not found? surface
    store.addAlert(getHttpErrorMessage(e));
  }
}
</script>

<template>
  <BaseCard v-if="profile.id">
    <div v-if="isModal">
      <button @click="router.back" class="link link-hover text-sm opacity-70">
        &larr; Back
      </button>
    </div>
    <div class="flex items-center gap-4">
      <AvatarInitials :name="profile.name" size="lg" />
      <div class="min-w-0">
        <h1 class="flex flex-wrap items-center gap-2 text-xl font-semibold">
          {{ profile.name }}
          <span class="badge badge-sm badge-ghost">{{ profile.type }}</span>
          <component
            :is="extensions.profileBadge"
            v-if="extensions"
            :profile="profile"
          />
        </h1>
        <div class="text-sm opacity-60">
          <HandleText :handle="profile.handle" />
        </div>
      </div>
    </div>

    <div v-if="profile.type === 'user'" class="flex flex-col gap-3">
      <div
        v-if="profile.email"
        class="flex items-center gap-2 rounded-field bg-base-200 px-3 py-2 text-sm"
      >
        <EmailIconSVG class="opacity-60" />
        <div class="truncate">{{ profile.email }}</div>
      </div>

      <!-- 
          Force steps 1. add contact, 2. connect, and then, 1. disconnection, 2. remove contact
          to communicate the relationship and avoid confusion of contacts and connections.
        -->
      <div
        v-if="loggedIn && profile.id !== info.id"
        class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-line)] pt-3"
      >
        <!-- Positive actions -->
        <div class="flex items-center gap-1">
          <button
            v-if="!profile.isContact"
            class="btn btn-sm btn-primary"
            @click="addContact"
          >
            Add Contact
          </button>
          <button
            v-if="
              profile.isContact &&
              !profile.isConnected &&
              !profile.sentConnectionRequest &&
              !profile.receivedConnectionRequest
            "
            class="btn btn-sm btn-primary"
            @click="connectContact"
          >
            Connect
          </button>
          <span
            v-if="profile.sentConnectionRequest"
            class="btn btn-sm btn-disabled"
            disabled
            >Connection requested</span
          >
          <button
            v-if="profile.receivedConnectionRequest"
            class="btn btn-sm btn-primary"
            @click="connectContact"
          >
            Accept Connection Request
          </button>
        </div>
        <!-- Negative actions -->
        <div class="flex items-center gap-1">
          <button
            v-if="profile.isConnected"
            class="btn btn-sm btn-ghost text-error"
            @click="disconnectContact"
          >
            Disconnect
          </button>
          <button
            v-if="profile.isContact && !profile.isConnected"
            class="btn btn-sm btn-ghost text-error"
            @click="deleteContact"
          >
            Remove Contact
          </button>
        </div>
      </div>
    </div>

    <section v-if="profile.apps.length > 0" class="flex flex-col gap-2">
      <h2 class="text-sm font-semibold opacity-70">Apps</h2>
      <AppListingCard
        v-for="app in profile.apps"
        :key="app.id"
        :name="app.name"
        :url="app.url"
        :tagline="app.tagline"
        :icon-url="app.iconUrl"
      />
    </section>
  </BaseCard>
</template>

<style scoped></style>
