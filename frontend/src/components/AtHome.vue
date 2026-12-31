<script setup lang="ts">
import { computed } from "vue";

/** What a peer's user has at their home server, not here */
const props = defineProps<{ home: string; what: string }>();

const host = computed(() =>
  URL.canParse(props.home) ? new URL(props.home).host : props.home,
);
</script>

<template>
  <p class="text-sm text-muted">
    Your {{ what }} are at your home server,
    <a
      :href="home"
      target="_blank"
      rel="noopener"
      class="text-primary no-underline hover:text-secondary"
      >{{ host }}</a>.
  </p>
</template>
