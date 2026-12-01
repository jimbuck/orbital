/**
 * Every file tab's buffer (lib/fileBuffer), keyed by tab id, for as long as
 * the TAB lives — not the component showing it.
 *
 * A FileTab is unmounted and mounted again more often than it looks: when its
 * pane is split (the pane area swaps a single pane for a split), when the tab
 * is dragged to another pane, and when the cockpit switches worktree (only the
 * active one renders). Unsaved edits held in component state would go with
 * each of those. Held here, the next mount picks up where the last one left
 * off, a fetch that finishes in between still lands, and a tab that is not on
 * screen at all can still be saved (the unsaved-close prompt does that).
 *
 * The entry also keeps `store.dirtyTabs` in step: a tab is marked while its
 * buffer has unsaved edits, and the mark goes when the edits are saved or
 * discarded, or the tab is closed — never because a component went away.
 *
 * An entry goes when its tab does: when no FileTab shows it and the store's
 * worktrees no longer hold it (checked on every worktrees change, and when the
 * last FileTab showing it unmounts).
 */
import { useStore } from '@renderer/store'
import { cleanIpcError } from './ipcError'
import { isDirty, renamed, saveFailed, saved, type FileTabState } from './fileBuffer'

interface Entry {
  /** The tab's worktree, which its file is read from and written to. */
  worktreeId: string
  state: FileTabState
}

const entries = new Map<string, Entry>()
const listeners = new Map<string, Set<() => void>>()
/** How many FileTabs are showing each tab (a remount briefly overlaps under StrictMode). */
const mounted = new Map<string, number>()

function notify(tabId: string): void {
  for (const l of listeners.get(tabId) ?? []) l()
}

/** Keep the tab's unsaved mark in step with its buffer. */
function syncDirty(tabId: string, state: FileTabState | undefined): void {
  const s = useStore.getState()
  if (state && isDirty(state.file)) s.markTabDirty(tabId)
  else s.clearTabDirty(tabId)
}

/** Tab `tabId`'s buffer, if it has one. */
export function getBuffer(tabId: string): FileTabState | undefined {
  return entries.get(tabId)?.state
}

/** Tab `tabId`'s buffer, made with `init` if it has none yet. */
export function ensureBuffer(tabId: string, worktreeId: string, init: () => FileTabState): FileTabState {
  const known = entries.get(tabId)
  if (known) return known.state
  const state = init()
  entries.set(tabId, { worktreeId, state })
  syncDirty(tabId, state)
  return state
}

/** Apply a fileBuffer transition to tab `tabId`'s buffer. Nothing happens when it has none. */
export function updateBuffer(tabId: string, fn: (s: FileTabState) => FileTabState): void {
  const entry = entries.get(tabId)
  if (!entry) return
  const next = fn(entry.state)
  if (next === entry.state) return
  entry.state = next
  syncDirty(tabId, next)
  notify(tabId)
}

/** Be told whenever tab `tabId`'s buffer changes. */
export function subscribeBuffer(tabId: string, listener: () => void): () => void {
  let set = listeners.get(tabId)
  if (!set) listeners.set(tabId, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(tabId)
  }
}

/**
 * Tab `tabId`'s file was renamed to `path`: the buffer — text, unsaved edits,
 * view — moves with it (fileBuffer.renamed). Called before the tab's config is
 * repointed, so the FileTab finds its buffer already on the new path rather
 * than taking the config change for a different file.
 */
export function renameBuffer(tabId: string, path: string): void {
  updateBuffer(tabId, (s) => renamed(s, path))
}

/** Whether tab `tabId` is still in one of the store's worktrees. */
function tabExists(tabId: string): boolean {
  return useStore.getState().worktrees.some((w) => w.panes.some((p) => p.tabs.some((t) => t.id === tabId)))
}

/** Forget tab `tabId`'s buffer: the tab is closed. */
function drop(tabId: string): void {
  if (!entries.delete(tabId)) return
  syncDirty(tabId, undefined)
  notify(tabId)
}

/**
 * A FileTab is showing tab `tabId`. If its buffer was dropped meanwhile, it is
 * put back as `current` (the component's last view of it). The returned
 * function is the unmount: once nothing shows the tab, and the tab is no
 * longer in the store, its buffer goes.
 */
export function mountBuffer(tabId: string, worktreeId: string, current: () => FileTabState): () => void {
  mounted.set(tabId, (mounted.get(tabId) ?? 0) + 1)
  ensureBuffer(tabId, worktreeId, current)
  return () => {
    const n = (mounted.get(tabId) ?? 1) - 1
    if (n > 0) {
      mounted.set(tabId, n)
      return
    }
    mounted.delete(tabId)
    if (!tabExists(tabId)) drop(tabId)
  }
}

/** Drop the buffers of tabs that are gone and not on screen. */
function prune(): void {
  for (const tabId of [...entries.keys()]) {
    if (!mounted.has(tabId) && !tabExists(tabId)) drop(tabId)
  }
}

useStore.subscribe((s, prev) => {
  if (s.worktrees !== prev.worktrees) prune()
})

/**
 * Write tab `tabId`'s unsaved edits to disk, whether or not a FileTab is
 * showing it. Resolves null once saved — or when there is nothing to save —
 * else why it failed (also shown on the tab, by its path). Keystrokes that
 * land during the write stay unsaved (fileBuffer.saved).
 */
export async function saveFileTab(tabId: string): Promise<string | null> {
  const entry = entries.get(tabId)
  if (!entry || !isDirty(entry.state.file)) return null
  const { path, draft: written } = entry.state.file
  try {
    await window.orbital.writeFile(entry.worktreeId, path, written)
    const content = await window.orbital.readFile(entry.worktreeId, path)
    updateBuffer(tabId, (s) => saved(s, path, written, content))
    return null
  } catch (err) {
    const reason = cleanIpcError(err)
    updateBuffer(tabId, (s) => saveFailed(s, path, reason))
    return reason
  }
}

/** Forget every buffer (tests). Unsaved marks are left to the test's store reset. */
export function __resetFileTabBuffers(): void {
  entries.clear()
  listeners.clear()
  mounted.clear()
}
