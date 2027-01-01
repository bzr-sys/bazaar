import { ref } from "vue";

/** Switches to a new version of the app, once one is waiting */
export const update = ref<(() => void) | null>(null);
