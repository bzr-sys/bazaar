<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import LoginFlow from "@/components/LoginFlow.vue";
import TermsPrivacy from "@/components/TermsPrivacy.vue";
import { postLoginPath } from "@/utils/auth-return";

const router = useRouter();
const route = useRoute();

async function doLogin(): Promise<void> {
  const fromQuery = route.query.redirectedFrom;
  const queryPath = typeof fromQuery === "string" ? fromQuery : undefined;
  void router.push(postLoginPath(route.redirectedFrom?.fullPath ?? queryPath));
}
</script>

<template>
  <div class="mx-auto max-w-[400px] pt-10 pb-10 sm:pt-20">
    <section
      class="flex flex-col gap-4 rounded-box border border-[var(--color-line)] bg-base-300 p-[22px] sm:p-7"
    >
      <h1 class="text-2xl leading-tight font-bold tracking-tight text-strong">
        Log In or Sign Up
      </h1>
      <p class="-mt-1.5 text-[15px] text-muted">
        One account for every app built on Bazaar.
      </p>
      <LoginFlow :do-login="doLogin" />
    </section>
    <TermsPrivacy />
  </div>
</template>

<style scoped></style>
