<script setup lang="ts">
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import BaseCard from "@/components/BaseCard.vue";
import TrashIconSVG from "@/components/TrashIconSVG.vue";
import ProfileLink from "@/components/ProfileLink.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { ref, type Ref } from "vue";
import { AlertType, type SearchResultUser } from "@/types";
import { useRoute } from "vue-router";
import { postToModalHost } from "@/utils/modal-host";
import AtHome from "@/components/AtHome.vue";

export interface Props {
  isModal?: boolean;
}

withDefaults(defineProps<Props>(), {
  isModal: false,
});

const store = useStateStore();

const route = useRoute();

const { contacts, info, connectionRequests } = storeToRefs(store);

const searchQuery: Ref<string> = ref("");
const searchResult: Ref<SearchResultUser | null> = ref(null);
const emptySearchResult: Ref<boolean> = ref(false);

// For modal
const hasOnMessage = ref(false);
if (route.query.hasOnMessage !== undefined) {
  hasOnMessage.value = true;
}

void (async () => {
  const contactsError = await store.fetchContacts();
  if (contactsError != null) {
    store.addAlert(contactsError);
  }

  const requestsError = await store.fetchConnectionRequests();
  if (requestsError != null) {
    store.addAlert(requestsError);
  }
})();

async function connectContact(userId: string) {
  searchQuery.value = "";
  searchResult.value = null;

  try {
    await http.post("/contacts/connect", { userId: userId });
    await store.fetchContacts();
    await store.fetchConnectionRequests();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function disconnectContact(contactUserId: string) {
  try {
    await http.put(`/contacts/${contactUserId}`);
    await store.fetchContacts();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function findUser() {
  searchResult.value = null;
  emptySearchResult.value = false;

  if (searchQuery.value === "") {
    return;
  }
  try {
    const response = await http.post("/users/find", {
      query: searchQuery.value,
    });

    if (response.data != null && response.data.length > 0) {
      searchResult.value = response.data[0];
    } else {
      emptySearchResult.value = true;
    }
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function addContact(userId: string) {
  searchQuery.value = "";
  searchResult.value = null;
  try {
    await http.post("/contacts", { userId: userId });
    await store.fetchContacts();
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function deleteContact(userId: string) {
  if (!window.confirm("You sure you want to delete this contact?")) return;

  try {
    await http.delete(`/contacts/${userId}`);
    await store.fetchContacts();
    store.addAlert("Contact deleted", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

async function deleteRequest(requestId: string): Promise<void> {
  if (!window.confirm("You sure you want to delete this connection request?"))
    return;

  try {
    await http.delete(`/connection_requests/${requestId}`);
    await store.fetchConnectionRequests();
    store.addAlert("Connection request deleted", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

function isContact(id: string): boolean {
  return contacts.value.some((c) => c.contactUserId === id);
}

function contactSentRequest(userId: string): boolean {
  return connectionRequests.value.some((r) => r.contactUserId === userId);
}

// For modal
async function selectUser(userId: string) {
  try {
    postToModalHost(userId);
  } catch (e) {
    store.addAlert(
      `Failed to post message to parent: ${getHttpErrorMessage(e)}`,
    );
  }
}
</script>

<template>
  <BaseCard v-if="info.home">
    <h2 class="card-title">Contacts</h2>
    <AtHome :home="info.home" what="contacts and requests" />
  </BaseCard>
  <BaseCard v-else>
    <h2 class="card-title">
      Contacts
      <span class="badge badge-sm badge-neutral">{{ contacts.length }}</span>
    </h2>
    <div>
      <form @submit.prevent="findUser()">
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
            placeholder="Search by ID, handle, or email"
            v-model="searchQuery"
            minlength="1"
            required
          />
        </label>
        <button class="sr-only">Search for User</button>
      </form>
      <div
        v-if="searchResult"
        class="mt-3 rounded-field border border-[var(--color-line)] p-3"
      >
        <div class="eyebrow pb-2">Search Result</div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="searchResult.name" size="sm" />
            <ProfileLink
              :isModal="isModal"
              :handle="searchResult.handle"
              class="link link-hover truncate"
              >{{ searchResult.name }}</ProfileLink
            >
          </div>
          <div class="flex items-center gap-1">
            <div
              v-if="searchResult.id === info.id"
              class="px-2 py-1 text-xs opacity-60"
            >
              Me
            </div>
            <template v-else>
              <div
                v-if="isContact(searchResult.id)"
                class="px-2 py-1 text-xs opacity-60"
              >
                Already a contact
              </div>
              <button
                v-if="contactSentRequest(searchResult.id)"
                class="btn btn-xs btn-success btn-outline"
                @click="connectContact(searchResult.id)"
              >
                Accept Connection Request
              </button>
              <button
                v-if="!isContact(searchResult.id)"
                class="btn btn-xs btn-primary"
                @click="addContact(searchResult.id)"
              >
                Add Contact
              </button>
              <button
                v-if="isModal && hasOnMessage"
                class="btn btn-xs btn-outline btn-primary"
                @click="selectUser(searchResult.id)"
              >
                Select
              </button>
            </template>
          </div>
        </div>
      </div>
      <div
        v-if="emptySearchResult"
        class="mt-3 rounded-field border border-[var(--color-line)] p-3"
      >
        <div class="eyebrow pb-1">Search Result</div>
        <div class="text-sm text-warning">No user found</div>
      </div>
    </div>

    <template v-if="!isModal && connectionRequests.length > 0">
      <h3 class="eyebrow pt-2">Connection Requests</h3>
      <ul class="rows">
        <li
          v-for="request in connectionRequests"
          :key="request.id"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="flex min-w-0 items-center gap-3">
            <AvatarInitials :name="request.name" size="sm" />
            <ProfileLink
              :isModal="isModal"
              :handle="request.handle"
              class="link link-hover truncate"
              >{{ request.name }}</ProfileLink
            >
          </div>
          <div class="ml-auto flex items-center gap-1">
            <div
              v-if="isContact(request.contactUserId)"
              class="px-2 py-1 text-xs opacity-60"
            >
              Is a contact
            </div>
            <button
              class="btn btn-xs btn-success btn-outline"
              @click="connectContact(request.contactUserId)"
            >
              Accept
            </button>
            <button
              class="btn btn-ghost btn-xs btn-square opacity-60 hover:text-error hover:opacity-100"
              @click="deleteRequest(request.id)"
            >
              <span class="sr-only">Delete Connection Request</span>
              <TrashIconSVG size="14" />
            </button>
          </div>
        </li>
      </ul>
    </template>

    <ul v-if="contacts.length > 0" class="rows">
      <li
        v-for="contact in contacts"
        :key="contact.id"
        class="flex flex-wrap items-center justify-between gap-2 py-2"
      >
        <div class="flex min-w-0 items-center gap-3">
          <AvatarInitials :name="contact.name" size="sm" />
          <ProfileLink
            :isModal="isModal"
            :handle="contact.handle"
            class="link link-hover truncate"
            >{{ contact.name }}</ProfileLink
          >
          <span
            v-if="contact.connected"
            class="badge badge-xs badge-success badge-soft"
            >connected</span
          >
        </div>
        <div class="ml-auto flex items-center gap-1">
          <div v-if="contact.request" class="px-2 py-1 text-xs opacity-60">
            Connection requested
          </div>
          <button
            v-if="contact.connected"
            class="btn btn-ghost btn-xs"
            @click="disconnectContact(contact.contactUserId)"
          >
            Disconnect
          </button>
          <button
            v-else-if="!contact.request"
            class="btn btn-xs btn-success btn-outline"
            @click="connectContact(contact.contactUserId)"
          >
            <template v-if="contactSentRequest(contact.contactUserId)"
              >Accept Connection Request</template
            >
            <template v-else>Connect</template>
          </button>
          <button
            v-if="isModal && hasOnMessage"
            class="btn btn-xs btn-outline btn-primary"
            @click="selectUser(contact.contactUserId)"
          >
            Select
          </button>
          <button
            class="btn btn-ghost btn-xs btn-square opacity-60 hover:text-error hover:opacity-100"
            @click="deleteContact(contact.contactUserId)"
          >
            <span class="sr-only">Delete Contact</span>
            <TrashIconSVG size="14" />
          </button>
        </div>
      </li>
    </ul>
    <p v-else class="text-sm opacity-60">
      No contacts yet. Search for people to add them.
    </p>
  </BaseCard>
</template>

<style scoped></style>
