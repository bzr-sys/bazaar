<script setup lang="ts">
import { bzr } from "../bazaar";
</script>

<template>
  <main class="login">
    <h1>Notes</h1>
    <p>Your notes live in your own Bazaar account. Share them with anyone.</p>
    <button @click="bzr.login()">Log in with Bazaar</button>
  </main>
</template>
