<script setup lang="ts">
defineProps<{
  title?: string;
  headingLevel?: "h1" | "h2";
}>();
</script>

<template>
  <div class="card bg-base-300">
    <div class="card-body p-5 sm:p-6 gap-3">
      <div
        v-if="title || $slots.actions"
        class="flex flex-wrap items-center justify-between gap-2"
      >
        <template v-if="title">
          <h2 v-if="headingLevel === 'h2'" class="card-title">
            {{ title }}
          </h2>
          <h1 v-else class="card-title">{{ title }}</h1>
        </template>
        <div v-if="$slots.actions" class="flex flex-wrap gap-2">
          <slot name="actions"></slot>
        </div>
      </div>
      <slot></slot>
    </div>
  </div>
</template>

<style scoped></style>
