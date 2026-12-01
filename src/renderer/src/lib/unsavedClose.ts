import type { Tab } from '@shared/types'
import { useStore } from '@renderer/store'
import { saveFileTab } from './fileTabBuffers'

/**
 * Closing tabs that hold unsaved edits: save / discard / cancel, asked once
 * per file tab with edits, before the close goes ahead.
 *
 * Every path that closes tabs goes through {@link closeUnsavedFirst} — the
 * tab strip's close buttons and menus, the command palette's Close Active Tab
 * and Close Pane — and one prompt, the window-level UnsavedCloseHost, answers
 * `store.unsavedClose`. Each answer is checked against the request still being
 * the live one, so nothing carries on once it was cancelled or replaced by
 * another close.
 */

let lastId = 0

/**
 * Ask save / discard / cancel for each tab in `tabs` with unsaved edits,
 * closing each once answered, then run `then` with the rest (straight away
 * when none has edits). Cancel at any point stops the whole close. A close
 * already waiting is replaced.
 */
export function closeUnsavedFirst(tabs: Tab[], then: (rest: Tab[]) => void): void {
  const dirty = useStore.getState().dirtyTabs
  const queue = tabs.filter((t) => dirty[t.id])
  const rest = tabs.filter((t) => !dirty[t.id])
  if (queue.length === 0) {
    then(rest)
    return
  }
  useStore.setState({ unsavedClose: { id: ++lastId, queue, then: () => then(rest) } })
}

/** Whether `id` is still the close being asked about, on `tabId`. */
function asking(id: number, tabId: string): boolean {
  const live = useStore.getState().unsavedClose
  return !!live && live.id === id && live.queue[0]?.id === tabId
}

/** The head of close `id` was answered (and closed): on to the next, or finish the close. */
function advance(id: number, tabId: string): void {
  if (!asking(id, tabId)) return
  const live = useStore.getState().unsavedClose!
  const queue = live.queue.slice(1)
  if (queue.length > 0) {
    useStore.setState({ unsavedClose: { ...live, queue } })
    return
  }
  useStore.setState({ unsavedClose: null })
  live.then()
}

/** Don't Save: close the head without saving. */
export function discardUnsaved(id: number, tabId: string): void {
  if (!asking(id, tabId)) return
  void window.orbital.closeTab(tabId)
  advance(id, tabId)
}

/**
 * Save: write the head's edits, then close it and carry on. Resolves null when
 * that happened — or when the close was cancelled or replaced meanwhile, in
 * which case the save stands but nothing is closed — else why the save failed
 * (the prompt stays up with it).
 */
export async function saveUnsaved(id: number, tabId: string): Promise<string | null> {
  if (!asking(id, tabId)) return null
  const error = await saveFileTab(tabId)
  if (!asking(id, tabId)) return null
  if (error !== null) return error
  void window.orbital.closeTab(tabId)
  advance(id, tabId)
  return null
}

/** Cancel: the close stops here (if `id` is still the close being asked about). */
export function cancelUnsaved(id: number): void {
  if (useStore.getState().unsavedClose?.id === id) useStore.setState({ unsavedClose: null })
}
