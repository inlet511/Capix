import { editor } from './stores/editor.svelte';
import { guardUnsaved } from './file-service';

/**
 * Document lifecycle helpers (需求4). Close returns to the empty no-document
 * state; if the current document is dirty, prompt before discarding.
 */
export async function closeDocumentGuarded(): Promise<void> {
  await guardUnsaved(() => editor.closeDocument());
}
