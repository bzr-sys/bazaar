<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";

defineProps<{
  title: string;
  description?: string;
  back?: { to: RouteLocationRaw; label: string };
}>();
</script>

<template>
  <header class="pb-6">
    <router-link
      v-if="back"
      :to="back.to"
      class="inline-block pb-2 text-sm opacity-60 hover:opacity-100"
      >&larr; {{ back.label }}</router-link
    >
    <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold tracking-tight break-words">
          {{ title }}
        </h1>
        <p v-if="description" class="pt-1 text-sm opacity-60">
          {{ description }}
        </p>
        <slot name="meta"></slot>
      </div>
      <div v-if="$slots.default" class="flex flex-wrap gap-2">
        <slot></slot>
      </div>
    </div>
  </header>
</template>

<style scoped></style>
