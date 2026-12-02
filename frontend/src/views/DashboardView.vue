<script setup lang="ts">
import NotificationsCard from "@/components/NotificationsCard.vue";
import AccountUsage from "@/components/AccountUsage.vue";
import ApiUsageCard from "@/components/ApiUsageCard.vue";
import UserApps from "@/components/UserApps.vue";
import SocialCard from "@/components/SocialCard.vue";
import MyOrgsCard from "@/components/MyOrgsCard.vue";
import PageHeader from "@/components/PageHeader.vue";
import { useStateStore } from "@/stores/state";

const store = useStateStore();
</script>

<template>
  <div class="pt-8 sm:pt-10">
    <PageHeader
      title="Dashboard"
      :description="
        store.info.name
          ? `Welcome back, ${store.info.name.split(' ')[0]}.`
          : undefined
      "
    />
    <div class="flex flex-col gap-4">
      <AccountUsage />
      <ApiUsageCard />
      <div class="grid items-start gap-4 lg:grid-cols-5">
        <div class="flex min-w-0 flex-col gap-4 lg:col-span-3">
          <NotificationsCard />
          <UserApps />
        </div>
        <div class="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <MyOrgsCard />
          <SocialCard />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped></style>
