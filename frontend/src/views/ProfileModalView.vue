<script setup lang="ts">
import ModalWrapper from "@/components/ModalWrapper.vue";
import ProfileCard from "@/components/ProfileCard.vue";
</script>

<template>
  <ModalWrapper>
    <ProfileCard :isModal="true" />
  </ModalWrapper>
</template>

<style scoped></style>
