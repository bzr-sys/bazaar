<script setup lang="ts">
import { ref } from "vue";
import { closeModal, hasModalHost } from "@/utils/modal-host";

const popup = hasModalHost();

// Adding these styles in a non-scoped style tag in this template applies styles app-wide
// Instead, add as a style tag within this component
const style = ref(`
<style>
:root {
  background-color: var(--color-base-300) !important;
}
main .card {
  border-left-width: 0;
  border-right-width: 0;
}
main {
  max-width: none !important;
  padding-left: 0 !important;
  padding-right: 0 !important;
}
</style>
`);
</script>

<template>
  <div class="flex justify-end pt-3">
    <button v-if="popup" class="btn btn-sm btn-ghost" @click="closeModal">
      Back to app ✕
    </button>
  </div>
  <slot></slot>
  <div v-html="style"></div>
</template>

<style scoped></style>
