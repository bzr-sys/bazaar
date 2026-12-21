<script setup lang="ts">
import HandleText from "./HandleText.vue";
import { storeToRefs } from "pinia";
import { logOut } from "@/utils/log-out";
import { useStateStore } from "@/stores/state";
import LogoFullSVG from "@/components/LogoFullSVG.vue";
import LogoIconSVG from "@/components/LogoIconSVG.vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { useRoute } from "vue-router";
import {
  computed,
  onMounted,
  onUnmounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import {
  DEVELOPERS_PATH,
  OAUTH2_PATH,
  MODAL_PATH,
  LOGIN_PATH,
  LINK_PATH,
  ONBOARDING_PATH,
} from "@/router";
import ProfileLink from "./ProfileLink.vue";
import { extensions } from "@/extensions";
import { isProfileComplete } from "@bzr/bazaar-server/utils/profile.js";

const store = useStateStore();
const route = useRoute();

const { authenticated, info } = storeToRefs(store);

const routePath = ref("");
const isMenuDropdownExpanded = ref(false);

const mainDropdown = useTemplateRef<HTMLElement>("main-dropdown");
const mainDropdownButton = useTemplateRef<HTMLElement>("main-dropdown-button");

watch(route, (newRoute) => {
  routePath.value = newRoute.path;
});

watch(authenticated, async (newAuthenticated) => {
  if (!newAuthenticated) return;

  void fetchInfo();
});

async function fetchInfo(): Promise<void> {
  if (!authenticated.value) return;

  const myInfoError = await store.fetchMyInfo();
  if (myInfoError != null) {
    store.addAlert(myInfoError);
  }
  // Orgs need a finished profile. Onboarding only needs the user.
  if (!isProfileComplete(store.info)) return;
  const orgError = await store.fetchOrgs();
  if (orgError != null) {
    store.addAlert(orgError);
  }
}
void fetchInfo();

// Pages without the app navigation: sign-in flows for third-party apps
const isSignInFlow = computed(
  () =>
    routePath.value.startsWith(OAUTH2_PATH) ||
    routePath.value.startsWith(ONBOARDING_PATH) ||
    routePath.value.startsWith(`${LINK_PATH}/`),
);

const showAppNav = computed(
  () =>
    authenticated.value &&
    !routePath.value.startsWith(LOGIN_PATH) &&
    !isSignInFlow.value,
);

const navLinks = [
  { name: "home", label: "Dashboard" },
  { name: "org", label: "Organizations" },
  ...(extensions?.nav ?? []),
  { name: "developers", label: "Developers" },
];
const menuLinks = extensions?.menu ?? [];

function isActive(name: string): boolean {
  const path = routePath.value;
  if (name === "home") return path === "/";
  if (name === "org") return path === "/org";
  if (name === "developers") return path.startsWith(DEVELOPERS_PATH);
  return (
    extensions?.nav.some((l) => l.name === name && l.path === path) ?? false
  );
}

function logout(): void {
  void logOut();
}

function toggleMenuDropdown(): void {
  isMenuDropdownExpanded.value = !isMenuDropdownExpanded.value;
}

function closeMainDropdown(): void {
  isMenuDropdownExpanded.value = false;
  mainDropdownButton.value?.focus();
}

function handleEscKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && isMenuDropdownExpanded.value) {
    closeMainDropdown();
  }
}

function handleClickOutside(event: MouseEvent): void {
  // if button or dropdown are not clicked, close
  if (
    mainDropdown.value !== null &&
    !mainDropdown.value.contains(event.target as Node) &&
    mainDropdownButton.value !== null &&
    !mainDropdownButton.value.contains(event.target as Node) &&
    isMenuDropdownExpanded.value
  ) {
    closeMainDropdown();
  }
}

onMounted(() => {
  document.addEventListener("keydown", handleEscKey);
  document.addEventListener("click", handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener("keydown", handleEscKey);
  document.removeEventListener("click", handleClickOutside);
});
</script>

<template>
  <div
    v-if="
      !routePath.startsWith(`${MODAL_PATH}/`) &&
      !routePath.startsWith(OAUTH2_PATH)
    "
    class="sticky top-0 z-20 border-b border-[var(--color-line)] bg-base-100/90 backdrop-blur"
  >
    <nav class="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4">
      <template v-if="isSignInFlow">
        <LogoIconSVG />
        <span class="pl-2 text-sm font-medium">Sign in with Bazaar</span>
      </template>
      <template v-else>
        <router-link class="flex items-center" :to="{ name: 'home' }"
          ><LogoFullSVG height="21"
        /></router-link>
        <span
          v-if="routePath.startsWith(DEVELOPERS_PATH)"
          class="pt-[5px] font-mono text-sm text-primary"
          >Dev</span
        >
      </template>

      <ul v-if="showAppNav" class="ml-6 flex items-center gap-1 max-md:hidden">
        <li v-for="link in navLinks" :key="link.name">
          <router-link
            :to="{ name: link.name }"
            class="rounded-field px-3 py-1.5 text-sm transition-colors"
            :class="
              isActive(link.name)
                ? 'bg-base-300 font-medium text-strong'
                : 'text-muted hover:text-strong'
            "
            >{{ link.label }}</router-link
          >
        </li>
      </ul>

      <div v-if="showAppNav" class="ml-auto flex items-center gap-3">
        <a
          v-if="routePath.startsWith(DEVELOPERS_PATH)"
          class="text-sm text-muted hover:text-strong"
          href="https://bzr.dev/docs/"
          >Docs</a
        >

        <!-- dropdown -->
        <div class="relative">
          <button
            @click="toggleMenuDropdown"
            :aria-expanded="isMenuDropdownExpanded"
            aria-label="Main dropdown menu"
            ref="main-dropdown-button"
            class="flex items-center gap-2 rounded-field py-1 pl-1 pr-2 hover:bg-base-300"
          >
            <AvatarInitials :name="info.name || info.handle" size="sm" />
            <span class="text-left leading-tight max-md:sr-only">
              <span aria-label="Your name" class="block text-sm">{{
                info.name
              }}</span>
              <span
                aria-label="Your handle"
                class="block font-mono text-xs opacity-60"
                ><HandleText :handle="info.handle"
              /></span>
            </span>
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              class="size-4 opacity-50"
            >
              <path
                fill-rule="evenodd"
                d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
                clip-rule="evenodd"
              />
            </svg>
          </button>
          <div
            :class="
              isMenuDropdownExpanded
                ? 'absolute top-[calc(100%+0.5rem)] right-0 z-30'
                : 'sr-only'
            "
            :aria-hidden="!isMenuDropdownExpanded"
            ref="main-dropdown"
          >
            <ul
              class="menu w-60 rounded-box border border-[var(--color-line)] bg-base-300 p-2 shadow-xl"
              @click="closeMainDropdown"
            >
              <li class="menu-title md:hidden">
                <span class="normal-case"
                  >{{ info.name }}
                  <span class="font-mono text-xs font-normal opacity-60"
                    ><HandleText :handle="info.handle" /></span
                ></span>
              </li>
              <li v-for="link in navLinks" :key="link.name" class="md:hidden">
                <router-link
                  :to="{ name: link.name }"
                  :class="{ 'menu-active': isActive(link.name) }"
                  >{{ link.label }}</router-link
                >
              </li>
              <li class="md:hidden">
                <hr class="my-1 border-[var(--color-line)] p-0" />
              </li>
              <li>
                <ProfileLink :handle="info.handle">Public profile</ProfileLink>
              </li>
              <li>
                <router-link :to="{ name: 'account' }">Account</router-link>
              </li>
              <li v-for="link in menuLinks" :key="link.name">
                <router-link :to="{ name: link.name }">{{
                  link.label
                }}</router-link>
              </li>
              <li><button @click="logout">Log out</button></li>
            </ul>
          </div>
        </div>
        <!-- dropdown end -->
      </div>

      <ul
        v-if="
          !authenticated &&
          !routePath.startsWith(LOGIN_PATH) &&
          !routePath.startsWith(OAUTH2_PATH) &&
          !routePath.startsWith(LINK_PATH)
        "
        class="ml-auto flex gap-2"
      >
        <li>
          <router-link
            :to="{ name: 'login', query: { redirectedFrom: routePath } }"
            class="btn btn-ghost btn-sm"
            >Log In</router-link
          >
        </li>
        <li>
          <router-link
            :to="{ name: 'login', query: { redirectedFrom: routePath } }"
            class="btn btn-primary btn-sm"
            >Sign Up</router-link
          >
        </li>
      </ul>
    </nav>
  </div>
</template>

<style scoped></style>
