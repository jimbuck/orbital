import { create } from 'zustand'
import { projectSessionOf } from './lib/taskScope'
import { fireAndForget } from './lib/bridge'
import type {
  AppState,
  ChildrenOnClose,
  DelegationsState,
  GitFileState,
  Project,
  Repo,
  RailFolder,
  RailItem,
  Worktree,
  Task,
  Settings,
  Tab,
  UpdateStatus,
  WorkspaceInfo
} from '@shared/types'

export type ModalType =
  | 'settings'
  | 'addRepo'
  | 'newWorktree'
  | 'board'
  | 'archivedTasks'
  | 'about'
  | 'editTask'
  | 'workspaces'
  | 'commitHistory'
  | 'resumeSession'
  | null

interface UIState {
  ready: boolean
  /** The repo of the open session; null while a project's folder session is open. */
  activeRepoId: string | null
  /** The project of the open session (the active repo's, or the folder session's own). */
  activeProjectId: string | null
  activeWorktreeId: string | null
  /**
   * Open/closed rows of the rail, keyed by id (project ids and repo ids never
   * collide). A repo's linked worktrees default closed; a project group's
   * children default OPEN (see {@link projectOpen}).
   */
  expanded: Record<string, boolean>
  /**
   * The project whose name the rail is editing. In the store rather than the
   * rail so a project made from the palette, or by dropping one repo on
   * another, opens straight into its name.
   */
  renamingProjectId: string | null
  /**
   * The rail folder whose name is being edited. In the store for the same
   * reason: a folder made from a button or a menu, wherever in the rail it
   * lands, opens straight into its name.
   */
  renamingFolderId: string | null
  /**
   * The rail's latest announcement for screen readers (its polite live
   * region): what a drop or a menu action just did to the grouping.
   */
  railMessage: string
  modal: ModalType
  /** Free-form payload for the open modal (e.g. the repo a New Worktree targets). */
  modalData: unknown
  /**
   * Ordered stack of open modals — enables stacking (e.g. a task modal on top of
   * the board without closing it). `modal`/`modalData` mirror the TOP entry so
   * existing single-modal consumers keep working unchanged.
   */
  modalStack: { type: Exclude<ModalType, null>; data: unknown }[]
  /**
   * The pane the user last worked in, per Worktree (worktreeId → paneId). This
   * is where a tab opened from OUTSIDE the pane area (a git-panel diff, a dev
   * server link) lands, so it appears where the user is looking rather than in
   * whichever pane happens to be first in the layout. Renderer-only: it follows
   * clicks and focus, and a stale entry (pane since closed) is ignored by the
   * `activePaneId` selector.
   */
  activePaneIds: Record<string, string>
  /**
   * The latest ask, from outside the pane area (the git panel's change list, a
   * search hit), for a file tab to show its file a particular way: as a diff,
   * or scrolled to a line. A TabConfig has no room for either, so lib/openTab
   * opens the tab and then leaves this for it; `seq` makes a repeat of the same
   * file a fresh request. The tab clears it once acted on. Renderer-only.
   */
  fileOpen: FileOpenRequest | null
  /**
   * File tabs holding edits not yet saved (tabId → true). Kept in step with
   * each tab's buffer by lib/fileTabBuffers — cleared when the edits are saved
   * or the tab is closed, not when its component unmounts — and read by
   * whatever closes tabs (see `unsavedClose`) and by the dirty dot on the
   * tab's chip. Renderer-only.
   */
  dirtyTabs: Record<string, true>
  /**
   * A close waiting on save / discard / cancel for file tabs with unsaved
   * edits: the head of `queue` is being asked about, and `then` carries on
   * with the close once every one is answered. Made by lib/unsavedClose and
   * answered by the window-level UnsavedCloseHost. `id` names the request, so
   * an answer that lands after it was cancelled or replaced does nothing.
   * Renderer-only.
   */
  unsavedClose: UnsavedCloseRequest | null
  /**
   * A close waiting on stop / leave running / cancel, for agent tabs whose
   * delegated children are still open. Made by lib/delegationClose and
   * answered by the window-level DelegationCloseHost; `id` names the request,
   * as for `unsavedClose`. Renderer-only.
   */
  childrenClose: ChildrenCloseRequest | null
  /** Count of Worktrees currently needing attention (drives the title-bar banner). */
  alertCount: number
  /** Auto-updater state (drives the "restart to update" pill and the About dialog). */
  updateStatus: UpdateStatus
  /** The window's UI zoom factor (1 = 100%), mirrored from main for the View menu. */
  zoomFactor: number
  /**
   * The command palette, when open. `query` is what it should be seeded with
   * (`>` for commands, `''` for the mixed view); `seq` makes re-opening with a
   * different prefix a fresh request even while the palette is already up, so
   * Ctrl+Shift+P from inside the file view switches it to commands.
   */
  palette: { query: string; seq: number } | null
}

/** What an outside caller wants a file tab to show. */
export interface FileOpenTarget {
  path: string
  /** Show the staged (index) side of the diff rather than the working tree. */
  staged?: boolean
  /**
   * What git says about the file. Its PRESENCE is also the signal that a diff
   * is wanted: the git panel sends it, the palette's file search does not, and
   * the editor uses that to decide whether to force diff mode on a file that is
   * already open. See FileTab's fileOpen effect.
   */
  gitState?: GitFileState
  /**
   * 1-based line to scroll to and flash — a content-search hit. Implies the
   * file view: a diff has different line numbers, so revealing a working-tree
   * line inside one would land somewhere arbitrary.
   */
  line?: number
}

export interface FileOpenRequest extends FileOpenTarget {
  tabId: string
  staged: boolean
  seq: number
}

/** See `unsavedClose`. */
export interface UnsavedCloseRequest {
  id: number
  /** Tabs with unsaved edits still to be asked about, the head first. */
  queue: Tab[]
  /** The rest of the close, once every queued tab is answered. */
  then: () => void
}

/** See `childrenClose`. */
export interface ChildrenCloseRequest {
  id: number
  /** The closing tabs that have open children. */
  parents: Tab[]
  /** How many tabs the close takes in all (the parents among them). */
  closing: number
  /** Their open children, counted once each. */
  count: number
  /** The rest of the close, once answered. */
  then: (children: ChildrenOnClose) => void
}

interface Data {
  repos: Repo[]
  /** Every project; the rail arranges these (see Project). */
  projects: Project[]
  /** Every rail folder: of projects, and of a project's repos (see RailFolder). */
  railFolders: RailFolder[]
  /** The rail's top level in order: folders and the projects in none of them. */
  railItems: RailItem[]
  /** The top of a project's own list, for each project with folders among its repos. */
  railProjectItems: Record<string, RailItem[]>
  worktrees: Worktree[]
  tasks: Task[]
  settings: Settings | null
  /** The workspace this instance is running (null until the first state push). */
  workspace: WorkspaceInfo | null
  /** Live dev servers per worktree (from `orbital server add`). */
  devServers: Record<string, string[]>
  /** Worktree ids still setting up (background node_modules copy). */
  settingUpWorktrees: string[]
  /** Agents delegating to agents: the trees, their attention counts, the inboxes. */
  delegations: DelegationsState
}

interface Actions {
  init: () => Promise<void>
  applyState: (s: AppState) => void
  setActiveRepo: (id: string) => void
  /** Open a project's own session: its home repo's root, else its folder session. */
  setActiveProject: (id: string) => void
  setActiveWorktree: (id: string) => void
  /** Flip a rail row open or closed. `defaultOpen` is what an unset entry means (project groups: true). */
  toggleExpanded: (id: string, defaultOpen?: boolean) => void
  /** Set a rail row open or closed. */
  setExpanded: (id: string, open: boolean) => void
  setRenamingProject: (id: string | null) => void
  setRenamingFolder: (id: string | null) => void
  announceRail: (message: string) => void
  openModal: (type: ModalType, data?: unknown) => void
  closeModal: () => void
  setActivePane: (worktreeId: string, paneId: string) => void
  /** Ask file tab `tabId` to show its file a particular way (see `fileOpen`). */
  requestFileOpen: (tabId: string, target: FileOpenTarget) => void
  /** The addressed tab has acted on `request`: clear it, unless a newer one has replaced it. */
  consumeFileOpen: (request: FileOpenRequest) => void
  /** Record that file tab `tabId` has unsaved edits (see `dirtyTabs`). */
  markTabDirty: (tabId: string) => void
  /** Record that file tab `tabId` has no unsaved edits, or is gone. */
  clearTabDirty: (tabId: string) => void
  /** Open (or re-seed) the command palette with `prefix` already typed. */
  openPalette: (prefix?: string) => void
  closePalette: () => void
}

export type Store = Data & UIState & Actions

/** Guards init() against re-entry (React StrictMode double-invokes App's effect). */
let initStarted = false

/* ---- Structural sharing ------------------------------------------------- */

/**
 * Deep equality over the plain JSON shapes that cross the IPC bridge (objects,
 * arrays, primitives, null). Key order is irrelevant.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ka = Object.keys(a as object)
  const kb = Object.keys(b as object)
  if (ka.length !== kb.length) return false
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false
    if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  }
  return true
}

/** `next` when it differs from `prev` in content, else `prev` (reference kept). */
function share<T>(prev: T, next: T): T {
  return deepEqual(prev, next) ? prev : next
}

/**
 * Reconcile a freshly received list against the previous one by id: every item
 * whose content is unchanged keeps its PREVIOUS object identity, and if nothing
 * at all changed the previous array itself is returned.
 *
 * Every state broadcast arrives via structured clone, so without this each
 * push (a terminal status flip, a task edit, ...) hands every subscriber brand
 * new objects and `useShallow` / `React.memo` / `useMemo` can never short-
 * circuit — the whole app re-renders on every tick while an agent works.
 */
export function shareById<T extends { id: string }>(prev: T[], next: T[]): T[] {
  if (prev === next) return prev
  const byId = new Map<string, T>()
  for (const item of prev) byId.set(item.id, item)
  let same = prev.length === next.length
  const out = next.map((item, i) => {
    const old = byId.get(item.id)
    const kept = old !== undefined && deepEqual(old, item) ? old : item
    if (kept !== prev[i]) same = false
    return kept
  })
  return same ? prev : out
}

/**
 * Open the rail folders hiding a row: every collapsed folder between the
 * project and the top of the rail and, given `repoId`, every collapsed one
 * between that repo and its project's header.
 *
 * A session can be selected from places that are not its rail row (the
 * command palette, the needs-attention banner), and a selection the rail
 * cannot show reads as nothing having happened. Called only from the explicit
 * select actions, never from applyState: a folder the user collapsed stays
 * collapsed through every state push, including the one at boot. (The project
 * and repo rows are opened by the select actions themselves, in `expanded`.)
 */
function revealInRail(folders: RailFolder[], projectId: string | null | undefined, repoId?: string | null): void {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const opened = new Set<string>()
  const openAround = (rowId: string | null | undefined): void => {
    if (!rowId) return
    let folder = folders.find((f) => f.items.some((item) => item.id === rowId))
    // `opened` also stops a walk up parents that loop, which main never writes.
    while (folder && !opened.has(folder.id)) {
      opened.add(folder.id)
      if (folder.collapsed) fireAndForget(window.orbital.setRailFolderCollapsed(folder.id, false))
      folder = folder.parentId ? byId.get(folder.parentId) : undefined
    }
  }
  openAround(projectId)
  openAround(repoId)
}

/**
 * The repo whose row has to be on show for a session in `repoId` to be: the
 * repo itself, unless it is its project's home, which is the project's header
 * and so in none of the project's folders as far as the rail draws it.
 */
function rowRepo(projects: Project[], projectId: string | null, repoId: string | null): string | null {
  return repoId && projects.find((p) => p.id === projectId)?.homeRepoId === repoId ? null : repoId
}

/** Whether a project group's children are showing: open unless closed by hand. */
export function projectOpen(expanded: Record<string, boolean>, projectId: string): boolean {
  return expanded[projectId] ?? true
}

/** No delegations: the state before the first push, and of a push that carries none. */
export const NO_DELEGATIONS: DelegationsState = { agents: [], attention: {}, inbox: {} }

/** The delegation trees, each part keeping its previous reference where nothing in it changed. */
function shareDelegations(prev: DelegationsState, next: DelegationsState | undefined): DelegationsState {
  if (!next) return prev === NO_DELEGATIONS ? prev : NO_DELEGATIONS
  const agents = shareById(prev.agents, next.agents)
  const attention = share(prev.attention, next.attention)
  const inbox = share(prev.inbox, next.inbox)
  return agents === prev.agents && attention === prev.attention && inbox === prev.inbox ? prev : { agents, attention, inbox }
}

/** A repo's own session: its root worktree, else (while it has none) its first. */
function repoSession(worktrees: Worktree[], repoId: string): Worktree | undefined {
  const mine = worktrees.filter((w) => w.repoId === repoId)
  return mine.find((w) => w.kind === 'root') ?? mine[0]
}

/**
 * A project's own session: its home repo's root worktree, else its folder
 * session. A plain one-repo project has neither, and its session is its repo's.
 */
export function projectSession(projects: Project[], worktrees: Worktree[], projectId: string): Worktree | undefined {
  return projectSessionOf(projects, worktrees, projectId)
}

export const useStore = create<Store>((set, get) => ({
  // data
  repos: [],
  projects: [],
  railFolders: [],
  railItems: [],
  railProjectItems: {},
  worktrees: [],
  tasks: [],
  settings: null,
  workspace: null,
  devServers: {},
  settingUpWorktrees: [],
  delegations: NO_DELEGATIONS,

  // ui
  ready: false,
  activeRepoId: null,
  activeProjectId: null,
  activeWorktreeId: null,
  expanded: {},
  renamingProjectId: null,
  renamingFolderId: null,
  railMessage: '',
  modal: null,
  modalData: null,
  modalStack: [],
  activePaneIds: {},
  fileOpen: null,
  dirtyTabs: {},
  unsavedClose: null,
  childrenClose: null,
  alertCount: 0,
  updateStatus: { phase: 'idle' },
  zoomFactor: 1,
  palette: null,

  async init() {
    if (initStarted) return
    initStarted = true
    // These subscriptions intentionally live for the app's lifetime.
    // alertCount is derived in applyState (the alert event always rides along
    // with a state broadcast); the chime listens to onAlert in App.tsx.
    window.orbital.onStateChanged((s) => get().applyState(s))
    window.orbital.onUpdateStatus((status) => set({ updateStatus: status }))
    window.orbital.onZoomChanged((zoomFactor) => set({ zoomFactor }))
    const state = await window.orbital.getState()
    get().applyState(state)
    set({ ready: true })
    // Seed with whatever the updater already knows (events fired before this
    // renderer loaded — e.g. an update that finished downloading — are gone).
    set({ updateStatus: await window.orbital.updateStatus() })
    set({ zoomFactor: await window.orbital.getZoomFactor() })
  },

  applyState(s) {
    const prev = get()
    // The open session, if it survived the push. A folder session can go (its
    // project got a home, or went back to a plain repo row) while its project
    // stays, so the project is the next thing to fall back on; then the active
    // repo, then the first repo.
    let active = s.worktrees.find((w) => w.id === prev.activeWorktreeId)
    const repoKnown = !!prev.activeRepoId && s.repos.some((p) => p.id === prev.activeRepoId)
    if (!active && repoKnown && prev.activeRepoId) active = repoSession(s.worktrees, prev.activeRepoId)
    if (!active && !repoKnown && prev.activeProjectId) {
      active = projectSession(s.projects, s.worktrees, prev.activeProjectId)
    }
    let activeRepoId: string | null
    if (active) {
      activeRepoId = active.repoId
    } else {
      activeRepoId = repoKnown ? prev.activeRepoId : (s.repos[0]?.id ?? null)
      if (activeRepoId) active = repoSession(s.worktrees, activeRepoId)
    }
    const activeWorktreeId = active?.id ?? null
    const activeProjectId = active?.projectId ?? s.repos.find((r) => r.id === activeRepoId)?.projectId ?? null

    let expanded = prev.expanded
    if (activeRepoId && expanded[activeRepoId] === undefined) {
      expanded = { ...expanded, [activeRepoId]: true }
    }

    // Keep previous references wherever the content did not change (see shareById).
    set({
      repos: shareById(prev.repos, s.repos),
      projects: shareById(prev.projects, s.projects),
      railFolders: shareById(prev.railFolders, s.railFolders),
      railItems: share(prev.railItems, s.railItems),
      railProjectItems: share(prev.railProjectItems, s.railProjectItems ?? {}),
      worktrees: shareById(prev.worktrees, s.worktrees),
      tasks: shareById(prev.tasks, s.tasks),
      settings: share(prev.settings, s.settings),
      workspace: share(prev.workspace, s.workspace),
      devServers: share(prev.devServers, s.devServers),
      settingUpWorktrees: share(prev.settingUpWorktrees, s.settingUpWorktrees),
      delegations: shareDelegations(prev.delegations, s.delegations),
      activeRepoId,
      activeProjectId,
      activeWorktreeId,
      expanded,
      alertCount: s.worktrees.filter((w) => w.status === 'needs_attention').length
    })
  },

  setActiveRepo(id) {
    const projectId = get().repos.find((r) => r.id === id)?.projectId ?? null
    revealInRail(get().railFolders, projectId, rowRepo(get().projects, projectId, id))
    const activeWorktreeId = repoSession(get().worktrees, id)?.id ?? null
    set((s) => ({
      activeRepoId: id,
      activeProjectId: projectId,
      activeWorktreeId,
      // Folder, then project, then repo: everything between the rail's top and the row.
      expanded: { ...s.expanded, ...(projectId ? { [projectId]: true } : {}), [id]: true }
    }))
  },

  setActiveProject(id) {
    const s = get()
    const project = s.projects.find((p) => p.id === id)
    if (!project) return
    revealInRail(s.railFolders, id)
    const session = projectSession(s.projects, s.worktrees, id)
    set((st) => ({
      activeProjectId: id,
      activeRepoId: session ? session.repoId : project.homeRepoId,
      activeWorktreeId: session?.id ?? null,
      expanded: { ...st.expanded, [id]: true }
    }))
  },

  setActiveWorktree(id) {
    const worktree = get().worktrees.find((w) => w.id === id)
    if (!worktree) {
      set({ activeWorktreeId: id })
      return
    }
    revealInRail(
      get().railFolders,
      worktree.projectId,
      rowRepo(get().projects, worktree.projectId, worktree.repoId)
    )
    const { projectId, repoId } = worktree
    set((s) => ({
      activeWorktreeId: id,
      activeRepoId: repoId,
      activeProjectId: projectId,
      // A linked worktree shows only inside its open repo, and that inside its open project.
      expanded:
        worktree.kind === 'linked' && repoId
          ? { ...s.expanded, [projectId]: true, [repoId]: true }
          : { ...s.expanded, [projectId]: true }
    }))
  },

  toggleExpanded(id, defaultOpen = false) {
    set((s) => ({ expanded: { ...s.expanded, [id]: !(s.expanded[id] ?? defaultOpen) } }))
  },

  setExpanded(id, open) {
    if (get().expanded[id] === open) return
    set((s) => ({ expanded: { ...s.expanded, [id]: open } }))
  },

  setRenamingProject(id) {
    set({ renamingProjectId: id })
  },

  setRenamingFolder(id) {
    set({ renamingFolderId: id })
  },

  announceRail(message) {
    set({ railMessage: message })
  },

  openModal(type, data) {
    // A null type means "close everything" — clear the stack and the mirrors.
    if (type === null) {
      set({ modalStack: [], modal: null, modalData: null })
      return
    }
    // Otherwise push a new layer and mirror it as the top. Pushing is
    // backward-compatible: with nothing open the stack holds a single entry
    // (same as before); opening editTask/newWorktree over the board yields
    // [board, editTask] so BOTH render (see ModalRoot).
    set((s) => {
      const modalStack = [...s.modalStack, { type, data: data ?? null }]
      return { modalStack, modal: type, modalData: data ?? null }
    })
  },

  closeModal() {
    // Pop just the top layer and re-mirror the new top (revealing the board
    // beneath a task modal). Empty stack resets the mirrors to null.
    set((s) => {
      const modalStack = s.modalStack.slice(0, -1)
      const top = modalStack[modalStack.length - 1] ?? null
      return { modalStack, modal: top ? top.type : null, modalData: top ? top.data : null }
    })
  },

  setActivePane(worktreeId, paneId) {
    // Fired on every mousedown/focus inside a pane, so skip the no-op write —
    // a fresh object here would re-render every subscriber on each keystroke.
    if (get().activePaneIds[worktreeId] === paneId) return
    set((s) => ({ activePaneIds: { ...s.activePaneIds, [worktreeId]: paneId } }))
  },

  requestFileOpen(tabId, target) {
    set((s) => ({
      fileOpen: { ...target, tabId, staged: !!target.staged, seq: (s.fileOpen?.seq ?? 0) + 1 }
    }))
  },

  consumeFileOpen(request) {
    if (get().fileOpen === request) set({ fileOpen: null })
  },

  markTabDirty(tabId) {
    if (get().dirtyTabs[tabId]) return
    set((s) => ({ dirtyTabs: { ...s.dirtyTabs, [tabId]: true } }))
  },

  clearTabDirty(tabId) {
    if (!get().dirtyTabs[tabId]) return
    set((s) => {
      const { [tabId]: _gone, ...rest } = s.dirtyTabs
      return { dirtyTabs: rest }
    })
  },

  openPalette(prefix = '') {
    set((s) => ({ palette: { query: prefix, seq: (s.palette?.seq ?? 0) + 1 } }))
  },

  closePalette() {
    set({ palette: null })
  }
}))

/* ---- Selectors --------------------------------------------------------- */

export function activeRepo(s: Store): Repo | undefined {
  return s.repos.find((p) => p.id === s.activeRepoId)
}

export function activeProject(s: Store): Project | undefined {
  return s.projects.find((p) => p.id === s.activeProjectId)
}

export function activeWorktree(s: Store): Worktree | undefined {
  return s.worktrees.find((w) => w.id === s.activeWorktreeId)
}

/** A project's (active) tasks, in store order. */
export function tasksForProject(s: Store, projectId: string): Task[] {
  return s.tasks.filter((t) => t.projectId === projectId)
}

/**
 * The pane a tab opened from outside the pane area should land in: the one the
 * user last clicked or focused in this Worktree, provided it still exists. Null
 * when nothing has been recorded (or the pane was since closed) — callers pass
 * that straight to createTab, whose null means "the first pane", which is also
 * the only sensible answer before the user has touched anything.
 */
export function activePaneId(s: Store, worktreeId: string): string | null {
  const paneId = s.activePaneIds[worktreeId]
  if (!paneId) return null
  const worktree = s.worktrees.find((w) => w.id === worktreeId)
  return worktree?.panes.some((p) => p.id === paneId) ? paneId : null
}
