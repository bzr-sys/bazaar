<script setup lang="ts">
import ModalWrapper from "@/components/ModalWrapper.vue";
import OrgsCard from "@/components/OrgsCard.vue";
</script>

<template>
  <ModalWrapper>
    <OrgsCard :isModal="true" />
  </ModalWrapper>
</template>

<style scoped></style>
