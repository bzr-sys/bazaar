<script setup lang="ts">
export interface Props {
  handle: string;
  isModal?: boolean;
}

withDefaults(defineProps<Props>(), {
  isModal: false,
});
</script>

<template>
  <router-link
    v-if="handle"
    :to="{ name: isModal ? 'profileModal' : 'profile', params: { handle } }"
  >
    <slot></slot>
  </router-link>
</template>

<style scoped></style>
