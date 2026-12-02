<script setup lang="ts">
import { logoFull } from "@bzr/brand";

export interface Props {
  /** For SVG height attribute. E.g. 23 */
  height?: string;
}

withDefaults(defineProps<Props>(), {
  height: "23",
});
</script>

<template>
  <svg
    role="img"
    aria-labelledby="bazaar-logo"
    :height="height"
    xmlns="http://www.w3.org/2000/svg"
    :viewBox="logoFull.viewBox"
  >
    <title id="bazaar-logo">Bazaar</title>
    <path class="text" :d="logoFull.textPath" />
    <path
      v-for="(p, i) in logoFull.iconPaths"
      :key="i"
      :fill="p.fill"
      :d="p.d"
    />
  </svg>
</template>

<style scoped>
.text {
  fill: var(--color-base-content);
}
</style>
