<script setup lang="ts">
import { logoIcon } from "@bzr/brand";

export interface Props {
  /** For SVG height attribute. E.g. 25 */
  height?: string;
}

withDefaults(defineProps<Props>(), {
  height: "25",
});
</script>

<template>
  <svg
    role="img"
    aria-labelledby="bazaar-logo-icon-only"
    :height="height"
    :viewBox="logoIcon.viewBox"
    xmlns="http://www.w3.org/2000/svg"
  >
    <title id="bazaar-logo-icon-only">Bazaar</title>
    <path v-for="(p, i) in logoIcon.paths" :key="i" :fill="p.fill" :d="p.d" />
  </svg>
</template>

<style scoped></style>
