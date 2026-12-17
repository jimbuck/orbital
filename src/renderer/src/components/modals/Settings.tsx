import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import {
  Bell,
  Bot,
  ChevronRight,
  GitBranch,
  Map as MapIcon,
  Network,
  Palette,
  Plus,
  Search,
  ShieldCheck,
  ShieldQuestion,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon
} from 'lucide-react'
import { useStore, activeRepo } from '@renderer/store'
import type { AgentConfig, AgentPermissionDefault, OpenAction, Settings as SettingsModel, SettingsPatch } from '@shared/types'
import type { AgentView } from '@shared/chat'
import ThemePicker from '../ThemePicker'
import { setFontLigatures, useFontLigatures } from '@renderer/lib/theme'
import { settingOf } from '@renderer/lib/settings'
import { WORKTREE_BRANCH_PREFIX_MAX, cleanBranchPrefix, prefixedBranch } from '@shared/worktree-branch'
import { previewAccentColor, setAccentColor, useAccentColor } from '@renderer/lib/accent'
import { shortcutLabel, isWindows } from '@renderer/lib/platform'
import { AccentPicker } from '../AccentPicker'
import { SegmentedControl } from '../SegmentedControl'
import { ClaudeIcon, CodexIcon, type BrandIconProps } from '../icons'
import {
  OPEN_ACTIONS,
  SUPPORTED_AGENTS,
  defaultAgentConfigs,
  findAgentConfig,
  formatArgsString,
  nextAgentId,
  nextAgentName,
  normalizeAgentConfigs,
  parseArgsString,
  providerLabel
} from '@shared/types'
import { primaryBtn, ghostBtn } from './ModalRoot'
import { AgentChatPanel } from './ChatSettings'
import { InstallPanel, PROVIDER_INSTALLS, ProfileDirNote } from './settings/installs'
import {
  Block,
  ChoiceCards,
  FOCUS,
  Hl,
  Page,
  Row,
  SearchProvider,
  Section,
  SelectControl,
  Toggle,
  textControl
} from './settings/kit'

export { Toggle } from './settings/kit'

/**
 * Settings: one window, a page per area, and a search across all of them.
 *
 * Every field except the look (theme, accent, ligatures, which apply on click)
 * is a working copy: committed together on Save, dropped on Cancel. All pages
 * stay mounted, so switching pages or searching never loses a half-typed edit.
 */

/** Common shells for this OS, offered in the default-shell picker. */
const SHELL_OPTIONS = isWindows
  ? ['pwsh.exe', 'powershell.exe', 'cmd.exe', 'wsl.exe', 'bash.exe', 'git-bash.exe']
  : ['/bin/zsh', '/bin/bash', '/bin/sh', 'fish', 'pwsh']

const envChip =
  'inline-flex items-center gap-2 rounded-[7px] bg-accent/10 border border-accent/25 pl-[11px] pr-[9px] py-[5px] font-mono text-[11.5px] text-blue'
const dashedChip =
  'inline-flex items-center gap-1 rounded-[7px] border border-dashed border-line-2 bg-bg px-[11px] py-[5px] text-[11.5px] text-faint hover:text-text-3'

/** The permission modes a new chat can start in, as the chat header names them. */
const PERMISSION_DEFAULTS: { value: AgentPermissionDefault; label: string; description: string; icon: ReactNode }[] = [
  {
    value: 'default',
    label: 'Ask first',
    description: 'Asks before it edits a file or runs a command.',
    icon: <ShieldQuestion size={15} strokeWidth={1.5} />
  },
  {
    value: 'acceptEdits',
    label: 'Accept edits',
    description: 'Edits files without asking. Still asks before commands.',
    icon: <ShieldCheck size={15} strokeWidth={1.5} />
  },
  {
    value: 'plan',
    label: 'Plan only',
    description: 'Reads and proposes a plan. Changes nothing until you approve it.',
    icon: <MapIcon size={15} strokeWidth={1.5} />
  },
  {
    value: 'auto',
    label: 'Auto',
    description: 'Approves safe actions and blocks risky ones. Asks only when it can’t tell.',
    icon: <Sparkles size={15} strokeWidth={1.5} />
  }
]

const VIEW_OPTIONS = [
  { value: 'chat' as AgentView, label: 'Chat' },
  { value: 'terminal' as AgentView, label: 'Terminal' }
]

const CHILD_MODES: { value: SettingsModel['delegation']['childPermissionMode']; label: string }[] = [
  { value: 'auto', label: 'Auto (Codex: Accept edits)' },
  { value: 'acceptEdits', label: 'Accept edits' },
  { value: 'default', label: 'Ask first' }
]

const DELEGATION_LIMITS: { key: Exclude<keyof SettingsModel['delegation'], 'childPermissionMode'>; title: string; description: string }[] = [
  { key: 'maxDepth', title: 'Deepest tree', description: 'How many levels of agents may delegate. 1 means children may not delegate themselves.' },
  { key: 'maxChildrenPerRoot', title: 'Open children per tree', description: 'Agents one conversation’s tree may have working at once.' },
  { key: 'maxWakesPerDelegation', title: 'Wakes per child', description: 'Times one child’s reports may start a parent turn on their own.' },
  { key: 'maxWakesPerRoot', title: 'Wakes per tree', description: 'Times a whole tree may wake its agents before it waits for you.' }
]

const PROVIDER_ICON: Record<string, ComponentType<BrandIconProps>> = { claude: ClaudeIcon, codex: CodexIcon }

function ProviderGlyph({ provider, size = 14 }: { provider: string; size?: number }): JSX.Element {
  const Icon = PROVIDER_ICON[provider]
  return Icon ? <Icon size={size} /> : <Bot size={size} strokeWidth={1.5} />
}

type StaticPage = 'general' | 'appearance' | 'agents' | 'delegation' | 'terminal' | 'git' | 'notifications' | 'advanced'
/** A static page, or one agent profile's. */
export type SettingsPageId = StaticPage | `profile:${string}`

const PAGES: { id: StaticPage; label: string; Icon: LucideIcon }[] = [
  { id: 'general', label: 'General', Icon: SlidersHorizontal },
  { id: 'appearance', label: 'Appearance', Icon: Palette },
  { id: 'agents', label: 'Agents', Icon: Bot },
  { id: 'delegation', label: 'Delegation', Icon: Network },
  { id: 'terminal', label: 'Terminal', Icon: SquareTerminal },
  { id: 'git', label: 'Git & Worktrees', Icon: GitBranch },
  { id: 'notifications', label: 'Notifications', Icon: Bell },
  { id: 'advanced', label: 'Advanced', Icon: Wrench }
]

/**
 * Reduce the modal's form values to just the ones that differ from `seeded`,
 * so Save writes a patch of what the user actually touched.
 *
 * `seeded` is the snapshot the working copies were initialised from — pointedly
 * NOT the live store. The working copies are seeded when the modal opens and
 * never resync, while the store behind them is replaced by every state
 * broadcast, and some of those carry a setting changed elsewhere meanwhile (the
 * View menu, the palette, an agent through the CLI). Diffing against the live
 * store would report "the user changed this" for a field someone else changed,
 * and Save would hand it back to this modal's opening snapshot. Diffed against
 * the seed, an untouched field is never in the patch, while a field the user
 * edited still goes out and wins (last writer, which is what typing into a
 * form means).
 *
 * Values are compared as JSON so nested ones match by content. A key missing
 * from the seed is compared as its default, which is what the form showed.
 */
function changedOnly(edited: SettingsPatch, seeded: SettingsModel | null): SettingsPatch {
  // Nothing loaded to diff against — send the form as-is rather than nothing.
  if (!seeded) return edited
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(edited) as (keyof SettingsModel)[]) {
    if (JSON.stringify(edited[key]) !== JSON.stringify(settingOf(seeded, key))) patch[key] = edited[key]
  }
  return patch as SettingsPatch
}

export default function Settings(): React.JSX.Element {
  const repo = useStore(activeRepo)
  const settings = useStore((s) => s.settings)
  const workspace = useStore((s) => s.workspace)
  const closeModal = useStore((s) => s.closeModal)
  const modalData = useStore((s) => s.modalStack.find((m) => m.type === 'settings')?.data) as { page?: SettingsPageId } | null

  // The settings snapshot the working copies below were seeded from; Save
  // diffs against it (see changedOnly). Replaced only while still null.
  const seededRef = useRef<SettingsModel | null>(settings)
  if (seededRef.current === null && settings !== null) seededRef.current = settings

  const [page, setPage] = useState<SettingsPageId>(() => modalData?.page ?? 'general')
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  const searchRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  // Editable working copies seeded from the current store state.
  const [workspaceName, setWorkspaceName] = useState(() => workspace?.name ?? '')
  const [patterns, setPatterns] = useState<string[]>(() => settingOf(settings, 'envSyncPatterns'))
  const [defaultShell, setDefaultShell] = useState(() => settingOf(settings, 'defaultShell'))
  const [externalEditor, setExternalEditor] = useState(() => settingOf(settings, 'externalEditor'))
  const [branchPrefix, setBranchPrefix] = useState(() => settingOf(settings, 'worktreeBranchPrefix'))
  const [alerts, setAlerts] = useState<SettingsModel['alerts']>(() => settingOf(settings, 'alerts'))
  const [periodicFetch, setPeriodicFetch] = useState(() => settingOf(settings, 'periodicFetch'))
  const [defaultOpenAction, setDefaultOpenAction] = useState<OpenAction>(() => settingOf(settings, 'defaultOpenAction'))
  const [debugLogging, setDebugLogging] = useState(() => settingOf(settings, 'debugLogging'))
  const [agentDefaultView, setAgentDefaultView] = useState(() => settingOf(settings, 'agentDefaultView'))
  const [permissionDefault, setPermissionDefault] = useState(() => settingOf(settings, 'agentPermissionMode'))
  const [delegation, setDelegation] = useState(() => settingOf(settings, 'delegation'))
  // The limits edit as text, so a field can be emptied on the way to a new number.
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(DELEGATION_LIMITS.map((l) => [l.key, String(settingOf(settings, 'delegation')[l.key])]))
  )
  const [idleCompact, setIdleCompact] = useState(() => settingOf(settings, 'idleCompact'))
  // In thousands of tokens, as text for the same reason as the limits.
  const [idleCompactDraft, setIdleCompactDraft] = useState(() => String(settingOf(settings, 'idleCompact').minTokens / 1000))
  // The look applies on click, so it is read live rather than held as a copy:
  // a Save that wrote the opening snapshot back could only undo a later change.
  const fontLigatures = useFontLigatures()
  const themeHintId = useId()
  const accentColor = useAccentColor()
  const accentHintId = useId()
  // The workspace's agent profiles. Existing installs lack the key -> default lineup.
  const [agents, setAgents] = useState<AgentConfig[]>(() => settings?.agents ?? defaultAgentConfigs())
  // Extra-CLI-args fields edit as raw text per profile; parsed into argv on save.
  const [argsDrafts, setArgsDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries((settings?.agents ?? []).map((a) => [a.id, formatArgsString(a.args ?? [])]))
  )
  // The in-progress "KEY=value" env-var input per profile.
  const [envDrafts, setEnvDrafts] = useState<Record<string, string>>({})
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Per-repo agent config. The fallback is the first CONFIGURED profile, never
  // a hard-coded id: a workspace that dropped Claude would otherwise show (and
  // save) a default pointing at nothing.
  const [agentId, setAgentId] = useState(() => {
    const configured = settings?.agents ?? defaultAgentConfigs()
    return findAgentConfig(configured, repo?.defaultAgentId)?.id ?? configured[0]?.id ?? 'claude'
  })
  const [agentExecPath, setAgentExecPath] = useState(() => repo?.agentExecPath ?? '')

  const shellOptions = SHELL_OPTIONS.includes(defaultShell) ? SHELL_OPTIONS : [defaultShell, ...SHELL_OPTIONS]

  // A profile page whose profile was removed falls back to the list.
  const activePage: SettingsPageId =
    page.startsWith('profile:') && !agents.some((a) => `profile:${a.id}` === page) ? 'agents' : page

  const updateAgent = (id: string, patch: Partial<AgentConfig>): void =>
    setAgents((cur) => cur.map((a) => (a.id === id ? { ...a, ...patch } : a)))

  /** Add a profile for `provider`, named and keyed so it collides with nothing, and open it. */
  const addAgent = (provider: string): void => {
    const id = nextAgentId(
      provider,
      agents.map((a) => a.id)
    )
    const name = nextAgentName(
      provider,
      agents.map((a) => a.name)
    )
    setAgents([...agents, { id, name, provider }])
    setQuery('')
    setPage(`profile:${id}`)
  }

  // Never empty the list: the new-tab menus need at least one agent.
  const removeAgent = (id: string): void => {
    if (agents.length <= 1) return
    const next = agents.filter((a) => a.id !== id)
    setAgents(next)
    // The repo's default cannot point at a profile that no longer exists.
    if (id === agentId) setAgentId(next[0].id)
    setPage('agents')
  }

  const commitEnvDraft = (id: string): void => {
    const text = envDrafts[id] ?? ''
    const eq = text.indexOf('=')
    const key = (eq === -1 ? text : text.slice(0, eq)).trim()
    const value = eq === -1 ? '' : text.slice(eq + 1).trim()
    setEnvDrafts((cur) => ({ ...cur, [id]: '' }))
    if (!key) return
    setAgents((cur) => cur.map((a) => (a.id === id ? { ...a, env: { ...a.env, [key]: value } } : a)))
  }

  const removeEnvVar = (id: string, key: string): void =>
    setAgents((cur) =>
      cur.map((a) => {
        if (a.id !== id || !a.env) return a
        const env = { ...a.env }
        delete env[key]
        return { ...a, env }
      })
    )

  const commitDraft = (): void => {
    const value = draft.trim()
    setPatterns((cur) => (value && !cur.includes(value) ? [...cur, value] : cur))
    setDraft('')
    setAdding(false)
  }

  /** The limits as numbers: a field left empty or invalid keeps its value. */
  const delegationOut = useMemo(() => {
    const out = { ...delegation }
    for (const { key } of DELEGATION_LIMITS) {
      const n = Number(limitDrafts[key])
      if (Number.isInteger(n) && n > 0) out[key] = n
    }
    return out
  }, [delegation, limitDrafts])

  /** The threshold back in tokens: a field left empty or invalid keeps its value. */
  const idleCompactOut = useMemo(() => {
    const k = Number(idleCompactDraft)
    return Number.isFinite(k) && k > 0 ? { ...idleCompact, minTokens: Math.round(k * 1000) } : idleCompact
  }, [idleCompact, idleCompactDraft])

  const cleanedAgents = useMemo(
    () =>
      normalizeAgentConfigs(
        agents.map((a) => ({ ...a, args: parseArgsString(argsDrafts[a.id] ?? formatArgsString(a.args ?? [])) }))
      ) ?? [],
    [agents, argsDrafts]
  )

  // `theme` and the accent are deliberately absent: they persist the moment
  // they are picked, so including them would only let Save write a stale
  // value back over a later View-menu change.
  const edited: SettingsPatch = {
    defaultShell,
    alerts,
    envSyncPatterns: patterns,
    periodicFetch,
    debugLogging,
    defaultOpenAction,
    externalEditor: externalEditor.trim(),
    worktreeBranchPrefix: cleanBranchPrefix(branchPrefix),
    agentDefaultView,
    agentPermissionMode: permissionDefault,
    delegation: delegationOut,
    idleCompact: idleCompactOut,
    agents: cleanedAgents
  }
  const patch = changedOnly(edited, seededRef.current)
  const repoChanged =
    !!repo &&
    (agentId !== (findAgentConfig(settings?.agents ?? defaultAgentConfigs(), repo.defaultAgentId)?.id ?? agentId) ||
      agentExecPath.trim() !== (repo.agentExecPath ?? ''))
  const nameChanged = !!workspace && workspaceName.trim() !== '' && workspaceName.trim() !== workspace.name
  const unsaved = Object.keys(patch).length > 0 || repoChanged || nameChanged

  const save = async (): Promise<void> => {
    setSaving(true)
    setSaveError(null)
    try {
      const wsName = workspaceName.trim()
      if (workspace && wsName && wsName !== workspace.name) {
        await window.orbital.renameWorkspace(workspace.id, wsName)
      }
      if (repo) {
        await window.orbital.setRepoAgent(repo.id, { defaultAgentId: agentId, agentExecPath: agentExecPath.trim() })
      }
      await window.orbital.setSettings(patch)
      closeModal()
    } catch (e) {
      // Every await above can reject (the settings write takes SQLite's write
      // lock, shared by every workspace window). Keep the modal open with the
      // edits intact, they are the only copy, and say so.
      setSaveError(`Couldn't save settings — ${e instanceof Error ? e.message : 'the write failed'}`)
    } finally {
      setSaving(false)
    }
  }

  // How many settings each page has that match the search, read from what
  // rendered, so the nav can say where the results are.
  const [counts, setCounts] = useState<Record<string, number>>({})
  useLayoutEffect(() => {
    if (!searching || !contentRef.current) {
      setCounts({})
      return
    }
    const next: Record<string, number> = {}
    contentRef.current.querySelectorAll<HTMLElement>('[data-settings-page]').forEach((el) => {
      next[el.dataset.settingsPage!] = el.querySelectorAll('[data-setting-match]').length
    })
    setCounts(next)
  }, [query, searching, agents])
  const total = Object.values(counts).reduce((a, b) => a + b, 0)

  // Ctrl+F (Cmd+F) finds a setting, as it finds text everywhere else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A new page starts at its top.
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
  }, [activePage, searching])

  const go = (id: SettingsPageId): void => {
    setQuery('')
    setPage(id)
  }

  const navItem = (id: SettingsPageId, label: ReactNode, icon: ReactNode, indent = false): JSX.Element => {
    const selected = !searching && activePage === id
    const count = counts[id] ?? 0
    const dim = searching && count === 0
    return (
      <button
        key={id}
        type="button"
        role="tab"
        id={`settings-tab-${id}`}
        aria-selected={selected}
        aria-controls={`settings-page-${id}`}
        onClick={() => go(id)}
        className={`group flex w-full items-center gap-2.5 rounded-btn py-[7px] pr-2.5 text-left text-[12.5px] transition-colors ${FOCUS} ${
          indent ? 'pl-[30px]' : 'pl-2.5'
        } ${
          selected
            ? 'bg-accent/[0.12] font-semibold text-text'
            : dim
              ? 'text-faint hover:bg-hover'
              : 'text-text-3 hover:bg-hover hover:text-text-2'
        }`}
      >
        <span className={`flex-none ${selected ? 'text-accent' : 'text-muted'}`}>{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {searching && count > 0 && (
          <span className="flex-none rounded-chip bg-accent/15 px-1.5 text-[10.5px] font-bold text-accent">{count}</span>
        )}
      </button>
    )
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      style={{ width: 'min(1100px, 94vw)', height: 'min(780px, 90vh)', animation: 'panelIn .16s ease-out' }}
      className="flex overflow-hidden rounded-modal border border-line-strong bg-panel elev-modal"
    >
      {/* Sidebar: search, then a tab per page. */}
      <nav className="flex w-[232px] flex-none flex-col border-r border-soft bg-panel-2/60">
        <div className="px-4 pb-3 pt-4">
          <div className="text-[15px] font-bold text-text">Settings</div>
          <div className="mt-0.5 truncate text-[11.5px] text-dim">
            {workspace?.name ?? 'Workspace'}
            {repo ? ` · ${repo.name}` : ''}
          </div>
        </div>
        <div className="px-3 pb-2">
          <div className="relative">
            <Search size={13} strokeWidth={1.75} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Escape clears a search before it closes the window.
                if (e.key === 'Escape' && query) {
                  e.preventDefault()
                  setQuery('')
                }
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              title={`Search settings (${shortcutLabel('Ctrl+F')})`}
              spellCheck={false}
              autoFocus
              className={`w-full rounded-btn border border-line-2 bg-bg py-[7px] pl-8 pr-7 text-[12.5px] text-text-2 placeholder:text-faint focus:border-accent/40 [&::-webkit-search-cancel-button]:hidden ${FOCUS}`}
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('')
                  searchRef.current?.focus()
                }}
                className={`absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-faint hover:text-text-2 ${FOCUS}`}
              >
                <X size={12} strokeWidth={1.75} />
              </button>
            )}
          </div>
        </div>
        <div role="tablist" aria-orientation="vertical" aria-label="Settings pages" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {PAGES.map(({ id, label, Icon }) => (
            <div key={id}>
              {navItem(id, label, <Icon size={14} strokeWidth={1.6} />)}
              {id === 'agents' &&
                agents.map((a) =>
                  navItem(`profile:${a.id}`, a.name || providerLabel(a.provider), <ProviderGlyph provider={a.provider} size={12} />, true)
                )}
            </div>
          ))}
        </div>
      </nav>

      {/* The page, and the actions that apply to every page. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-none justify-end px-3 pt-3">
          <button
            type="button"
            aria-label="Close"
            onClick={closeModal}
            className={`grid size-7 place-items-center rounded-[7px] text-muted transition-colors hover:bg-hover hover:text-text ${FOCUS}`}
          >
            <X size={14} strokeWidth={1.5} />
          </button>
        </div>
        <div ref={contentRef} className="@container min-h-0 flex-1 overflow-y-auto px-10 pb-10">
          <div className="mx-auto max-w-[760px]">
            {searching && total === 0 && (
              <div className="pt-16 text-center text-[13px] text-dim">
                No settings match <span className="font-semibold text-text-2">&ldquo;{query.trim()}&rdquo;</span>
              </div>
            )}
            <SearchProvider query={query}>
              {/* General */}
              <Page id="general" title="General" description="This workspace, and where things open." active={activePage === 'general'} searching={searching} empty={counts.general === 0}>
                <Section title="Workspace">
                  <Row
                    title="Name"
                    description="Shown in the title bar and the workspace picker."
                    keywords="workspace rename title"
                    labelFor="workspace-name"
                    control={
                      <input
                        id="workspace-name"
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                        placeholder={workspace?.name ?? 'Workspace name'}
                        spellCheck={false}
                        className={`w-[240px] ${textControl}`}
                      />
                    }
                  />
                </Section>
                <Section
                  title="Opening tabs"
                  description="Where a tab opened from outside the pane area lands: the command palette, a file in the git panel, a dev-server link."
                >
                  <Row
                    title="Default open action"
                    description="A single pane is split to make the side you pick. Once split, a side with nothing there falls back to the pane you were in."
                    keywords="split pane right below tab open"
                    control={
                      <SelectControl
                        label="Default open action"
                        value={defaultOpenAction}
                        onChange={setDefaultOpenAction}
                        options={OPEN_ACTIONS}
                      />
                    }
                  />
                  <Row
                    title="External editor"
                    description="The command Open in External Editor runs, like code, cursor or subl. Empty uses VS Code."
                    keywords="vscode cursor sublime editor open"
                    control={
                      <input
                        value={externalEditor}
                        onChange={(e) => setExternalEditor(e.target.value)}
                        placeholder="code"
                        spellCheck={false}
                        aria-label="External editor"
                        className={`w-[200px] font-mono ${textControl}`}
                      />
                    }
                  />
                </Section>
              </Page>

              {/* Appearance */}
              <Page
                id="appearance"
                title="Appearance"
                description="How this workspace's window looks. These apply as you pick them; Cancel doesn't undo them."
                active={activePage === 'appearance'}
                searching={searching}
                empty={counts.appearance === 0}
              >
                <Section title="Theme">
                  <Row
                    title="Color theme"
                    keywords="dark light system dracula colors"
                    stacked
                    control={
                      <div>
                        <ThemePicker describedBy={themeHintId} />
                        <div id={themeHintId} className="mt-2.5 text-[11px] text-dim">
                          Applies immediately — Cancel won&apos;t undo it.
                        </div>
                      </div>
                    }
                  />
                </Section>
                <Section title="Window">
                  <Row
                    title="Accent color"
                    description="Tints this workspace's window so it can be told apart at a glance."
                    keywords="color tint highlight"
                    stacked
                    control={
                      <div>
                        <AccentPicker value={accentColor} onPreview={previewAccentColor} onChange={setAccentColor} describedBy={accentHintId} />
                        <div id={accentHintId} className="mt-2 text-[11px] text-dim">
                          Applies immediately — Cancel won&apos;t undo it.
                        </div>
                      </div>
                    }
                  />
                  <Row
                    title="Code ligatures"
                    description="Draw != and => as one glyph, in the editor and the terminal."
                    keywords="font glyph"
                    control={<Toggle checked={fontLigatures} onChange={setFontLigatures} label="Code ligatures" />}
                  />
                </Section>
              </Page>

              {/* Agents */}
              <Page
                id="agents"
                title="Agents"
                description="How new agent conversations start, and the agent profiles the new-tab menus offer."
                active={activePage === 'agents'}
                searching={searching}
                empty={counts.agents === 0}
              >
                <Section title="New conversations">
                  <Row
                    title="Default permission level"
                    description="The mode a new chat starts in. Change it for one chat from its header; that chat keeps its own choice from then on. Codex has no Plan or Auto, and starts in the nearest mode that asks no less."
                    keywords="permissions mode auto accept edits plan ask approve bypass"
                    stacked
                    control={
                      <ChoiceCards
                        name="permission-default"
                        label="Default permission level"
                        value={permissionDefault}
                        onChange={setPermissionDefault}
                        options={PERMISSION_DEFAULTS}
                      />
                    }
                  />
                  <Row
                    title="New agent tabs open in"
                    description="A profile that can't chat yet opens in the terminal and says why. Either view can be switched per tab."
                    keywords="chat terminal view"
                    control={
                      <SegmentedControl
                        label="Default view for new agent tabs"
                        options={VIEW_OPTIONS}
                        value={agentDefaultView}
                        onChange={setAgentDefaultView}
                      />
                    }
                  />
                </Section>

                <Section title="Idle conversations">
                  <Row
                    title="Compact before the cache expires"
                    description="Claude chats on the 1-hour prompt cache. After the hour, your next message re-caches the whole conversation at twice the input price. When a long chat has been idle for 55 minutes, Orbital compacts it while the cache is still warm, so coming back costs a fraction of that."
                    keywords="compact compaction idle prompt cache tokens cost usage"
                    control={
                      <Toggle
                        checked={idleCompact.enabled}
                        onChange={(enabled) => setIdleCompact((cur) => ({ ...cur, enabled }))}
                        label="Compact idle conversations"
                      />
                    }
                  />
                  <Row
                    title="Only conversations over"
                    description="Thousands of tokens in context. Shorter chats are cheap to come back to, and keep their full detail."
                    keywords="compact compaction idle threshold tokens"
                    control={
                      <span className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          step={10}
                          value={idleCompactDraft}
                          disabled={!idleCompact.enabled}
                          onChange={(e) => setIdleCompactDraft(e.target.value)}
                          aria-label="Idle compaction threshold, in thousands of tokens"
                          className={`w-[90px] text-right font-mono disabled:opacity-50 ${textControl}`}
                        />
                        <span className="text-[11.5px] text-dim">k tokens</span>
                      </span>
                    }
                  />
                </Section>

                {repo && (
                  <Section title={`This repo · ${repo.name}`}>
                    <Row
                      title="Default agent"
                      description="The profile a new agent tab in this repo uses."
                      keywords="repo profile"
                      control={
                        <SelectControl
                          label="Default agent"
                          value={agentId}
                          onChange={setAgentId}
                          options={agents.map((a) => ({ value: a.id, label: a.name }))}
                        />
                      }
                    />
                    <Row
                      title="Executable path"
                      description="Optional, this repo only. Wins over the profile's own path."
                      keywords="exe binary cli path repo"
                      labelFor="agent-exec"
                      stacked
                      control={
                        <input
                          id="agent-exec"
                          value={agentExecPath}
                          onChange={(e) => setAgentExecPath(e.target.value)}
                          placeholder="auto-detect via where / which"
                          spellCheck={false}
                          className={`w-full font-mono ${textControl}`}
                        />
                      }
                    />
                  </Section>
                )}

                <Section
                  title="Profiles"
                  description="Each profile appears in the new-tab menus and launches with its own config directory and tweaks. Keep a personal and a work Claude side by side."
                >
                  {agents.map((a) => {
                    const meta = SUPPORTED_AGENTS.find((s) => s.id === a.provider)
                    return (
                      <Block key={a.id} keywords={`${a.name} ${providerLabel(a.provider)} profile agent`}>
                        <button
                          type="button"
                          onClick={() => go(`profile:${a.id}`)}
                          className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover ${FOCUS}`}
                        >
                          <span className="grid size-8 flex-none place-items-center rounded-btn border border-line-2 bg-panel text-text-2">
                            <ProviderGlyph provider={a.provider} size={15} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] font-semibold text-text-2">
                              <Hl text={a.name || providerLabel(a.provider)} />
                            </span>
                            <span className="block truncate font-mono text-[11px] text-dim">
                              {a.configDir?.trim() || (meta ? `default profile (${meta.defaultConfigDir})` : 'default profile')}
                            </span>
                          </span>
                          <span className="flex-none text-[11px] text-dim">{providerLabel(a.provider)}</span>
                          <ChevronRight size={14} strokeWidth={1.5} className="flex-none text-faint" />
                        </button>
                      </Block>
                    )
                  })}
                  <Block keywords="add profile new agent claude codex">
                    <div className="flex flex-wrap gap-[7px] px-4 py-3">
                      {SUPPORTED_AGENTS.map((a) => (
                        <button key={a.id} type="button" onClick={() => addAgent(a.id)} className={`${dashedChip} ${FOCUS}`}>
                          <Plus size={12} strokeWidth={1.5} /> add {a.label}
                        </button>
                      ))}
                    </div>
                  </Block>
                </Section>
              </Page>

              {/* One page per agent profile. */}
              {agents.map((agent) => (
                <ProfilePage
                  key={agent.id}
                  agent={agent}
                  saved={(settings?.agents ?? []).find((a) => a.id === agent.id)}
                  active={activePage === `profile:${agent.id}`}
                  searching={searching}
                  empty={counts[`profile:${agent.id}`] === 0}
                  canRemove={agents.length > 1}
                  argsDraft={argsDrafts[agent.id] ?? formatArgsString(agent.args ?? [])}
                  envDraft={envDrafts[agent.id] ?? ''}
                  onChange={(p) => updateAgent(agent.id, p)}
                  onArgsDraft={(v) => setArgsDrafts((cur) => ({ ...cur, [agent.id]: v }))}
                  onEnvDraft={(v) => setEnvDrafts((cur) => ({ ...cur, [agent.id]: v }))}
                  onCommitEnv={() => commitEnvDraft(agent.id)}
                  onRemoveEnv={(key) => removeEnvVar(agent.id, key)}
                  onRemove={() => removeAgent(agent.id)}
                />
              ))}

              {/* Delegation */}
              <Page
                id="delegation"
                title="Delegation"
                description="Limits on agents handing work to agents in their own worktrees, so a tree of them can't run away while you're not looking."
                active={activePage === 'delegation'}
                searching={searching}
                empty={counts.delegation === 0}
              >
                <Section title="Limits">
                  {DELEGATION_LIMITS.map((l) => (
                    <Row
                      key={l.key}
                      title={l.title}
                      description={l.description}
                      keywords="delegate children subagents limit wake depth"
                      control={
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={limitDrafts[l.key]}
                          onChange={(e) => setLimitDrafts((cur) => ({ ...cur, [l.key]: e.target.value }))}
                          aria-label={l.title}
                          className={`w-[90px] text-right font-mono ${textControl}`}
                        />
                      }
                    />
                  ))}
                </Section>
                <Section title="Children">
                  <Row
                    title="Child permission ceiling"
                    description="The most a delegated agent may do without asking. Children run unattended, so they never skip permissions."
                    keywords="delegate child permission mode auto accept"
                    control={
                      <SelectControl
                        label="Child permission ceiling"
                        value={delegation.childPermissionMode}
                        onChange={(v) => setDelegation((d) => ({ ...d, childPermissionMode: v }))}
                        options={CHILD_MODES}
                      />
                    }
                  />
                </Section>
              </Page>

              {/* Terminal */}
              <Page id="terminal" title="Terminal" description="Terminal tabs and the shells they run." active={activePage === 'terminal'} searching={searching} empty={counts.terminal === 0}>
                <Section title="Shell">
                  <Row
                    title="Default shell"
                    description="What a new terminal tab runs."
                    keywords="pwsh powershell bash zsh cmd wsl"
                    control={
                      <SelectControl
                        label="Default shell"
                        value={defaultShell}
                        onChange={setDefaultShell}
                        options={shellOptions.map((sh) => ({ value: sh, label: sh }))}
                        mono
                      />
                    }
                  />
                </Section>
              </Page>

              {/* Git & Worktrees */}
              <Page
                id="git"
                title="Git & Worktrees"
                description="Fetching, the branches new Worktrees get, and the files copied into them."
                active={activePage === 'git'}
                searching={searching}
                empty={counts.git === 0}
              >
                <Section title="Git">
                  <Row
                    title="Periodic fetch"
                    description="Fetch each repo in the background to keep ahead/behind current."
                    keywords="fetch remote background"
                    control={<Toggle checked={periodicFetch} onChange={setPeriodicFetch} label="Periodic fetch" />}
                  />
                </Section>
                <Section title="Worktrees">
                  <Row
                    title="Worktree branch prefix"
                    keywords="branch name prefix feature"
                    description={
                      <span id="branch-prefix-desc">
                        {cleanBranchPrefix(branchPrefix) ? (
                          <>
                            A Worktree named &ldquo;Login flow&rdquo; gets the branch{' '}
                            <span className="font-mono text-text-3">{prefixedBranch(cleanBranchPrefix(branchPrefix), 'login-flow')}</span>
                          </>
                        ) : (
                          <>
                            No prefix: &ldquo;Login flow&rdquo; gets the branch <span className="font-mono text-text-3">login-flow</span>
                          </>
                        )}
                      </span>
                    }
                    control={
                      <input
                        value={branchPrefix}
                        onChange={(e) => setBranchPrefix(e.target.value)}
                        placeholder="none"
                        spellCheck={false}
                        maxLength={WORKTREE_BRANCH_PREFIX_MAX}
                        aria-label="Worktree branch prefix"
                        aria-describedby="branch-prefix-desc"
                        title="Put in front of the branch made for a new Worktree. Include the separator: feature/ or jb-. Empty for none."
                        className={`w-[170px] font-mono ${textControl}`}
                      />
                    }
                  />
                  <Row
                    title="Environment file sync"
                    description="Files matching these patterns are copied from the root checkout into a Worktree when it is created. Copy them again any time from the Worktree's menu or with orbital worktree sync. Applies to all repos."
                    keywords="env dotenv copy patterns sync"
                    stacked
                    control={
                      <div className="flex flex-wrap gap-[7px]">
                        {patterns.map((p) => (
                          <span key={p} className={envChip}>
                            {p}
                            <button
                              type="button"
                              aria-label={`Remove ${p}`}
                              onClick={() => setPatterns((cur) => cur.filter((x) => x !== p))}
                              className={`rounded-sm opacity-55 hover:opacity-100 ${FOCUS}`}
                            >
                              <X size={11} strokeWidth={1.5} />
                            </button>
                          </span>
                        ))}
                        {adding ? (
                          <input
                            autoFocus
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={commitDraft}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitDraft()
                              else if (e.key === 'Escape') {
                                // Cancels the add only, not the whole window (see ModalRoot).
                                e.preventDefault()
                                setDraft('')
                                setAdding(false)
                              }
                            }}
                            placeholder="**/.env.local"
                            className={`w-[150px] rounded-[7px] border border-dashed border-line-2 bg-bg px-[11px] py-[5px] font-mono text-[11.5px] text-text-2 placeholder:text-faint ${FOCUS}`}
                          />
                        ) : (
                          <button type="button" onClick={() => setAdding(true)} className={`${dashedChip} font-mono ${FOCUS}`}>
                            <Plus size={12} strokeWidth={1.5} /> add pattern
                          </button>
                        )}
                      </div>
                    }
                  />
                </Section>
              </Page>

              {/* Notifications */}
              <Page
                id="notifications"
                title="Notifications"
                description="How Orbital gets your attention when a Worktree needs you."
                active={activePage === 'notifications'}
                searching={searching}
                empty={counts.notifications === 0}
              >
                <Section title="Needs-attention alerts">
                  <Row
                    title="Global indicator"
                    description="Banner when any Worktree needs you."
                    keywords="alert banner"
                    control={<Toggle checked={alerts.indicator} onChange={(v) => setAlerts((a) => ({ ...a, indicator: v }))} label="Global indicator" />}
                  />
                  <Row
                    title="Sound"
                    description="Chime on a new needs-attention."
                    keywords="alert chime audio"
                    control={<Toggle checked={alerts.sound} onChange={(v) => setAlerts((a) => ({ ...a, sound: v }))} label="Sound" />}
                  />
                  <Row
                    title="Taskbar badge"
                    description="The taskbar icon's satellite glows amber."
                    keywords="alert dock icon"
                    control={<Toggle checked={alerts.taskbarBadge} onChange={(v) => setAlerts((a) => ({ ...a, taskbarBadge: v }))} label="Taskbar badge" />}
                  />
                  <Row
                    title="Taskbar flash"
                    description="Flash the taskbar button while Orbital is in the background."
                    keywords="alert dock bounce"
                    control={<Toggle checked={alerts.taskbarFlash} onChange={(v) => setAlerts((a) => ({ ...a, taskbarFlash: v }))} label="Taskbar flash" />}
                  />
                </Section>
              </Page>

              {/* Advanced */}
              <Page id="advanced" title="Advanced" description="Diagnostics." active={activePage === 'advanced'} searching={searching} empty={counts.advanced === 0}>
                <Section title="Diagnostics">
                  <Row
                    title="Debug logging"
                    description="Record CLI calls, UI actions and errors to a rotating log file, for diagnosing crashes."
                    keywords="log debug diagnostics crash"
                    control={<Toggle checked={debugLogging} onChange={setDebugLogging} label="Debug logging" />}
                  />
                  <Row
                    title="Log folder"
                    description="Where the log files are kept."
                    keywords="log files folder"
                    control={
                      <button type="button" className={ghostBtn} onClick={() => void window.orbital.openLogFolder()}>
                        Open log folder
                      </button>
                    }
                  />
                </Section>
              </Page>
            </SearchProvider>
          </div>
        </div>

        <footer className="flex flex-none items-center justify-end gap-[9px] border-t border-soft px-5 py-3">
          {/* A failed save leaves the window open and unchanged, which on its
              own looks like a click that missed, so it says so here. */}
          {saveError ? (
            <div role="alert" className="mr-auto min-w-0 text-[11px] text-red-2 text-pretty">
              {saveError}
            </div>
          ) : (
            unsaved && (
              <div className="mr-auto flex items-center gap-1.5 text-[11.5px] text-text-3">
                <span className="size-1.5 rounded-full bg-amber" aria-hidden />
                Unsaved changes
              </div>
            )
          )}
          <button type="button" className={ghostBtn} onClick={closeModal}>
            Cancel
          </button>
          <button type="button" className={primaryBtn} onClick={save} disabled={saving}>
            Save changes
          </button>
        </footer>
      </div>
    </div>
  )
}

/** One agent profile: what it is, how it launches, its chat, and what Orbital installs into it. */
function ProfilePage({
  agent,
  saved,
  active,
  searching,
  empty,
  canRemove,
  argsDraft,
  envDraft,
  onChange,
  onArgsDraft,
  onEnvDraft,
  onCommitEnv,
  onRemoveEnv,
  onRemove
}: {
  agent: AgentConfig
  saved: AgentConfig | undefined
  active: boolean
  searching: boolean
  empty: boolean
  canRemove: boolean
  argsDraft: string
  envDraft: string
  onChange: (patch: Partial<AgentConfig>) => void
  onArgsDraft: (value: string) => void
  onEnvDraft: (value: string) => void
  onCommitEnv: () => void
  onRemoveEnv: (key: string) => void
  onRemove: () => void
}): JSX.Element {
  const meta = SUPPORTED_AGENTS.find((s) => s.id === agent.provider)
  // The chat panel and installs act on the SAVED profile: offering them for an
  // unsaved one (or one whose directory was just retyped) would write into a
  // directory this agent never reads.
  const dirty = !saved || saved.provider !== agent.provider || (saved.configDir ?? '') !== (agent.configDir ?? '')
  const installs = PROVIDER_INSTALLS[agent.provider] ?? []
  const name = agent.name || providerLabel(agent.provider)
  const id = `profile:${agent.id}`
  return (
    <Page
      id={id}
      title={searching ? `Agents · ${name}` : name}
      description={`A ${providerLabel(agent.provider)} profile. Changes to where it points take effect for tabs opened after you save.`}
      active={active}
      searching={searching}
      empty={empty}
    >
      <Section
        title="Profile"
        aside={
          canRemove && (
            <button
              type="button"
              onClick={onRemove}
              className={`inline-flex items-center gap-1.5 rounded-btn px-2 py-1 text-[11.5px] font-semibold text-dim hover:bg-red/10 hover:text-red-2 ${FOCUS}`}
            >
              <Trash2 size={12} strokeWidth={1.6} /> Remove {name}
            </button>
          )
        }
      >
        <Row
          title="Name"
          description="How it reads in the new-tab menus."
          keywords="profile name"
          control={
            <input
              value={agent.name}
              onChange={(e) => onChange({ name: e.target.value })}
              aria-label="Profile name"
              placeholder={providerLabel(agent.provider)}
              spellCheck={false}
              className={`w-[220px] ${textControl}`}
            />
          }
        />
        <Row
          title="CLI"
          description="The agent this profile runs."
          keywords="provider claude codex agent"
          control={
            <SelectControl
              label={`CLI for ${agent.name}`}
              value={agent.provider}
              onChange={(v) => onChange({ provider: v })}
              options={SUPPORTED_AGENTS.map((s) => ({ value: s.id, label: s.label }))}
            />
          }
        />
      </Section>

      <Section title="Launch">
        <Row
          title="Profile directory"
          description={`Optional. Sets ${meta?.configDirEnvVar ?? 'the CLI’s config-dir variable'}, so this profile keeps its own sign-in and config.`}
          keywords="config dir directory claude_config_dir codex_home profile"
          labelFor={`agent-config-dir-${agent.id}`}
          stacked
          control={
            <>
              <input
                id={`agent-config-dir-${agent.id}`}
                value={agent.configDir ?? ''}
                onChange={(e) => onChange({ configDir: e.target.value })}
                placeholder={meta ? `default profile (${meta.defaultConfigDir})` : 'default profile'}
                spellCheck={false}
                className={`w-full font-mono ${textControl}`}
              />
              <ProfileDirNote provider={agent.provider} configDir={agent.configDir ?? ''} />
            </>
          }
        />
        <Row
          title="Executable path"
          description="Optional. Overrides the PATH lookup."
          keywords="exe binary path cli"
          labelFor={`agent-exec-${agent.id}`}
          stacked
          control={
            <input
              id={`agent-exec-${agent.id}`}
              value={agent.execPath ?? ''}
              onChange={(e) => onChange({ execPath: e.target.value })}
              placeholder="auto-detect via where / which"
              spellCheck={false}
              className={`w-full font-mono ${textControl}`}
            />
          }
        />
        <Row
          title="Extra CLI arguments"
          description="Optional. Appended at launch."
          keywords="args flags arguments"
          labelFor={`agent-args-${agent.id}`}
          stacked
          control={
            <input
              id={`agent-args-${agent.id}`}
              value={argsDraft}
              onChange={(e) => onArgsDraft(e.target.value)}
              placeholder="--flag value"
              spellCheck={false}
              className={`w-full font-mono ${textControl}`}
            />
          }
        />
        <Row
          title="Environment variables"
          description="Optional. Set in the agent's environment."
          keywords="env environment variables"
          stacked
          control={
            <div className="flex flex-wrap gap-[7px]">
              {Object.entries(agent.env ?? {}).map(([key, value]) => (
                <span key={key} className={envChip}>
                  {key}={value}
                  <button type="button" aria-label={`Remove ${key}`} onClick={() => onRemoveEnv(key)} className={`rounded-sm opacity-55 hover:opacity-100 ${FOCUS}`}>
                    <X size={11} strokeWidth={1.5} />
                  </button>
                </span>
              ))}
              <input
                value={envDraft}
                onChange={(e) => onEnvDraft(e.target.value)}
                onBlur={onCommitEnv}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onCommitEnv()
                }}
                aria-label={`Add environment variable for ${agent.name}`}
                placeholder="KEY=value"
                spellCheck={false}
                className={`w-[160px] rounded-[7px] border border-dashed border-line-2 bg-bg px-[11px] py-[5px] font-mono text-[11.5px] text-text-2 placeholder:text-faint ${FOCUS}`}
              />
            </div>
          }
        />
      </Section>

      {/* The chat panel and installs bring their own cards, so they sit bare. */}
      {(!dirty || installs.length > 0) && (
        <Section title="Chat & Orbital files" bare>
          {!dirty && (
            <Block keywords="chat api key sign in login billing subscription setup check" className="[&>*:first-child]:mt-0">
              <AgentChatPanel agentId={agent.id} provider={agent.provider} />
            </Block>
          )}
          {installs.length > 0 &&
            (dirty ? (
              <Block keywords="hooks skill instructions install">
                <div className="rounded-card border border-dashed border-line-2 p-3 text-[11.5px] text-dim">
                  Save changes to set up Orbital&apos;s {providerLabel(agent.provider)} files for this profile.
                </div>
              </Block>
            ) : (
              installs.map((kind) => (
                <Block key={kind} keywords={`${kind} hooks skill instructions install status agents.md`} className="[&>*:first-child]:mt-0">
                  <InstallPanel agentId={agent.id} kind={kind} />
                </Block>
              ))
            ))}
        </Section>
      )}
    </Page>
  )
}
