<script setup lang="ts">
import { onMounted, ref } from "vue";
import { bzr } from "../bazaar";

const push = bzr.notifications.push;
const on = ref(true);
onMounted(async () => {
  on.value = !push.supported() || (await push.enabled());
});

async function enable() {
  try {
    await push.enable();
    on.value = true;
  } catch (e) {
    alert(e instanceof Error ? e.message : String(e));
  }
}
</script>

<template>
  <!-- Browsers ask for permission only after a click -->
  <button v-if="!on" class="quiet" @click="enable">Notify me</button>
</template>
