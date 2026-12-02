<script setup lang="ts">
import { computed } from "vue";

const { name, size = "md" } = defineProps<{
  name: string;
  size?: "sm" | "md" | "lg";
}>();

const initials = computed(() => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
});
</script>

<template>
  <span
    aria-hidden="true"
    class="inline-flex shrink-0 select-none items-center justify-center rounded-box bg-primary/25 font-semibold text-secondary"
    :class="{
      'size-7 text-[0.65rem]': size === 'sm',
      'size-9 text-xs': size === 'md',
      'size-12 text-base': size === 'lg',
    }"
    >{{ initials }}</span
  >
</template>

<style scoped></style>
