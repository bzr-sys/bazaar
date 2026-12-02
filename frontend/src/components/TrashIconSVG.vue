<script setup lang="ts">
export interface Props {
  /** For SVG height and width attributes. E.g. 40 */
  size?: string;
  fill?: string;
}

withDefaults(defineProps<Props>(), {
  size: "16",
  fill: "currentColor",
});
</script>

<template>
  <svg
    role="img"
    aria-labelledby="trash-icon"
    fill="none"
    :stroke="fill"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    :height="size"
    :width="size"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
  >
    <title id="trash-icon">Delete</title>
    <path d="M3 6h18" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
</template>

<style scoped></style>
