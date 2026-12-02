<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ handle: string }>();

/** Letters, digits and underscores each get their own class, so `o`/`0` and `l`/`1` look different */
const chars = computed(() =>
  [...props.handle].map((c) => ({
    c,
    kind:
      c === "_"
        ? "handle-underscore font-bold"
        : /\d/.test(c)
          ? "text-primary font-bold"
          : "",
  })),
);
</script>

<template>
  <span class="handle-text"
    >@<span v-for="(p, i) in chars" :key="i" :class="p.kind">{{
      p.c
    }}</span></span
  >
</template>

<style scoped>
.handle-text {
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-feature-settings: "zero" 1;
}
.handle-underscore {
  color: #8fb8d6;
}
.handle-text > span:not(.font-bold) {
  opacity: 0.75;
}
</style>
