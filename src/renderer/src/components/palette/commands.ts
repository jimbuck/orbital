import type { ComponentType } from 'react'
import { openResumePicker, reopenLastClosedChat } from '@renderer/lib/resumeSessions'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Boxes,
  Columns2,
  CornerDownLeft,
  Download,
  FileText,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitBranch,
  House,
  Layers,
  GitCommitHorizontal,
  Globe,
  Hash,
  History,
  Info,
  KanbanSquare,
  LayoutGrid,
  ListChecks,
  ListPlus,
  MessagesSquare,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  SplitSquareHorizontal,
  SplitSquareVertical,
  SquareTerminal,
  Sun,
  TextSearch,
  Terminal,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
  AppWindow,
  WandSparkles
} from 'lucide-react'
import type { AgentConfig, Pane, Tab, TabType, ThemeMode, Worktree } from '@shared/types'
import { OPEN_ACTIONS } from '@shared/types'
import { useStore, activePaneId, type Store } from '@renderer/store'
import { fireAndForget } from '@renderer/lib/bridge'
import { captureRepoId } from '@renderer/lib/taskScope'
import { openTab } from '@renderer/lib/openTab'
import { closeUnsavedFirst } from '@renderer/lib/unsavedClose'
import { closeChildrenFirst, closePaneAsked, closeTabsAsked } from '@renderer/lib/delegationClose'
import { saveSetting, settingOf } from '@renderer/lib/settings'
import { editCopy, editPaste, editSelectAll } from '@renderer/lib/editActions'
import { setFontLigatures, setThemeMode, systemThemeId, themeModeLabel } from '@renderer/lib/theme'
import { THEMES } from '@shared/themes'
import { fileManagerName } from '@renderer/lib/platform'
import { agentViewOf, switchAgentView } from '../body/chat/viewSwitch'
import { showPanel } from '@renderer/lib/useRightPanelLayout'

/**
 * Everything the command palette can DO, as plain records.
 *
 * The list is rebuilt from store state on each render of an open palette, which
 * is what lets rows carry live values — the agent profiles this workspace has
 * configured, the Worktree's dev servers, the current zoom and theme. Nothing
 * here renders; the palette turns these into rows.
 *
 * Deliberately absent: the destructive git operations (discard, remove
 * Worktree). A palette is a place you arrive at by typing three
 * letters and pressing Enter, and "Discard All Changes" three letters away from
 * "Stage All Changes" is a trap, not a feature. Those keep their confirm-backed
 * homes in the git panel and the rail menus.
 */

export type IconType = ComponentType<{
  size?: number | string
  strokeWidth?: number | string
  className?: string
}>

export interface PaletteCommand {
  /** Stable key, unique across the list. */
  id: string
  /** Section heading the row groups under. */
  group: string
  label: string
  /** Dim trailing text: a keyboard hint, or the value the command would set. */
  hint?: string
  /** Folded into the fuzzy match but never shown — synonyms and aliases. */
  keywords?: string
  icon: IconType
  /** Present (true or false) renders a check gutter, as the View menu does. */
  checked?: boolean
  run: () => void
  /** Keep the palette open after running — the rows that switch its mode. */
  keepOpen?: boolean
}

/** The pane a pane-scoped command acts on: the one the user last worked in. */
function currentPane(s: Store, worktree: Worktree | undefined): Pane | undefined {
  if (!worktree) return undefined
  const id = activePaneId(s, worktree.id)
  return worktree.panes.find((p) => p.id === id) ?? worktree.panes[0]
}

/** That pane's visible tab. */
function currentTab(pane: Pane | undefined): Tab | undefined {
  if (!pane) return undefined
  return pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0]
}

/** Icon for a tab type an opener creates. */
const TAB_ICONS: Record<TabType, IconType> = {
  terminal: Terminal,
  browser: Globe,
  file: FileText,
  agent: SquareTerminal,
  search: TextSearch,
  artifact: AppWindow,
  wizard: WandSparkles
}

export interface BuildContext {
  /** Seed the palette's own query — how the "search for…" rows switch mode. */
  setQuery: (query: string) => void
}

/**
 * Build the command list from the current store snapshot. Reads state directly
 * rather than taking it as arguments: the list spans a dozen slices of the
 * store, and threading each one through would be noise around the part that
 * matters, which is the commands themselves.
 */
export function buildCommands(ctx: BuildContext): PaletteCommand[] {
  const s = useStore.getState()
  const worktree = s.worktrees.find((w) => w.id === s.activeWorktreeId)
  const repo = s.repos.find((p) => p.id === s.activeRepoId)
  const pane = currentPane(s, worktree)
  const tab = currentTab(pane)
  const agents: AgentConfig[] = settingOf(s.settings, 'agents')
  const servers = worktree ? (s.devServers[worktree.id] ?? []) : []
  const openAction = settingOf(s.settings, 'defaultOpenAction')
  const wid = worktree?.id

  const out: PaletteCommand[] = []
  const add = (c: PaletteCommand): void => {
    out.push(c)
  }

  /* ---- Search modes ---------------------------------------------------- */
  add({
    id: 'search.files',
    group: 'Search',
    label: 'Go to File…',
    hint: 'type a name',
    keywords: 'open find quick',
    icon: Search,
    keepOpen: true,
    run: () => ctx.setQuery('')
  })
  add({
    id: 'search.content',
    group: 'Search',
    label: 'Search in Files…',
    hint: '/',
    keywords: 'grep text content find in files full text',
    icon: TextSearch,
    keepOpen: true,
    run: () => ctx.setQuery('/')
  })
  add({
    id: 'search.worktrees',
    group: 'Search',
    label: 'Go to Worktree…',
    hint: '@',
    keywords: 'switch repo jump',
    icon: GitBranch,
    keepOpen: true,
    run: () => ctx.setQuery('@')
  })
  add({
    id: 'search.tasks',
    group: 'Search',
    label: 'Go to Task…',
    hint: '#',
    keywords: 'issue board find',
    icon: Hash,
    keepOpen: true,
    run: () => ctx.setQuery('#')
  })

  /* ---- Tabs ------------------------------------------------------------ */
  if (wid) {
    const opener = (id: string, label: string, type: TabType, config?: Record<string, unknown>): void =>
      add({
        id,
        group: 'Tabs',
        label,
        keywords: 'new open create tab',
        icon: TAB_ICONS[type],
        run: () => fireAndForget(openTab(wid, type, config))
      })
    opener('tab.terminal', 'New Terminal', 'terminal')
    for (const agent of agents) {
      opener(`tab.agent.${agent.id}`, `New ${agent.name} Session`, 'agent', { agentId: agent.id })
    }
    add({
      id: 'tab.resume',
      group: 'Tabs',
      label: 'Resume Session…',
      keywords: 'reopen closed chat agent claude history conversation restore',
      icon: History,
      run: () => openResumePicker(wid)
    })
    add({
      id: 'tab.reopenClosed',
      group: 'Tabs',
      label: 'Reopen Closed Chat',
      keywords: 'undo close restore last agent ctrl+shift+t',
      icon: History,
      run: () => void reopenLastClosedChat()
    })
    opener('tab.browser', 'New Browser', 'browser')
    opener('tab.search', 'New Search', 'search')

    for (const url of servers) {
      add({
        id: `tab.server.${url}`,
        group: 'Tabs',
        label: `Open Dev Server ${url}`,
        keywords: 'localhost preview browser',
        icon: Globe,
        run: () => fireAndForget(openTab(wid, 'browser', { url }))
      })
    }

    // The active agent tab's other view, on the same session. If the agent is
    // mid-turn, the pane asks before interrupting (see chat/viewSwitch).
    if (tab?.type === 'agent') {
      const toChat = agentViewOf(tab) === 'terminal'
      add({
        id: 'tab.agentView',
        group: 'Tabs',
        label: toChat ? 'Switch to Chat View' : 'Switch to Terminal View',
        keywords: 'agent conversation chat terminal tui toggle view',
        icon: toChat ? MessagesSquare : SquareTerminal,
        run: () => fireAndForget(switchAgentView(tab.id, toChat ? 'chat' : 'terminal'))
      })
    }

    if (tab) {
      add({
        id: 'tab.close',
        group: 'Tabs',
        label: 'Close Active Tab',
        icon: X,
        // A file with unsaved edits asks save / discard / cancel first, and an agent with
        // delegated agents still open asks what becomes of them, as on the tab strip.
        run: () =>
          closeUnsavedFirst([tab], (rest) => {
            if (closeChildrenFirst(rest, (children) => closeTabsAsked(rest, children))) return
            rest.forEach((t) => fireAndForget(window.orbital.closeTab(t.id)))
          })
      })
    }
  }

  /* ---- Panes ----------------------------------------------------------- */
  if (wid && pane) {
    add({
      id: 'pane.splitRight',
      group: 'Panes',
      label: 'Split Pane Across',
      keywords: 'vertical right side by side',
      icon: SplitSquareHorizontal,
      run: () => fireAndForget(window.orbital.splitPane(wid, pane.id, 'row', 'after'))
    })
    add({
      id: 'pane.splitDown',
      group: 'Panes',
      label: 'Split Pane Below',
      keywords: 'horizontal bottom stack',
      icon: SplitSquareVertical,
      run: () => fireAndForget(window.orbital.splitPane(wid, pane.id, 'column', 'after'))
    })
    if ((worktree?.panes.length ?? 0) > 1) {
      add({
        id: 'pane.close',
        group: 'Panes',
        label: 'Close Pane',
        icon: Columns2,
        // The pane's tabs go with it, so unsaved files ask first, then agents with delegated agents still open.
        run: () =>
          closeUnsavedFirst(pane.tabs, (rest) => {
            if (closeChildrenFirst(rest, (children) => fireAndForget(closePaneAsked(wid, pane.id, rest, children)))) return
            fireAndForget(window.orbital.closePane(wid, pane.id))
          })
      })
    }
  }

  /* ---- Git ------------------------------------------------------------- */
  // A project's folder session is not a git checkout.
  if (wid && worktree?.kind !== 'folder') {
    const git = (id: string, label: string, keywords: string, icon: IconType, call: () => Promise<void>): void =>
      add({ id, group: 'Git', label, keywords, icon, run: () => fireAndForget(call()) })
    git('git.stageAll', 'Stage All Changes', 'add index', Plus, () => window.orbital.gitStageAll(wid))
    git('git.unstageAll', 'Unstage All Changes', 'reset index', Minus, () => window.orbital.gitUnstageAll(wid))
    git('git.push', 'Push', 'upload remote origin', ArrowUpFromLine, () => window.orbital.gitPush(wid))
    git('git.pull', 'Pull', 'download remote origin', ArrowDownToLine, () => window.orbital.gitPull(wid))
    git('git.fetch', 'Fetch', 'remote origin refresh', RefreshCw, () => window.orbital.gitFetch(wid))
    add({
      id: 'git.history',
      group: 'Git',
      label: 'Commit History…',
      keywords: 'log commits graph',
      icon: GitCommitHorizontal,
      run: () => s.openModal('commitHistory')
    })
  }

  /* ---- Worktree -------------------------------------------------------- */
  if (wid) {
    add({
      id: 'worktree.explorer',
      group: 'Worktree',
      label: `Open in ${fileManagerName}`,
      keywords: 'reveal folder explorer finder',
      icon: FolderOpen,
      run: () => fireAndForget(window.orbital.openPath(wid, ''))
    })
    add({
      id: 'worktree.terminal',
      group: 'Worktree',
      label: 'Open in External Terminal',
      keywords: 'shell powershell windows terminal iterm console',
      icon: SquareTerminal,
      run: () => fireAndForget(window.orbital.openInTerminal(wid, ''))
    })
    if (worktree?.kind !== 'folder') {
      add({
        id: 'worktree.syncEnv',
        group: 'Worktree',
        label: 'Sync Environment Files',
        keywords: 'env copy dotenv',
        icon: RotateCcw,
        run: () => fireAndForget(window.orbital.syncWorktreeEnv(wid))
      })
    }
    add({
      id: 'worktree.clearStatus',
      group: 'Worktree',
      label: 'Clear Worktree Status',
      keywords: 'idle reset attention alert',
      icon: Trash2,
      run: () => fireAndForget(window.orbital.clearWorktreeStatus(wid))
    })
  }
  if (repo) {
    add({
      id: 'worktree.new',
      group: 'Worktree',
      label: 'New Worktree…',
      keywords: 'branch create checkout',
      icon: GitBranch,
      run: () => s.openModal('newWorktree', { repo })
    })
  }

  /* ---- Project ------------------------------------------------------- */
  add({
    id: 'project.new',
    group: 'Project',
    label: 'New Project…',
    keywords: 'create group repos root folder home',
    icon: Layers,
    run: () =>
      fireAndForget(
        window.orbital.createProject().then((created) => {
          if (!created) return
          useStore.getState().setActiveProject(created.id)
          useStore.getState().setRenamingProject(created.id)
        })
      )
  })
  // The active project, when it is a group rather than a plain repo row.
  const project = s.projects.find((p) => p.id === s.activeProjectId)
  const group = project && !(project.homeRepoId === null && project.repoIds.length === 1) ? project : undefined
  if (group) {
    if (worktree?.projectId !== group.id || (worktree.kind !== 'folder' && worktree.repoId !== group.homeRepoId)) {
      add({
        id: 'project.session',
        group: 'Project',
        label: `Open Project Session: ${group.name}`,
        keywords: 'project home folder session',
        icon: Layers,
        run: () => s.setActiveProject(group.id)
      })
    }
    add({
      id: 'project.addRepo',
      group: 'Project',
      label: `Add Repo to ${group.name}…`,
      keywords: 'add repo to project member clone',
      icon: ListPlus,
      run: () => s.openModal('addRepo', { projectId: group.id })
    })
    for (const rid of group.repoIds) {
      if (rid === group.homeRepoId) continue
      const member = s.repos.find((r) => r.id === rid)
      if (!member) continue
      add({
        id: `project.home.${rid}`,
        group: 'Project',
        label: `Set Home Repo: ${member.name}`,
        keywords: 'set home repo project steering agents',
        icon: House,
        run: () => fireAndForget(window.orbital.setProjectHome(group.id, rid))
      })
    }
    if (group.homeRepoId) {
      add({
        id: 'project.home.clear',
        group: 'Project',
        label: 'Clear Home Repo',
        keywords: 'set home repo project folder session',
        icon: House,
        run: () => fireAndForget(window.orbital.setProjectHome(group.id, null))
      })
    }
  }
  // Add the active repo to another project (the rail's "Move to Project").
  if (repo) {
    for (const other of s.projects) {
      if (other.id === repo.projectId) continue
      if (other.homeRepoId === null && other.repoIds.length === 1) continue
      add({
        id: `project.join.${other.id}`,
        group: 'Project',
        label: `Add ${repo.name} to Project ${other.name}`,
        keywords: 'add repo to project move group',
        icon: Layers,
        run: () => fireAndForget(window.orbital.addRepoToProject(other.id, repo.id, null))
      })
    }
  }

  /* ---- Repo & workspace --------------------------------------------- */
  add({
    id: 'repo.add',
    group: 'Repo',
    label: 'Add Repo…',
    keywords: 'repo clone folder open',
    icon: FolderPlus,
    run: () => s.openModal('addRepo')
  })
  if (repo) {
    add({
      id: 'repo.explorer',
      group: 'Repo',
      label: `Open Repo in ${fileManagerName}`,
      keywords: 'reveal folder repo',
      icon: FolderOpen,
      run: () => fireAndForget(window.orbital.openRepoPath(repo.id))
    })
    add({
      id: 'repo.terminal',
      group: 'Repo',
      label: 'Open Repo in External Terminal',
      keywords: 'shell repo',
      icon: SquareTerminal,
      run: () => fireAndForget(window.orbital.openRepoInTerminal(repo.id))
    })
  }
  add({
    id: 'workspace.manage',
    group: 'Repo',
    label: 'Workspaces…',
    keywords: 'switch import export',
    icon: Boxes,
    run: () => s.openModal('workspaces')
  })

  /* ---- Tasks ----------------------------------------------------------- */
  add({
    id: 'task.board',
    group: 'Tasks',
    label: 'Task Board…',
    keywords: 'board kanban all tasks',
    icon: KanbanSquare,
    run: () => s.openModal('board')
  })
  const taskProjectId = s.activeProjectId
  if (taskProjectId && s.projects.some((p) => p.id === taskProjectId)) {
    add({
      id: 'task.new',
      group: 'Tasks',
      label: 'New Task…',
      keywords: 'create add todo',
      icon: ListPlus,
      // Created first, then opened for editing: the task modal edits an
      // existing task (it has no create mode), and a task row that exists is
      // also what the board and the CLI can already see.
      run: () =>
        fireAndForget(
          // Filed where quick capture would file it.
          window.orbital
            .createTask(taskProjectId, 'New task', captureRepoId(s))
            .then((task) => s.openModal('editTask', { task }))
        )
    })
  }

  /* ---- View ------------------------------------------------------------ */
  // The side panel's tabs: expand the panel if it is tucked away, and bring the
  // tab forward in whichever group holds it.
  for (const [id, label, icon] of [
    ['files', 'Files', FolderTree],
    ['git', 'Git', GitBranch],
    ['tasks', 'Tasks', ListChecks]
  ] as const) {
    add({
      id: `view.panel.${id}`,
      group: 'View',
      label: `Show ${label}`,
      keywords: 'side panel right sidebar tab focus',
      icon,
      run: () => showPanel(id)
    })
  }
  add({
    id: 'view.settings',
    group: 'View',
    label: 'Settings…',
    keywords: 'preferences options config',
    icon: SettingsIcon,
    run: () => s.openModal('settings')
  })
  add({
    id: 'view.zoomIn',
    group: 'View',
    label: 'Zoom In',
    hint: 'Ctrl +',
    icon: ZoomIn,
    run: () => window.orbital.zoomIn()
  })
  add({
    id: 'view.zoomOut',
    group: 'View',
    label: 'Zoom Out',
    hint: 'Ctrl −',
    icon: ZoomOut,
    run: () => window.orbital.zoomOut()
  })
  add({
    id: 'view.zoomReset',
    group: 'View',
    label: 'Reset Zoom',
    hint: `${Math.round(s.zoomFactor * 100)}%`,
    icon: LayoutGrid,
    run: () => window.orbital.zoomReset()
  })
  // Every theme gets its own command. The palette is a search box, so twenty
  // rows cost nothing to someone who types "drac" and everything to someone who
  // would otherwise have to remember the theme lives three modals deep.
  const themeModes: ThemeMode[] = ['system', ...THEMES.map((t) => t.id)]
  for (const mode of themeModes) {
    const spec = mode === 'system' ? null : THEMES.find((t) => t.id === mode)
    add({
      id: `view.theme.${mode}`,
      group: 'View',
      label: `Theme: ${themeModeLabel(mode)}`,
      keywords: `appearance colour color ${spec ? spec.appearance : 'dark light os'}`,
      icon: Sun,
      // System names the half of the pair it would pick, so the row is not a
      // blind choice; which half is a question for the OS, not the settings.
      hint: spec ? undefined : themeModeLabel(systemThemeId()),
      checked: settingOf(s.settings, 'theme') === mode,
      run: () => setThemeMode(mode)
    })
  }
  add({
    id: 'view.ligatures',
    group: 'View',
    label: 'Code Ligatures',
    keywords: 'font glyph jetbrains mono arrow appearance',
    icon: Sun,
    checked: settingOf(s.settings, 'fontLigatures'),
    run: () => setFontLigatures(!settingOf(s.settings, 'fontLigatures'))
  })
  for (const action of OPEN_ACTIONS) {
    add({
      id: `view.openAction.${action.value}`,
      group: 'View',
      label: `Open Tabs In: ${action.label}`,
      keywords: 'default open action pane placement split',
      icon: CornerDownLeft,
      checked: openAction === action.value,
      run: () => saveSetting('defaultOpenAction', action.value)
    })
  }
  add({
    id: 'view.reload',
    group: 'View',
    label: 'Reload Window',
    hint: 'Ctrl Shift R',
    keywords: 'refresh restart',
    icon: RefreshCw,
    run: () => window.location.reload()
  })
  add({
    id: 'view.devtools',
    group: 'View',
    label: 'Toggle Developer Tools',
    keywords: 'inspect console debug',
    icon: History,
    run: () => window.orbital.toggleDevTools()
  })

  /* ---- Edit ------------------------------------------------------------ */
  // These act on whatever had focus before the palette opened, which the
  // palette restores on close — see CommandPalette's focus handling.
  add({ id: 'edit.copy', group: 'Edit', label: 'Copy', icon: FileText, run: editCopy })
  add({ id: 'edit.paste', group: 'Edit', label: 'Paste', icon: FileText, run: editPaste })
  add({ id: 'edit.selectAll', group: 'Edit', label: 'Select All', icon: FileText, run: editSelectAll })

  /* ---- Help ------------------------------------------------------------ */
  add({
    id: 'help.updates',
    group: 'Help',
    label: 'Check for Updates…',
    keywords: 'version upgrade',
    icon: Download,
    run: () => {
      fireAndForget(window.orbital.checkForUpdates())
      s.openModal('about')
    }
  })
  add({
    id: 'help.logs',
    group: 'Help',
    label: 'Open Log Folder',
    keywords: 'debug diagnostics',
    icon: FolderOpen,
    run: () => fireAndForget(window.orbital.openLogFolder())
  })
  add({
    id: 'help.about',
    group: 'Help',
    label: 'About Orbital',
    keywords: 'version',
    icon: Info,
    run: () => s.openModal('about')
  })

  return out
}
