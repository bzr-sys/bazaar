<script setup lang="ts">
import { ref } from "vue";
import RootNav from "@/components/RootNav.vue";
import RootAlerts from "@/components/RootAlerts.vue";
import ModalFooter from "@/components/ModalFooter.vue";
import LoadingIndicator from "@/components/LoadingIndicator.vue";
import { useStateStore } from "./stores/state";
import { clearToken, getToken } from "@/utils/token";

const store = useStateStore();

const loaded = ref(false);

// Auto login
void (async () => {
  const token = getToken();
  if (token !== null) {
    const error = store.login(token);
    if (error != null) {
      clearToken();
    }
  }
  loaded.value = true;
})();
</script>

<template>
  <RootNav />
  <RootAlerts />
  <main class="mx-auto max-w-6xl px-4 pb-16">
    <router-view v-if="loaded" />
    <LoadingIndicator v-else />
  </main>
  <ModalFooter />
</template>

<style scoped></style>
