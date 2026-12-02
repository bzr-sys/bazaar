<script setup lang="ts">
export interface Props {
  /** For SVG height and width attributes. E.g. 40 */
  size?: string;
  stroke?: string;
}

withDefaults(defineProps<Props>(), {
  size: "20",
  stroke: "var(--color-base-content)",
});
</script>

<template>
  <svg
    role="img"
    aria-labelledby="close-icon"
    fill="none"
    :stroke="stroke"
    stroke-width="2"
    :width="size"
    :height="size"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
  >
    <title id="close-icon">Close</title>
    <line x1="18" y1="6" x2="6" y2="18"></line>
    <line x1="6" y1="6" x2="18" y2="18"></line>
  </svg>
</template>

<style scoped></style>
