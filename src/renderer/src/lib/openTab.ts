import type { GitFileState, Pane, Tab, TabConfig, TabType } from '@shared/types'
import { useStore, activePaneId } from '@renderer/store'
import { settingOf } from '@renderer/lib/settings'
import { toSlashes } from '@shared/filePath'
import { samePath } from './filePaths'
import { renameBuffer } from './fileTabBuffers'
import { resolveOpenTarget, type OpenTarget } from './paneTarget'

/**
 * Opening tabs from OUTSIDE the pane area — the command palette, the git
 * panel's change list, the title bar's dev-server menu.
 *
 * These callers have no pane in hand, so where their tab lands is the user's
 * choice: the Default Open Action setting (Settings ▸ Opening tabs). The rule
 * itself is pure and lives in {@link resolveOpenTarget}; this module is the part
 * that talks to main.
 *
 * Openers that DO name a pane — a tab strip's +, an empty pane's buttons, a
 * link clicked inside a terminal — deliberately do not come through here. They
 * already say where they want the tab, and the setting is about the case where
 * nobody has said.
 */

/** Where the Default Open Action sends a tab of `worktreeId`; null = main's first pane. */
function openTarget(worktreeId: string, avoidPaneId?: string): OpenTarget | null {
  const s = useStore.getState()
  const worktree = s.worktrees.find((w) => w.id === worktreeId)
  const action = settingOf(s.settings, 'defaultOpenAction')
  return worktree ? resolveOpenTarget(worktree.layout, activePaneId(s, worktreeId), action, avoidPaneId) : null
}

/** Create a tab in the pane the Default Open Action points at. */
export async function openTab(
  worktreeId: string,
  type: TabType,
  config?: TabConfig,
  /** A pane to keep clear — see {@link resolveOpenTarget}. */
  avoidPaneId?: string
): Promise<Tab | undefined> {
  const target = openTarget(worktreeId, avoidPaneId)

  // No layout to reason about (state not loaded, a Worktree mid-creation):
  // null is main's "first pane", the same fallback every other caller uses.
  if (!target) return window.orbital.createTab(worktreeId, null, type, config)
  if (target.kind === 'pane') return window.orbital.createTab(worktreeId, target.paneId, type, config)

  // Deliberately sequential: the new pane's id comes back from the split, and
  // a tab created before it exists would land in the pane we split away from.
  const pane: Pane = await window.orbital.splitPane(worktreeId, target.paneId, target.dir, target.where)
  return window.orbital.createTab(worktreeId, pane.id, type, config)
}

/* ---- Files ---------------------------------------------------------------- */

// How file tabs compare paths lives in lib/filePaths; re-exported for the callers that open files.
export { isWithin, movedPath, samePath } from './filePaths'

/**
 * File tabs this module just created or pointed at another file, which main
 * has not broadcast back yet (its state broadcast is coalesced, so it lands
 * after the IPC reply). Without it, the two clicks of a double-click would
 * each find no tab for the file and open two. An entry goes once the store
 * shows the tab as written, or after a moment regardless (the tab may have
 * been closed meanwhile).
 */
const pending = new Map<string, { tab: Tab; at: number }>()
const PENDING_MS = 2000
/** The open in progress; each waits for the one before (see {@link openFile}). */
let chain: Promise<unknown> = Promise.resolve()

function remember(tab: Tab): void {
  pending.set(tab.id, { tab, at: Date.now() })
}

/** Forget the not-yet-broadcast tabs (tests). */
export function __resetOpenFile(): void {
  pending.clear()
  chain = Promise.resolve()
}

/** Every `file` tab of a Worktree, across its panes, as last written. */
export function fileTabsOf(worktreeId: string): Tab[] {
  const worktree = useStore.getState().worktrees.find((w) => w.id === worktreeId)
  const tabs = worktree ? worktree.panes.flatMap((p) => p.tabs.filter((t) => t.type === 'file')) : []
  if (pending.size === 0) return tabs
  const now = Date.now()
  const byId = new Map(tabs.map((t) => [t.id, t]))
  for (const [id, { tab, at }] of pending) {
    const known = byId.get(id)
    const caughtUp =
      !!known &&
      known.config.filePath === tab.config.filePath &&
      !!known.config.preview === !!tab.config.preview &&
      !!known.config.diffStaged === !!tab.config.diffStaged
    if (caughtUp || now - at > PENDING_MS) pending.delete(id)
    else if (tab.worktreeId === worktreeId) byId.set(id, tab)
  }
  return [...byId.values()]
}

/** The `file` tab already showing `path` in a Worktree, if any. */
export function findFileTab(worktreeId: string, path: string): Tab | undefined {
  return fileTabsOf(worktreeId).find((t) => !!t.config.filePath && samePath(t.config.filePath, path))
}

export interface OpenFileOptions {
  /** Show the staged (index) side of the file's diff. */
  staged?: boolean
  /** What git says about the file; its presence asks for the diff (see FileOpenTarget). */
  gitState?: GitFileState
  /** 1-based line to scroll to (the file view). */
  line?: number
  /**
   * Open as the replaceable preview tab (a single click in the file tree, a
   * git-panel row). False for a tab that stays: a double-click, or a file
   * opened by name.
   */
  preview?: boolean
  /** A pane to keep clear — see {@link resolveOpenTarget}. */
  avoidPaneId?: string
}

/**
 * Show `path` of `worktreeId` in a file tab of its own, switching the Worktree
 * into view first when the file lives in another one.
 *
 * 1. A tab already showing the file is brought forward (and kept, when this
 *    open is not a preview).
 * 2. Otherwise the target pane's preview tab, if it has no unsaved edits, is
 *    pointed at the file instead, so clicking down a list of files leaves one
 *    tab behind rather than one per click.
 * 3. Otherwise a new file tab opens where the Default Open Action says.
 *
 * A diff (`staged` / `gitState`) or a line goes to the tab as a
 * `store.fileOpen` request once it exists; a TabConfig has no room for them.
 */
export function openFile(worktreeId: string, path: string, opts: OpenFileOptions = {}): Promise<void> {
  // One at a time, so each open sees the tabs the one before it made. Stored
  // with forward slashes, like every file tab's path.
  const run = chain.then(() => openFileNow(worktreeId, toSlashes(path), opts))
  chain = run.catch(() => undefined)
  return run
}

async function openFileNow(worktreeId: string, path: string, opts: OpenFileOptions): Promise<void> {
  const s = useStore.getState()
  const staged = opts.staged ?? false
  const preview = opts.preview ?? true
  // Opening a file in a Worktree that isn't on screen has to bring it on
  // screen — the pane area renders the ACTIVE Worktree, so otherwise the tab
  // appears somewhere the user cannot see.
  if (s.activeWorktreeId !== worktreeId && s.worktrees.some((w) => w.id === worktreeId)) {
    s.setActiveWorktree(worktreeId)
  }

  const ask = (tab: Tab | undefined): void => {
    if (!tab) return
    if (opts.line === undefined && opts.gitState === undefined && !staged) return
    useStore.getState().requestFileOpen(tab.id, { path, staged, gitState: opts.gitState, line: opts.line })
  }

  const open = findFileTab(worktreeId, path)
  if (open) {
    const patch: TabConfig = {}
    if (!preview && open.config.preview) patch.preview = false
    // A diff asked for of the other side: the tab switches sides for good.
    if (!!open.config.diffStaged !== staged && (staged || opts.gitState !== undefined)) patch.diffStaged = staged
    ask(open)
    if (Object.keys(patch).length > 0) {
      remember({ ...open, config: { ...open.config, ...patch } })
      await window.orbital.updateTabConfig(open.id, patch)
    }
    await window.orbital.setActiveTab(open.paneId, open.id)
    return
  }

  const target = openTarget(worktreeId, opts.avoidPaneId)
  if (target?.kind === 'pane') {
    const dirty = useStore.getState().dirtyTabs
    const reusable = fileTabsOf(worktreeId).find(
      (t) => t.paneId === target.paneId && !!t.config.preview && !dirty[t.id]
    )
    if (reusable) {
      // A title the tab was given was for the file it showed; the next one
      // goes by its own name. (main merges the patch, and drops the
      // undefined key when it writes the config.)
      const patch: TabConfig = { filePath: path, diffStaged: staged, preview, title: undefined }
      remember({ ...reusable, config: { ...reusable.config, ...patch } })
      await window.orbital.updateTabConfig(reusable.id, patch)
      await window.orbital.setActiveTab(reusable.paneId, reusable.id)
      ask(reusable)
      return
    }
  }

  const tab = await openTab(worktreeId, 'file', { filePath: path, diffStaged: staged, preview }, opts.avoidPaneId)
  if (tab) remember(tab)
  ask(tab)
}

/**
 * File `tab`'s file was renamed (or moved with a directory above it) to
 * `path`: point the tab there, keeping what it holds — the buffer, unsaved
 * edits included, only changes its path (see fileTabBuffers.renameBuffer), so
 * the tab doesn't start over on the "new" file when its config catches up.
 */
export async function followRename(tab: Tab, path: string): Promise<void> {
  const filePath = toSlashes(path)
  renameBuffer(tab.id, filePath)
  remember({ ...tab, config: { ...tab.config, filePath } })
  await window.orbital.updateTabConfig(tab.id, { filePath })
}
