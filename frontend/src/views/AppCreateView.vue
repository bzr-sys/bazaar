<script setup lang="ts">
import type { Ref } from "vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import BaseCard from "@/components/BaseCard.vue";
import PageHeader from "@/components/PageHeader.vue";
import TrashIconSVG from "@/components/TrashIconSVG.vue";
import {
  SLUG_SUFFIX_LENGTH,
  slugBase,
} from "@bzr/bazaar-server/utils/slug-base.js";

const store = useStateStore();
const router = useRouter();
const route = useRoute();

const appName = ref("");
// Empty: the app is yours. Else the org that owns it (org admins only)
const orgId = ref(
  typeof route.query.orgId === "string" ? route.query.orgId : "",
);
const adminOrgs = computed(() =>
  store.orgs.filter((o) => (o.admins ?? []).includes(store.info.id)),
);
// Where new apps' sites go; null: this server has none, so a URL is needed
const sitesDomain = ref<string | null | undefined>(undefined);
onMounted(async () => {
  try {
    sitesDomain.value = (await http.get("/apps/sites-domain")).data.domain;
  } catch {
    sitesDomain.value = null;
  }
});
// The server adds random characters; shown as x
const slugPreview = computed(() => slugBase(appName.value));
const suffixPreview = "x".repeat(SLUG_SUFFIX_LENGTH);

const appUrl = ref("");
const customUrl = ref(false);
const usesSite = computed(() => sitesDomain.value != null && !customUrl.value);
const redirectUrisAreVisible = ref(false);
const redirectUris: Ref<string[]> = ref([""]);

function useSiteAddress(): void {
  customUrl.value = false;
  appUrl.value = "";
  redirectUrisAreVisible.value = false;
  redirectUris.value = [""];
}

function showRedirectUris(): void {
  redirectUris.value[0] = appUrl.value;
  redirectUrisAreVisible.value = true;
}

function removeRedirectUriInput(index: number): void {
  if (redirectUris.value.length > 1) {
    redirectUris.value.splice(index, 1);
  }
}

async function submitCreateApp(): Promise<void> {
  try {
    // Unset url and redirect URIs: the server defaults them to the app's site
    const url = usesSite.value ? "" : appUrl.value.trim();
    const uris = redirectUrisAreVisible.value
      ? redirectUris.value.map((u) => u.trim()).filter((u) => u)
      : [];
    const payload = {
      name: appName.value,
      ...(url !== "" ? { url } : {}),
      ...(uris.length > 0 ? { redirectUris: uris } : {}),
      ...(orgId.value !== "" ? { orgId: orgId.value } : {}),
    };
    const response = await http.post("/apps", payload);

    await store.addApp(response.data);

    void router.push({ name: "app", params: { appId: response.data.id } });
  } catch (e) {
    console.log("e.response", e);
    store.addAlert(getHttpErrorMessage(e));
  }
}
</script>

<template>
  <div class="mx-auto max-w-xl pt-8 sm:pt-10">
    <PageHeader
      title="Create App"
      :back="{ to: { name: 'developers' }, label: 'Apps' }"
    />
    <BaseCard>
      <form @submit.prevent="submitCreateApp" class="flex flex-col gap-4">
        <div>
          <label class="label" for="app-name">App Name</label>
          <input
            id="app-name"
            class="input"
            type="text"
            v-model="appName"
            placeholder="e.g. My First App"
            required
          />
          <p class="pt-1 text-xs opacity-60">
            Shown to users when they sign in.
          </p>
        </div>

        <div v-if="adminOrgs.length > 0">
          <label class="label" for="app-owner">Owner</label>
          <select id="app-owner" class="select" v-model="orgId">
            <option value="">You</option>
            <option v-for="org in adminOrgs" :key="org.id" :value="org.id">
              {{ org.name }}
            </option>
          </select>
          <p class="pt-1 text-xs opacity-60">
            Org apps can be managed by the org's owners.
          </p>
        </div>

        <fieldset v-if="sitesDomain !== undefined">
          <legend class="label flex w-full items-center justify-between gap-4">
            <div>App URL</div>
            <button
              v-if="usesSite"
              class="btn btn-ghost btn-xs"
              type="button"
              @click="customUrl = true"
            >
              Use Your Own URL
            </button>
            <button
              v-else-if="sitesDomain != null"
              class="btn btn-ghost btn-xs"
              type="button"
              @click="useSiteAddress"
            >
              Use Site Address
            </button>
          </legend>
          <div
            v-if="usesSite"
            data-testid="site-address"
            class="rounded-field border border-dashed border-[var(--color-line)] px-3 py-2 font-mono text-sm break-all"
          >
            <span>{{ slugPreview }}</span><span
              class="opacity-50"
              :title="`${SLUG_SUFFIX_LENGTH} random characters, set at create`"
              >-{{ suffixPreview }}</span
            ><span class="opacity-70">.{{ sitesDomain }}</span>
          </div>
          <template v-else>
            <label class="sr-only" for="app-url">App URL</label>
            <input
              id="app-url"
              class="input"
              type="text"
              v-model="appUrl"
              placeholder="e.g. https://example.com/"
              required
            />
          </template>
        </fieldset>

        <fieldset v-if="sitesDomain !== undefined && !usesSite">
          <legend class="label flex w-full items-center justify-between gap-4">
            <div>Redirect URIs</div>
            <button
              v-if="redirectUrisAreVisible"
              class="btn btn-ghost btn-xs"
              type="button"
              @click="redirectUris.push('')"
            >
              Add URI Field
            </button>
            <button
              v-else
              class="btn btn-ghost btn-xs"
              type="button"
              @click="showRedirectUris"
            >
              Add Custom URIs
            </button>
          </legend>
          <template v-if="!redirectUrisAreVisible">
            <div
              class="rounded-field border border-dashed border-[var(--color-line)] px-3 py-2 font-mono text-sm opacity-70"
            >
              {{ appUrl || "The app URL" }}
            </div>
            <p class="pt-1 text-xs opacity-60">
              Users return here after signing in.
            </p>
          </template>
          <div v-if="redirectUrisAreVisible" class="flex flex-col gap-2">
            <div v-for="(redirectUri, index) of redirectUris" :key="index">
              <label class="input flex items-center gap-2">
                <span :for="'redirect-uri-' + index" class="sr-only"
                  >Redirect URI {{ index + 1 }}</span
                >
                <input
                  :id="'redirect-uri-' + index"
                  class="grow"
                  type="text"
                  v-model="redirectUris[index]"
                  placeholder="e.g. https://example.com/complete-login"
                  required
                />
                <button
                  v-if="redirectUris.length > 1"
                  type="button"
                  class="opacity-60 hover:text-error hover:opacity-100"
                  @click="removeRedirectUriInput(index)"
                >
                  <span class="sr-only">Remove URI</span>
                  <TrashIconSVG size="14" />
                </button>
              </label>
            </div>
          </div>
        </fieldset>

        <button class="btn btn-primary mt-2 w-full" type="submit">
          Create
        </button>
      </form>
    </BaseCard>
  </div>
</template>

<style scoped></style>
