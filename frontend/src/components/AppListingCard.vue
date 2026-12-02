<script setup lang="ts">
import { computed } from "vue";
import AvatarInitials from "@/components/AvatarInitials.vue";
import { externalAppUrl } from "@/utils";

const { name, url, tagline, iconUrl } = defineProps<{
  name: string;
  url: string;
  tagline?: string;
  iconUrl?: string;
}>();

const href = computed(() => externalAppUrl(url));

// The full address, so a look-alike name can't hide where the link goes
const address = computed(() => {
  if (href.value == null) return "";
  const u = new URL(href.value);
  return (u.host + u.pathname).replace(/\/+$/, "");
});
</script>

<template>
  <a
    :href="href ?? undefined"
    target="_blank"
    rel="nofollow ugc noopener noreferrer"
    class="flex items-center gap-3 rounded-field bg-base-200 px-3 py-2 hover:bg-base-100"
  >
    <img
      v-if="iconUrl"
      :src="iconUrl"
      alt=""
      class="size-12 shrink-0 rounded-box object-cover"
    />
    <AvatarInitials v-else :name="name" size="lg" />
    <div class="min-w-0 grow">
      <div class="truncate font-medium">{{ name }}</div>
      <div v-if="tagline" class="line-clamp-2 text-sm opacity-80">
        {{ tagline }}
      </div>
      <div class="truncate text-xs opacity-60">{{ address }}</div>
    </div>
    <!-- U+FE0E: the arrow as text, not an emoji -->
    <span aria-hidden="true" class="opacity-60">&#x2197;&#xFE0E;</span>
  </a>
</template>

<style scoped></style>
