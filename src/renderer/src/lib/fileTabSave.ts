/**
 * Saving a file tab from outside it.
 *
 * A file tab's draft lives in its own component state, but closing one with
 * unsaved edits is decided in the tab strip (save / discard / cancel). Each
 * mounted FileTab registers how to save itself here, keyed by tab id, and the
 * strip calls {@link saveFileTab}. A plain map rather than store state: a save
 * function is not something to render from.
 */

/** Write the tab's draft to disk. Resolves null when saved, else why it failed. */
export type FileTabSaver = () => Promise<string | null>

const savers = new Map<string, FileTabSaver>()

/** Register `tabId`'s saver; the returned function unregisters it (if still the one registered). */
export function registerFileTabSaver(tabId: string, save: FileTabSaver): () => void {
  savers.set(tabId, save)
  return () => {
    if (savers.get(tabId) === save) savers.delete(tabId)
  }
}

/**
 * Save file tab `tabId`. Resolves null when saved — or when there is nothing
 * to save, because no tab by that id is mounted — else the failure's message.
 */
export function saveFileTab(tabId: string): Promise<string | null> {
  const save = savers.get(tabId)
  return save ? save() : Promise.resolve(null)
}
