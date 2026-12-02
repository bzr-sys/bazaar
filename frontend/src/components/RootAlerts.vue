<script setup lang="ts">
import { useStateStore } from "@/stores/state";
import { storeToRefs } from "pinia";
import CloseIconSVG from "@/components/CloseIconSVG.vue";
import { AlertType } from "@/types";

const store = useStateStore();

const { alerts } = storeToRefs(store);

function removeAlert(index: number): void {
  store.removeAlert(index);
}
</script>

<template>
  <div
    v-if="alerts && alerts.length > 0"
    class="max-w-md w-full fixed top-0 left-1/2 -translate-x-1/2 opacity-90 pt-2 px-4 z-10"
  >
    <div
      v-for="({ type, message }, index) of alerts"
      :key="index"
      role="alert"
      class="alert mb-2 pr-11 relative text-left"
      :class="{
        'alert-error': type === AlertType.ERROR,
        'alert-success': type === AlertType.SUCCESS,
      }"
    >
      <span>{{ message }}</span>
      <button
        @click="removeAlert(index)"
        class="btn btn-ghost btn-xs absolute right-1 top-[17px]"
      >
        <CloseIconSVG stroke="var(--color-primary-content)" />
      </button>
    </div>
  </div>
</template>

<style scoped></style>
