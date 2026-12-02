<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";
import { AlertType, GranteeType } from "@/types";
import TrashIconSVG from "@/components/TrashIconSVG.vue";

/** Grants in a team-owned database: an org's (or team's) DB in one app, or an app's own DB */
const {
  teamId,
  appId,
  autoLoad = false,
} = defineProps<{
  teamId: string;
  appId: string;
  /** Load right away, instead of behind a button */
  autoLoad?: boolean;
}>();

type Grant = {
  id: string;
  collectionName?: string;
  tableName?: string;
  granteeType: GranteeType;
  granteeId?: string;
  types: string[];
  filter?: Record<string, unknown>;
};

const store = useStateStore();

const grants = ref<Grant[] | null>(null);
const exists = ref(true);
const defaults = ref<Omit<Grant, "id">[]>([]);
const loading = ref(false);
const confirmingDelete = ref<string | null>(null);

watch(
  () => [teamId, appId],
  () => {
    grants.value = null;
    confirmingDelete.value = null;
  },
);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [list, defs] = await Promise.all([
      http.get(`/teams/${teamId}/permissions`, { params: { appId } }),
      http.get(`/teams/${teamId}/permissions/defaults`, { params: { appId } }),
    ]);
    exists.value = list.data.exists;
    grants.value = list.data.permissions;
    defaults.value = defs.data.defaults;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  loading.value = false;
}
if (autoLoad) void load();

function sameGrant(a: Omit<Grant, "id">, b: Omit<Grant, "id">): boolean {
  return (
    (a.collectionName ?? a.tableName) === (b.collectionName ?? b.tableName) &&
    a.granteeType === b.granteeType &&
    (a.granteeId ?? "") === (b.granteeId ?? "") &&
    [...a.types].sort().join() === [...b.types].sort().join() &&
    JSON.stringify(a.filter ?? {}) === JSON.stringify(b.filter ?? {})
  );
}

const missingDefaults = computed(() =>
  defaults.value.filter(
    (d) => !(grants.value ?? []).some((g) => sameGrant(g, d)),
  ),
);

async function restoreDefaults(): Promise<void> {
  loading.value = true;
  try {
    for (const permission of missingDefaults.value) {
      await http.post(`/teams/${teamId}/permissions`, { appId, permission });
    }
    store.addAlert("Default permissions restored", AlertType.SUCCESS);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  await load();
}

async function remove(id: string): Promise<void> {
  confirmingDelete.value = null;
  try {
    await http.delete(`/teams/${teamId}/permissions/${id}`, {
      params: { appId },
    });
    grants.value = (grants.value ?? []).filter((g) => g.id !== id);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}

function granteeLabel(g: Grant): string {
  if (g.granteeType === GranteeType.ANY) return "Anyone";
  if (g.granteeType === GranteeType.ADMINS) return "Admins";
  if (g.granteeType === GranteeType.TEAM && g.granteeId === teamId)
    return "This team";
  return `${g.granteeType} ${g.granteeId ?? ""}`.trim();
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div v-if="grants === null">
      <button class="btn btn-sm" :disabled="loading" @click="load">
        {{ loading ? "Loading..." : "Show permissions" }}
      </button>
    </div>
    <p v-else-if="!exists" class="text-sm opacity-60">
      No database yet. It's created the first time the app opens it.
    </p>
    <template v-else>
      <div
        v-if="missingDefaults.length > 0"
        class="flex flex-wrap items-center justify-between gap-2 rounded-field border border-warning/40 px-3 py-2 text-sm"
      >
        <span
          >{{ missingDefaults.length }} default
          {{
            missingDefaults.length === 1 ? "permission is" : "permissions are"
          }}
          missing. Without them, members may be locked out.</span
        >
        <button
          class="btn btn-xs btn-primary"
          :disabled="loading"
          @click="restoreDefaults"
        >
          Restore defaults
        </button>
      </div>
      <p v-if="grants.length === 0" class="text-sm opacity-60">
        No permissions. Nobody can access this database.
      </p>
      <ul v-else class="rows">
        <li
          v-for="g in grants"
          :key="g.id"
          class="flex flex-wrap items-center justify-between gap-2 py-2"
        >
          <div class="min-w-0 text-sm">
            <div>
              <span class="font-mono">{{
                g.collectionName ?? g.tableName
              }}</span>
              <span class="opacity-60"> · {{ granteeLabel(g) }}</span>
            </div>
            <div class="text-xs opacity-60">
              {{ g.types.join(", ") }}
              <template v-if="g.filter && Object.keys(g.filter).length > 0">
                · filter
                <code class="font-mono">{{ JSON.stringify(g.filter) }}</code>
              </template>
            </div>
          </div>
          <div class="ml-auto flex items-center gap-1">
            <template v-if="confirmingDelete === g.id">
              <button
                class="btn btn-ghost btn-xs"
                @click="confirmingDelete = null"
              >
                Keep
              </button>
              <button class="btn btn-xs btn-error" @click="remove(g.id)">
                Delete permission
              </button>
            </template>
            <button
              v-else
              class="btn btn-ghost btn-xs btn-square opacity-60 hover:text-error hover:opacity-100"
              @click="confirmingDelete = g.id"
            >
              <span class="sr-only">Delete permission</span>
              <TrashIconSVG size="14" />
            </button>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped></style>
