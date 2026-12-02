<script setup lang="ts">
export interface Props {
  /** For SVG height and width attributes. E.g. 40 */
  size?: string;
  fill?: string;
}

withDefaults(defineProps<Props>(), {
  size: "20",
  fill: "var(--color-base-content)",
});
</script>

<template>
  <svg
    role="img"
    aria-labelledby="user-icon"
    :width="size"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 448 512"
  >
    <title id="user-icon">Open user account menu</title>
    <path
      :fill="fill"
      d="M224 256A128 128 0 1 0 224 0a128 128 0 1 0 0 256zm-45.7 48C79.8 304 0 383.8 0 482.3C0 498.7 13.3 512 29.7 512H418.3c16.4 0 29.7-13.3 29.7-29.7C448 383.8 368.2 304 269.7 304H178.3z"
    ></path>
  </svg>
</template>
