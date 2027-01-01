<script setup lang="ts">
import { GranteeType, PermissionType } from "@bzr/bazaar";
import type { BazaarContext } from "@bzr/bazaar";
import { onMounted, onUnmounted, ref } from "vue";
import { bzr } from "../bazaar";

type Note = { id: string; text: string; createdAt: string };
/** A note someone shared with you: whose, and who they are */
type Shared = Note & { ownerId: string; ownerName: string };

const notes = ref<Note[]>([]);
const shared = ref<Shared[]>([]);
const text = ref("");
const message = ref("");
const notesCollection = bzr.collection<Note>("notes");
const stops: (() => Promise<unknown>)[] = [];
const contexts: BazaarContext[] = [];

const newestFirst = (a: Note, b: Note) =>
  b.createdAt.localeCompare(a.createdAt);
const put = (list: Note[], doc: Note) =>
  [...list.filter((n) => n.id !== doc.id), doc].sort(newestFirst);

onMounted(async () => {
  // Your notes, live: the collection is in your own database
  stops.push(
    await notesCollection.subscribeAll(
      {},
      {
        onInitial: (doc) => (notes.value = put(notes.value, doc)),
        onAdd: (doc) => (notes.value = put(notes.value, doc)),
        onChange: (_old, doc) => (notes.value = put(notes.value, doc)),
        onDelete: (doc) =>
          (notes.value = notes.value.filter((n) => n.id !== doc.id)),
      },
    ),
  );
  // Notes others shared with you: each in its owner's database
  const granted = await bzr.permissions.granted.list({
    collectionName: "notes",
  });
  for (const ownerId of new Set(granted.map((g) => g.ownerId))) {
    const ctx = await bzr.createContext({ ownerId });
    contexts.push(ctx);
    const owner = await bzr.social.getUser({ userId: ownerId });
    const theirs = await ctx.collection<Note>("notes").getAll();
    shared.value = [
      ...shared.value,
      ...theirs.map((n) => ({
        ...n,
        ownerId,
        ownerName: owner.name ?? owner.handle,
      })),
    ].sort(newestFirst);
  }
});

onUnmounted(async () => {
  for (const stop of stops) await stop();
  for (const ctx of contexts) await ctx.close();
});

async function add() {
  if (text.value.trim() === "") return;
  await notesCollection.insertOne({
    text: text.value.trim(),
    createdAt: new Date().toISOString(),
  });
  text.value = "";
}

/** Let someone read all your notes: they pick them in Bazaar's contacts popup */
function share() {
  bzr.social.openPopup(async (userId) => {
    await bzr.permissions.create(
      {
        collectionName: "notes",
        granteeType: GranteeType.USER,
        granteeId: userId,
        types: [PermissionType.READ],
      },
      { message: "shared their notes with you" },
    );
    message.value = "Shared. They can read your notes now.";
  });
}
</script>

<template>
  <form class="add" @submit.prevent="add">
    <input v-model="text" aria-label="New note" placeholder="Write a note" />
    <button type="submit">Add</button>
  </form>
  <section>
    <div class="row">
      <h2>Your notes</h2>
      <button class="quiet" @click="share">Share…</button>
    </div>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="notes.length === 0" class="empty">No notes yet.</p>
    <ul>
      <li v-for="note in notes" :key="note.id">
        <span>{{ note.text }}</span>
        <button
          class="quiet"
          :aria-label="`Delete ${note.text}`"
          @click="notesCollection.deleteOne(note.id)"
        >
          ✕
        </button>
      </li>
    </ul>
  </section>
  <section v-if="shared.length > 0">
    <h2>Shared with you</h2>
    <ul>
      <li v-for="note in shared" :key="note.ownerId + note.id">
        <span>{{ note.text }}</span>
        <small>{{ note.ownerName }}</small>
      </li>
    </ul>
  </section>
</template>
