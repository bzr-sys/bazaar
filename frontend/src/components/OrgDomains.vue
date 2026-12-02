<script setup lang="ts">
import { ref } from "vue";
import { getHttpErrorMessage, http } from "@/http";
import { useStateStore } from "@/stores/state";

/** Email sending domains: verified ones let members' app emails come from their own address */
const { orgId } = defineProps<{ orgId: string }>();

type DnsRecord = { type: string; name: string; value: string; status: boolean };
type Domain = {
  id: string;
  domain: string;
  verified: boolean;
  dnsRecords: DnsRecord[];
};

const store = useStateStore();
const domains = ref<Domain[]>([]);
const newDomain = ref("");
const busy = ref<string | null>(null);
const confirmingRemove = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    const response = await http.get(`/organizations/${orgId}/domains`);
    domains.value = response.data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
}
void load();

async function add(): Promise<void> {
  busy.value = "add";
  try {
    const response = await http.post(`/organizations/${orgId}/domains`, {
      domain: newDomain.value.trim(),
    });
    domains.value.push(response.data);
    newDomain.value = "";
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  busy.value = null;
}

async function check(domain: Domain): Promise<void> {
  busy.value = domain.id;
  try {
    const response = await http.get(
      `/organizations/${orgId}/domains/${domain.id}`,
    );
    const i = domains.value.findIndex((d) => d.id === domain.id);
    domains.value[i] = response.data;
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  busy.value = null;
}

async function remove(domain: Domain): Promise<void> {
  confirmingRemove.value = null;
  busy.value = domain.id;
  try {
    await http.delete(`/organizations/${orgId}/domains/${domain.id}`);
    domains.value = domains.value.filter((d) => d.id !== domain.id);
  } catch (e) {
    store.addAlert(getHttpErrorMessage(e));
  }
  busy.value = null;
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The value stays selectable
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <ul v-if="domains.length > 0" class="flex flex-col gap-3">
      <li
        v-for="domain in domains"
        :key="domain.id"
        class="flex flex-col gap-2 rounded-field border border-[var(--color-line)] p-3"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-mono text-sm">{{ domain.domain }}</span>
          <span
            class="badge badge-sm"
            :class="domain.verified ? 'badge-success' : 'badge-warning'"
            >{{ domain.verified ? "Verified" : "Pending DNS" }}</span
          >
          <div class="ml-auto flex gap-1">
            <button
              v-if="!domain.verified"
              class="btn btn-xs"
              :disabled="busy === domain.id"
              @click="check(domain)"
            >
              {{ busy === domain.id ? "Checking..." : "Check again" }}
            </button>
            <template v-if="confirmingRemove === domain.id">
              <button
                class="btn btn-ghost btn-xs"
                @click="confirmingRemove = null"
              >
                Keep
              </button>
              <button class="btn btn-xs btn-error" @click="remove(domain)">
                Remove domain
              </button>
            </template>
            <button
              v-else
              class="btn btn-ghost btn-xs text-error"
              @click="confirmingRemove = domain.id"
            >
              Remove
            </button>
          </div>
        </div>
        <template v-if="!domain.verified && domain.dnsRecords.length > 0">
          <p class="text-xs opacity-60">
            Add these records at your DNS provider, then check again. DNS
            changes can take a while to show up.
          </p>
          <div class="overflow-x-auto">
            <table class="table table-xs">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Name</th>
                  <th>Value</th>
                  <th><span class="sr-only">Status</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in domain.dnsRecords" :key="i">
                  <td class="font-mono">{{ r.type }}</td>
                  <td class="font-mono">
                    <button
                      class="text-left hover:underline"
                      title="Copy"
                      @click="copy(r.name)"
                    >
                      {{ r.name }}
                    </button>
                  </td>
                  <td class="max-w-64 font-mono">
                    <button
                      class="block truncate text-left hover:underline"
                      title="Copy"
                      @click="copy(r.value)"
                    >
                      {{ r.value }}
                    </button>
                  </td>
                  <td>
                    <span
                      class="badge badge-xs"
                      :class="r.status ? 'badge-success' : 'badge-ghost'"
                      >{{ r.status ? "found" : "missing" }}</span
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </li>
    </ul>
    <p v-else class="text-sm opacity-60">No domains yet.</p>

    <form class="flex flex-col gap-2 sm:flex-row" @submit.prevent="add">
      <label class="input input-sm flex grow items-center gap-2">
        <span class="sr-only">Domain</span>
        <input
          id="org-domain"
          v-model="newDomain"
          type="text"
          class="grow"
          placeholder="e.g. example.com"
          required
        />
      </label>
      <button class="btn btn-sm" :disabled="busy === 'add'">Add domain</button>
    </form>
  </div>
</template>

<style scoped></style>
