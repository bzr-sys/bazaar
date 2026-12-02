<script setup lang="ts">
import { ref } from "vue";

const { id, value } = defineProps<{ id: string; value: string }>();

const copied = ref(false);

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1000);
  } catch {
    (document.getElementById(id) as HTMLInputElement | null)?.select();
  }
}
</script>

<template>
  <div class="input flex items-center gap-2">
    <input
      :id="id"
      class="grow font-mono text-sm read-only:opacity-70"
      type="text"
      :value="value"
      readonly
    />
    <button class="btn btn-xs btn-ghost" type="button" @click="copy">
      {{ copied ? "Copied!" : "Copy" }}
    </button>
  </div>
</template>

<style scoped></style>
