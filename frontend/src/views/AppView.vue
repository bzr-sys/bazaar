<script setup lang="ts">
import HandleText from "../components/HandleText.vue";
import type { ComputedRef } from "vue";
import {
  AlertType,
  type App,
  type AppTransferTarget,
  type SiteDeploy,
} from "@/types";
import { bytesToString, formatDate } from "@/utils";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import BaseCard from "@/components/BaseCard.vue";
import PageHeader from "@/components/PageHeader.vue";
import TeamPermissions from "@/components/TeamPermissions.vue";
import TrashIconSVG from "@/components/TrashIconSVG.vue";
import AppListingCard from "@/components/AppListingCard.vue";
import { extensions } from "@/extensions";

const store = useStateStore();
const route = useRoute();
const router = useRouter();

const copyButtonTextInitial = "Copy";
const copyButtonText = ref(copyButtonTextInitial);

const updateButtonTextInitial = "Update";
const updateButtonText = ref(updateButtonTextInitial);

const appId = Array.isArray(route.params.appId)
  ? route.params.appId[0]
  : route.params.appId;
const app: ComputedRef<App | undefined> = computed(() => store.app(appId));

const ownerOrg = computed(() =>
  app.value?.ownerType === "org"
    ? store.orgs.find((o) => o.id === app.value!.ownerId)
    : undefined,
);

// Listing on the owner's public profile, which the deployment may limit
const ownerMayList = computed(() => {
  if (extensions == null) return true;
  return app.value?.ownerType === "org"
    ? ownerOrg.value != null && extensions.mayList(ownerOrg.value)
    : extensions.mayList(store.info);
});
const ownerHandle = computed(() =>
  app.value?.ownerType === "org" ? ownerOrg.value?.handle : store.info.handle,
);
const listed = ref(false);
const tagline = ref("");
watch(
  () => app.value?.id,
  () => {
    listed.value = app.value?.listing?.listed ?? false;
    tagline.value = app.value?.listing?.tagline ?? "";
  },
  { immediate: true },
);
const savingListing = ref(false);

async function saveListing() {
  if (!app.value) return;
  savingListing.value = true;
  try {
    const response = await http.put(`/apps/${app.value.id}/listing`, {
      listed: listed.value,
      tagline: tagline.value,
    });
    app.value.listing = response.data.listing;
    store.addAlert("Listing saved", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  savingListing.value = false;
}

async function uploadIcon(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!app.value || !file) return;
  const form = new FormData();
  form.append("icon", file);
  try {
    const response = await http.put(`/apps/${app.value.id}/listing/icon`, form);
    app.value.listing = response.data.listing;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  input.value = "";
}

async function removeIcon() {
  if (!app.value) return;
  try {
    const response = await http.delete(`/apps/${app.value.id}/listing/icon`);
    app.value.listing = response.data.listing;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

// Its site address: the slug, then the sites domain
const siteDomain = computed(() => {
  const slug = app.value?.site?.slug;
  const host = app.value?.siteUrl?.replace(/^[a-z]+:\/\//, "");
  return slug != null && host?.startsWith(`${slug}.`) === true
    ? host.slice(slug.length + 1)
    : undefined;
});
// Why its owner may not choose its slug (`Limits.refusals.slug`); undefined: it may
const slugRefusal = ref<string | undefined>(undefined);
// Its own DB, measured on load: bytes (null: the server can't tell) and its files'; null: none yet
type AppDbSize = { dbBytes: number | null; fileBytes: number } | null;
const appDb = ref<AppDbSize | undefined>(undefined);
void (async () => {
  try {
    const fresh = (await http.get(`/apps/${appId}`)).data as App & {
      slugRefusal?: string;
      appDb?: AppDbSize;
    };
    slugRefusal.value = fresh.slugRefusal;
    appDb.value = fresh.appDb;
    // Deploys made since the app list loaded (bzr apps deploy)
    if (app.value != null) app.value.site = fresh.site;
  } catch {
    // The app's own load says what went wrong
  }
})();
const editingSlug = ref(false);
const newSlug = ref("");
const savingSlug = ref(false);

function editSlug(): void {
  newSlug.value = app.value?.site?.slug ?? "";
  editingSlug.value = true;
}

async function saveSlug(): Promise<void> {
  if (!app.value) return;
  if (newSlug.value === app.value.site?.slug) {
    editingSlug.value = false;
    return;
  }
  savingSlug.value = true;
  try {
    const saved = (
      await http.put(`/apps/${app.value.id}`, { slug: newSlug.value.trim() })
    ).data as App;
    // A URL and redirect URIs on the old address moved along
    app.value.site = saved.site;
    app.value.siteUrl = saved.siteUrl;
    app.value.url = saved.url;
    app.value.redirectUris = saved.redirectUris;
    editingSlug.value = false;
    store.addAlert("Site address changed", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  savingSlug.value = false;
}

// Deploys that were served, newest first: each can be served again
const deploys = computed(() =>
  (app.value?.site?.deploys ?? [])
    .filter((d) => d.activatedAt != null)
    .reverse(),
);
const rollingBack = ref<string | undefined>(undefined);

async function rollBack(deploy: SiteDeploy): Promise<void> {
  const site = app.value?.site;
  if (!app.value || !site) return;
  rollingBack.value = deploy.id;
  try {
    const served = (
      await http.post(`/apps/${app.value.id}/deploys/${deploy.id}/activate`)
    ).data as SiteDeploy;
    site.deployId = served.id;
    site.deploys = site.deploys?.map((d) => (d.id === served.id ? served : d));
    store.addAlert(
      `Serving the deploy from ${formatDate(deploy.createdAt, true)}`,
      AlertType.SUCCESS,
    );
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  rollingBack.value = undefined;
}

// Where the app can move, and why not where it can't
const transferTargets = ref<AppTransferTarget[]>([]);
async function fetchTransferTargets() {
  try {
    transferTargets.value = (await http.get(`/apps/${appId}/transfer`)).data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}
void fetchTransferTargets();
const refusedTargets = computed(() =>
  transferTargets.value.filter((t) => t.refusal != null),
);
const transferTo = ref<string | null>(null);
const transferring = ref(false);

async function transferApp() {
  if (!app.value || transferTo.value === null) return;
  transferring.value = true;
  const target = transferTargets.value.find(
    (t) => t.ownerId === transferTo.value,
  );
  const error = await store.transferApp(
    app.value.id,
    target?.ownerType === "org" ? target.ownerId : undefined,
  );
  transferring.value = false;
  if (error != null) {
    store.addAlert(error);
    return;
  }
  transferTo.value = null;
  store.addAlert("App transferred", AlertType.SUCCESS);
  await fetchTransferTargets();
}

void (async () => {
  if (app.value) return;

  const error = await store.fetchApp(appId);
  if (error != null) {
    store.addAlert(error);
  }
})();

async function submitUpdateApp(): Promise<void> {
  if (!app.value) {
    store.addAlert("Update failed. No app with this ID found");
    return;
  }

  const payload = {
    appId: app.value.id,
    name: app.value.name,
    url: app.value.url,
    redirectUris: app.value.redirectUris,
    feePercent: app.value.feePercent ?? 0,
  };

  updateButtonText.value = "Updating...";

  const error = await store.updateApp(payload);
  if (error != null) {
    store.addAlert(error);
    updateButtonText.value = updateButtonTextInitial;
    return;
  }

  updateButtonText.value = "Updated!";

  setTimeout(() => {
    updateButtonText.value = updateButtonTextInitial;
  }, 1000);

  store.addAlert("App updated!", AlertType.SUCCESS);
}

function removeRedirectUriInput(index: number): void {
  if (!app.value) {
    return;
  }
  if (app.value.redirectUris.length > 1) {
    app.value.redirectUris.splice(index, 1);
  }
}

async function deleteApp() {
  if (!app.value) {
    store.addAlert("Delete failed. No app with this ID found");
    return;
  }
  if (window.confirm("You sure you want to delete this app?")) {
    const error = await store.deleteApp(app.value.id);
    if (error != null) {
      store.addAlert(error);
    } else {
      void router.push({ name: "developers" });
    }
  }
}

function copyAppIDToClipboard(): void {
  if (!app.value) {
    return;
  }
  navigator.clipboard.writeText(app.value.id).then(
    () => {
      copyButtonText.value = "Copied!";
      setTimeout(() => {
        copyButtonText.value = copyButtonTextInitial;
      }, 1000);
    },
    () => store.addAlert("Could not copy the app ID"),
  );
}
</script>

<template>
  <div class="mx-auto max-w-2xl pt-8 sm:pt-10">
    <LoadingIndicator v-if="!app" />
    <template v-else>
      <PageHeader
        :title="app.name"
        :back="{ to: { name: 'developers' }, label: 'Apps' }"
      >
        <template #meta>
          <p class="pt-1 text-sm opacity-60">
            <template v-if="app.ownerType === 'org'">
              Owned by
              <router-link
                class="link"
                :to="{ name: 'org', query: { orgId: app.ownerId } }"
                >{{ ownerOrg?.name ?? "an organization" }}</router-link
              >
            </template>
            <template v-else>Owned by you</template>
          </p>
        </template>
      </PageHeader>

      <div class="flex flex-col gap-4">
        <BaseCard title="Credentials" heading-level="h2">
          <div>
            <label for="app-id" class="label">App ID</label>
            <div class="input flex items-center gap-2">
              <input
                id="app-id"
                class="grow font-mono text-sm read-only:opacity-70"
                type="text"
                :value="app.id"
                readonly
              />
              <button
                class="btn btn-xs btn-ghost"
                @click="copyAppIDToClipboard"
                type="button"
              >
                {{ copyButtonText }}
              </button>
            </div>
            <p class="pt-1 text-xs opacity-60">
              Pass as <code class="font-mono">appId</code> to the Bazaar SDK.
            </p>
          </div>
        </BaseCard>

        <BaseCard title="Settings" heading-level="h2">
          <form @submit.prevent="submitUpdateApp" class="flex flex-col gap-4">
            <div>
              <label class="label" for="app-name">App Name</label>
              <input
                id="app-name"
                class="input"
                type="text"
                v-model="app.name"
                required
              />
              <p class="pt-1 text-xs opacity-60">
                Shown to users when they sign in.
              </p>
            </div>

            <div v-if="app.site && siteDomain">
              <div class="label flex w-full items-center justify-between gap-4">
                <label :for="editingSlug ? 'site-slug' : undefined"
                  >Site Address</label
                >
                <template v-if="editingSlug">
                  <div class="flex gap-1">
                    <button
                      class="btn btn-ghost btn-xs"
                      type="button"
                      @click="editingSlug = false"
                    >
                      Cancel
                    </button>
                    <button
                      class="btn btn-primary btn-xs"
                      type="button"
                      :disabled="savingSlug"
                      @click="saveSlug"
                    >
                      Save
                    </button>
                  </div>
                </template>
                <button
                  v-else
                  class="btn btn-ghost btn-xs"
                  type="button"
                  :disabled="slugRefusal != null"
                  :title="slugRefusal"
                  @click="editSlug"
                >
                  Change
                </button>
              </div>
              <template v-if="editingSlug">
                <input
                  id="site-slug"
                  class="input font-mono text-sm"
                  type="text"
                  v-model="newSlug"
                  maxlength="30"
                  autocapitalize="off"
                  spellcheck="false"
                  @keydown.enter.prevent="saveSlug"
                  @keydown.esc="editingSlug = false"
                />
                <p class="pt-1 font-mono text-xs break-all opacity-60">
                  {{ newSlug.trim() || "…" }}.{{ siteDomain }}
                </p>
              </template>
              <div
                v-else
                data-testid="site-address"
                class="rounded-field border border-dashed border-[var(--color-line)] px-3 py-2 font-mono text-sm break-all"
              >
                <span>{{ app.site.slug }}</span><span class="opacity-60"
                  >.{{ siteDomain }}</span
                >
              </div>
              <p
                v-if="slugRefusal && !editingSlug"
                class="pt-1 text-xs opacity-60"
              >
                {{ slugRefusal }}
              </p>
            </div>

            <div v-if="app.site">
              <h3 class="label">Deploys</h3>
              <p v-if="deploys.length === 0" class="text-xs opacity-60">
                Nothing deployed yet. Publish a folder with
                <code class="font-mono break-all"
                  >bzr apps deploy {{ app.id }} &lt;dir&gt;</code
                >.
              </p>
              <ul
                v-else
                data-testid="deploys"
                class="rounded-field divide-y divide-[var(--color-line)] border border-[var(--color-line)]"
              >
                <li
                  v-for="d in deploys"
                  :key="d.id"
                  class="flex items-center justify-between gap-3 px-3 py-2"
                >
                  <div class="min-w-0">
                    <div class="text-sm">
                      {{ formatDate(d.createdAt, true) }}
                    </div>
                    <div class="text-xs opacity-60">
                      {{ d.files }} {{ d.files === 1 ? "file" : "files" }} ·
                      {{ bytesToString(d.bytes) }}
                    </div>
                  </div>
                  <span
                    v-if="d.id === app.site.deployId"
                    class="badge badge-sm badge-success shrink-0"
                    >Serving</span
                  >
                  <button
                    v-else
                    class="btn btn-ghost btn-xs shrink-0"
                    type="button"
                    :disabled="rollingBack != null"
                    @click="rollBack(d)"
                  >
                    Roll back
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <label class="label" for="app-url">App URL</label>
              <input
                id="app-url"
                class="input"
                type="text"
                v-model="app.url"
                placeholder="e.g. https://example.com/"
                required
              />
            </div>

            <fieldset>
              <legend
                class="label flex w-full items-center justify-between gap-4"
              >
                <div>Redirect URIs</div>
                <button
                  class="btn btn-ghost btn-xs"
                  type="button"
                  @click="app.redirectUris.push('')"
                >
                  Add URI
                </button>
              </legend>
              <div class="flex flex-col gap-2">
                <div
                  v-for="(redirectUri, index) of app.redirectUris"
                  :key="index"
                >
                  <label class="input flex items-center gap-2">
                    <span :for="'redirect-uri-' + index" class="sr-only"
                      >Redirect URI {{ index + 1 }}</span
                    >
                    <input
                      :id="'redirect-uri-' + index"
                      class="grow"
                      type="text"
                      v-model="app.redirectUris[index]"
                      placeholder="e.g. https://example.com/complete-login"
                      required
                    />
                    <button
                      v-if="app.redirectUris.length > 1"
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

            <!-- Fees on sales need payments: the deployment's -->
            <component
              :is="extensions.appFeeField"
              v-if="extensions != null"
              v-model="app.feePercent"
              :app="app"
            />

            <button class="btn btn-primary mt-2 w-full" type="submit">
              {{ updateButtonText }}
            </button>
          </form>
        </BaseCard>

        <BaseCard title="Public listing" heading-level="h2">
          <p class="-mt-2 text-sm opacity-60">
            Show this app on
            <router-link
              v-if="ownerHandle"
              class="link"
              :to="{ name: 'profile', params: { handle: ownerHandle } }"
              ><HandleText :handle="ownerHandle" /></router-link
            ><template v-else>the owner's profile</template>.
            <component
              :is="extensions.appListingNote"
              v-if="extensions != null"
              :app="app"
            />
          </p>
          <form @submit.prevent="saveListing" class="flex flex-col gap-4">
            <label class="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                class="toggle toggle-primary"
                v-model="listed"
                :disabled="!ownerMayList && !listed"
              />
              <span>Show on profile</span>
            </label>

            <div>
              <label class="label" for="app-tagline">Tagline</label>
              <input
                id="app-tagline"
                class="input"
                type="text"
                maxlength="80"
                v-model="tagline"
                placeholder="What it does, in a line"
              />
              <p class="pt-1 text-xs opacity-60">{{ tagline.length }}/80</p>
            </div>

            <div>
              <label class="label" for="app-icon">Icon</label>
              <div class="flex flex-wrap items-center gap-2">
                <input
                  id="app-icon"
                  class="file-input file-input-sm"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  :disabled="!ownerMayList"
                  @change="uploadIcon"
                />
                <button
                  v-if="app.listing?.iconUrl"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="removeIcon"
                >
                  Remove
                </button>
              </div>
              <p class="pt-1 text-xs opacity-60">
                Square PNG, JPEG or WebP, at most 256 KB.
              </p>
            </div>

            <div>
              <div class="label">Preview</div>
              <AppListingCard
                :name="app.name"
                :url="app.url"
                :tagline="tagline || undefined"
                :icon-url="app.listing?.iconUrl"
              />
            </div>

            <button
              class="btn btn-primary w-full"
              type="submit"
              :disabled="savingListing"
            >
              {{ savingListing ? "Saving..." : "Save listing" }}
            </button>
          </form>
        </BaseCard>

        <BaseCard title="App DB" heading-level="h2">
          <p
            v-if="appDb !== undefined"
            class="-mt-2 text-sm"
            data-testid="app-db-size"
          >
            <template v-if="appDb === null">No app DB yet.</template>
            <template v-else>
              <span class="font-semibold tabular-nums">{{
                appDb.dbBytes == null
                  ? "Size unknown"
                  : bytesToString(appDb.dbBytes)
              }}</span>
              <span class="opacity-60">
                · files {{ bytesToString(appDb.fileBytes) }}</span
              >
            </template>
          </p>
          <h3 class="eyebrow pt-2">Permissions</h3>
          <p class="text-sm opacity-60">
            Who can access this app's own database, where it keeps content it
            publishes. Your app sets these up through the SDK. Restore the
            defaults here if they were deleted and nobody can get in.
          </p>
          <TeamPermissions :team-id="app.id" :app-id="app.id" />
        </BaseCard>

        <BaseCard
          v-if="transferTargets.length > 0"
          title="Transfer ownership"
          heading-level="h2"
        >
          <div>
            <div class="label">Current owner</div>
            <div
              data-testid="app-owner"
              class="rounded-field border border-dashed border-[var(--color-line)] px-3 py-2 text-sm"
            >
              <template v-if="app.ownerType === 'org'">{{
                ownerOrg?.name ?? "An organization"
              }}</template>
              <template v-else>You</template>
            </div>
          </div>
          <form
            class="flex flex-col gap-3 sm:flex-row sm:items-end"
            @submit.prevent="transferApp"
          >
            <div class="grow">
              <label class="label" for="app-transfer">New owner</label>
              <select
                id="app-transfer"
                class="select w-full"
                v-model="transferTo"
                required
                aria-describedby="app-transfer-note"
              >
                <option :value="null" disabled>Choose…</option>
                <option
                  v-for="t in transferTargets"
                  :key="t.ownerId"
                  :value="t.ownerId"
                  :disabled="t.refusal != null"
                >
                  {{ t.name }}{{ t.refusal != null ? " (not possible)" : "" }}
                </option>
              </select>
            </div>
            <button
              class="btn btn-outline"
              type="submit"
              :disabled="transferTo === null || transferring"
            >
              {{ transferring ? "Transferring..." : "Transfer" }}
            </button>
          </form>
          <ul v-if="refusedTargets.length > 0" class="text-xs">
            <li v-for="t in refusedTargets" :key="t.ownerId">
              <span class="font-medium">{{ t.name }}:</span> {{ t.refusal }}
            </li>
          </ul>
          <p id="app-transfer-note" class="text-xs opacity-60">
            To you or an org you administer. Its users, data and settings stay.
            The new owner manages it, its database counts against their app
            storage, and fees on future sales go to them.
          </p>
        </BaseCard>

        <div class="card border-error/30 bg-base-300">
          <div
            class="card-body flex-row flex-wrap items-center justify-between gap-3 p-5 sm:p-6"
          >
            <div>
              <h2 class="font-semibold">Delete this app</h2>
              <p class="text-sm opacity-60">
                The app is removed for all its users. This can't be undone.
              </p>
            </div>
            <button class="btn btn-outline btn-error btn-sm" @click="deleteApp">
              Delete App
            </button>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped></style>
