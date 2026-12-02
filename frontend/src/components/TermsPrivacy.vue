<script setup lang="ts">
// The instance's own; set at build time. No line without them.
const terms = import.meta.env.VITE_TERMS_URL;
const privacy = import.meta.env.VITE_PRIVACY_URL;
</script>

<template>
  <p v-if="terms && privacy" class="pt-4 text-center text-xs text-muted">
    By continuing, you agree to the
    <a
      class="text-primary underline hover:text-secondary"
      :href="terms"
      target="_blank"
      >Terms</a
    >
    and
    <a
      class="text-primary underline hover:text-secondary"
      :href="privacy"
      target="_blank"
      >Privacy Policy</a
    >.
  </p>
</template>

<style scoped></style>
