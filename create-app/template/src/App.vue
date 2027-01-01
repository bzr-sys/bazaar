<script setup lang="ts">
import { bzr, loggedIn } from "./bazaar";
import { update } from "./update";
import LoginScreen from "./components/LoginScreen.vue";
import NotesList from "./components/NotesList.vue";
import PushToggle from "./components/PushToggle.vue";
</script>

<template>
  <div v-if="update" class="banner" role="status">
    A new version is ready.
    <button @click="update()">Update</button>
  </div>
  <LoginScreen v-if="!loggedIn" />
  <template v-else>
    <header>
      <h1>Notes</h1>
      <PushToggle />
      <button class="quiet" @click="bzr.logOut()">Log out</button>
    </header>
    <main>
      <NotesList />
    </main>
  </template>
</template>
