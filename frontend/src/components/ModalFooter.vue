<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import { MODAL_PATH } from "@/router";
import LogoIconSVG from "@/components/LogoIconSVG.vue";

const route = useRoute();

const routePath = ref("");

watch(route, (newRoute) => {
  routePath.value = newRoute.path;
});
</script>

<template>
  <footer
    v-if="routePath.startsWith(`${MODAL_PATH}/`)"
    class="flex p-4 mx-auto justify-center"
  >
    <LogoIconSVG />
    <span class="pl-2">Powered by Bazaar</span>
  </footer>
</template>

<style scoped></style>
