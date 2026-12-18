/**
 * The chat sessions of the running app: one ChatSessionService per agent tab in
 * the chat view, wired to Orbital's tables, status, PTYs, the Orbital MCP
 * server and the renderer. Everything chat-related that main does outside the
 * IPC handlers goes through here (tab creation and close, boot, the view
 * toggle, file-reference checks).
 */
import { utimesSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { app, shell } from 'electron'
import { IPC } from '@shared/contract'
import type { AgentView, ArtifactSource, ChatPathTarget, ChatViewSwitch, TurnItem } from '@shared/chat'
import { wizardToolsFor } from '../../../wizard-tabs'
import { noteWizardChatSession, wizardChatGuidance } from '../../../wizard-assist'
import { readArtifactFile } from './artifacts'
import type { TabConfig, Tab, Worktree } from '@shared/types'
import { runtime, tables } from '../../../runtime'
import { activateFileTab, fileTabPath, findFileTab } from '../../../file-tabs'
import { chatStatus } from '../../../status'
import { logger } from '../../logger'
import { getSettings } from '../../settings'
import { agentAddDirs, roleOf } from '../../project-map'
import { agentExecPathFor, agentProfileFor, clearAgentPrompt, recordAgentSession, resolveAgentSession, startPtyTab } from '../launch'
import { claudeTranscriptPath } from '../claude'
import { buildChildEnv, claudeSdkVersion } from './claude-sdk'
import { createDriver, hasChatDriver } from './drivers'
import { sqliteChatEventStore, type ChatEventStore, type StoredChatEvent } from './event-log'
import {
  ChatSessionService,
  emptyFold,
  foldEvent,
  startModeFor,
  switchAgentView,
  type ChatServiceDeps,
  type PreparedStart
} from './session-service'
import type { ChatMcpServer, ChatStartOptions } from './driver'
import { getApiKey } from './api-keys'
import { cachedAgentSetup, checkAgentSetup, isolatedClaudeCall } from './setup'
import { forgetTabNaming, noteTabPrompts, setTabNamerDeps, TAB_NAMING_MODEL } from './tab-names'
import { ARTIFACT_GUIDANCE, getOrbitalMcp, publishInstruction } from './orbital-mcp'
import { transcriptToItems } from './transcript-history'
import { opensSafely, resolveChatPath, samePathKey } from './file-refs'
import { delegation, delegationStart, delegationToolsFor } from '../../../delegation'

const sessions = new Map<string, ChatSessionService>()
let store: ChatEventStore | null = null
let shuttingDown = false

/** Where the Orbital MCP server keeps inline artifacts; the session may read it without asking. */
function chatArtifactsDir(): string {
  return join(app.getPath('userData'), 'chat-artifacts')
}

function eventStore(): ChatEventStore {
  store ??= sqliteChatEventStore()
  if (!shuttingDown) return store
  // After before-quit the DB is closing; a late event must not reopen it.
  return { load: () => [], append: () => undefined, replace: () => undefined, clear: () => undefined }
}

const deps: ChatServiceDeps = {
  get store() {
    return eventStore()
  },
  broadcast: (env) => runtime.send(IPC.evtChatEvent, env),
  createDriver,
  prepareStart: (tabId) => prepareStart(tabId),
  reportStatus: (tabId, status) => chatStatus(tabId, status),
  canRun: (tabId) => tables.tabs.get(tabId)?.config.view === 'chat',
  recordSession: (tabId, sessionId) => {
    const tab = tables.tabs.get(tabId)
    if (!tab) return
    recordAgentSession(tab, sessionId)
    if (typeof sessionId === 'string') noteWizardChatSession(tab, sessionId)
  },
  sdkVersion: claudeSdkVersion,
  // Delegation hangs off turns: auto-report when a child's turn ends, and
  // delivery of agent updates between a tab's turns.
  turnStarted: (tabId, origin, opts) => delegation().turnStarted(tabId, origin, opts),
  turnEnded: (tabId, end) => delegation().turnEnded(tabId, end),
  pendingUpdates: (tabId) => delegation().pendingUpdates(tabId),
  // A delegated child waiting on a request wakes its parent with it.
  requestOpened: (tabId, req) => delegation().requestOpened(tabId, req),
  // Updates held back behind the human's queued messages go once those are gone.
  queueCleared: (tabId) => void delegation().deliver(tabId),
  idleCompact: () => getSettings().idleCompact,
  humanPrompted: (tabId, typed) => noteTabPrompts(tabId, typed)
}

setTabNamerDeps({
  tab: (tabId) => {
    const tab = tables.tabs.get(tabId)
    if (!tab || tab.type !== 'agent' || tab.config.embed) return null
    const worktree = tables.worktrees.get(tab.worktreeId)
    const profile = worktree ? agentProfileFor(worktree, tab) : null
    if (profile?.provider.id !== 'claude' || !profile.agentConfig) return null
    return { agentId: profile.agentConfig.id, title: tab.config.title, autoTitle: tab.config.autoTitle }
  },
  call: (agentId, system, prompt) => isolatedClaudeCall(agentId, { model: TAB_NAMING_MODEL, system, prompt, timeoutMs: 30_000 }),
  setAutoTitle: (tabId, autoTitle) => {
    const tab = tables.tabs.get(tabId)
    if (!tab) return
    tables.tabs.updateConfig(tabId, { ...tab.config, autoTitle })
    runtime.broadcastState()
  }
})

/** The tab's chat session, made on first use. Throws for a tab that isn't an agent tab. */
export function chatSession(tabId: string): ChatSessionService {
  const existing = sessions.get(tabId)
  if (existing) return existing
  const tab = tables.tabs.get(tabId)
  if (!tab || tab.type !== 'agent') throw new Error('not an agent tab')
  const worktree = tables.worktrees.get(tab.worktreeId)
  const profile = worktree ? agentProfileFor(worktree, tab) : null
  const service = new ChatSessionService(
    {
      tabId,
      agentId: profile?.agentConfig?.id ?? profile?.provider.id ?? 'claude',
      provider: profile?.provider.id ?? 'claude',
      hasSession: !!tab.config.agentSessionId
    },
    deps
  )
  sessions.set(tabId, service)
  return service
}

export function existingChatSession(tabId: string): ChatSessionService | undefined {
  return sessions.get(tabId)
}

/** A fresh start for the tab's driver: the session, a fresh env, Orbital's MCP server. */
/** How long a start waits on a setup check it needs. */
const SETUP_WAIT_MS = 5_000

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      }
    )
  })
}

async function prepareStart(tabId: string): Promise<PreparedStart> {
  const tab = tables.tabs.get(tabId)
  if (!tab) throw new Error('This tab is closed.')
  const worktree = tables.worktrees.get(tab.worktreeId)
  if (!worktree) throw new Error('This tab has no worktree.')
  const spec = await resolveAgentSession(worktree, tab, 'chat')
  if (!spec) throw new Error('This worktree has no repo to run an agent in.')
  const agentId = spec.agentConfig?.id ?? spec.provider.id
  const clientApp = `orbital/${app.getVersion()}`
  let env: Record<string, string>
  let info: PreparedStart['info']
  let cliVersion: string | undefined
  if (spec.provider.id === 'claude') {
    const apiKey = getApiKey(agentId) ?? undefined
    // A key chosen here wins over the login; otherwise the setup check knows
    // whether the profile's own login is a subscription.
    // Not checked since launch (a tab restored in chat): the cheap check
    // (`--version`, `auth status`) says how it bills and whether the CLI can
    // take MCP servers off its command line. Bounded, so it never holds a
    // start up for long.
    // Checked against the executable this session runs: a repo may override the profile's.
    const execPath = spec.execPath
    const setup =
      cachedAgentSetup(agentId, execPath) ??
      (await withTimeout(checkAgentSetup(agentId, { deep: false, execPath }), SETUP_WAIT_MS))
    cliVersion = setup?.version
    info = apiKey ? { billing: 'api-key', apiKeyLast4: apiKey.slice(-4) } : { billing: setup?.billing ?? 'unknown' }
    env = buildChildEnv({
      base: process.env,
      configDir: spec.profileDir,
      profileEnv: {
        ...spec.profileEnv,
        // Load the CLAUDE.md of each extra directory too, as the terminal does.
        ...(spec.addDirs.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } : {})
      },
      apiKey,
      orbitalEnv: spec.terminalEnv,
      clientApp
    })
  } else {
    env = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.toUpperCase().startsWith('ORBITAL_')) env[k] = v
    Object.assign(env, spec.profileEnv, spec.envVar ? { [spec.envVar]: spec.profileDir } : {}, spec.terminalEnv)
  }

  let mcpServer: ChatMcpServer | undefined
  let release: (() => void) | undefined
  try {
    const mcp = await getOrbitalMcp()
    mcpServer = mcp.attach(tabId, worktree.path, {
      onArtifact: (item) => sessions.get(tabId)?.addItem(item),
      onOpenFile: (path) => openEditorTab(tabId, path),
      wizards: wizardToolsFor(tabId),
      delegation: delegationToolsFor(tab)
    })
    release = () => mcp.detach(tabId)
  } catch (err) {
    // Chat works without artifacts; say so in the log rather than failing the session.
    logger.warn('chat: Orbital MCP server unavailable', { tab: tabId, error: String(err) })
  }

  // A delegated child starts in its mapped mode, set explicitly here so it is
  // never inherited from the parent or carried over from an earlier session.
  const delegated = delegationStart(tab, spec.provider.id, !!mcpServer)
  const prompt = [spec.briefing?.text, mcpServer ? ARTIFACT_GUIDANCE : '', delegated.briefing, wizardChatGuidance(tab)]
    .filter(Boolean)
    .join('\n\n')
  const opts: ChatStartOptions = {
    tabId,
    agentId,
    cwd: worktree.path,
    addDirs: [...spec.addDirs, chatArtifactsDir()],
    env,
    execPath: spec.execPath,
    profileArgs: spec.agentConfig?.args,
    session: spec.session,
    appendSystemPrompt: prompt || undefined,
    ...(delegated.permissionMode ? { permissionMode: delegated.permissionMode } : {}),
    ...(delegated.deniedTools ? { deniedTools: delegated.deniedTools } : {}),
    mcpServers: mcpServer ? [mcpServer] : [],
    cliVersion
  }
  logger.info('chat: starting session', {
    tab: tabId,
    provider: spec.provider.id,
    session: spec.session?.id,
    resume: spec.session?.resume ?? false,
    apiKey: !!env.ANTHROPIC_API_KEY
  })
  return { opts, release, info, defaultPermissionMode: startModeFor(spec.provider.id, getSettings().agentPermissionMode) }
}

/** Open a file the agent pointed at (open_file) in a file tab of the chat tab's worktree. */
function openEditorTab(tabId: string, absPath: string): void {
  const tab = tables.tabs.get(tabId)
  const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  if (!tab || !worktree) return
  const rel = relative(worktree.path, absPath)
  // Stored with forward slashes, like every file tab's path (relative() gives backslashes on Windows).
  const filePath = fileTabPath(rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : absPath)
  const open = findFileTab(worktree.id, filePath)
  if (open) {
    activateFileTab(open)
    runtime.broadcastState()
    return
  }
  // Late import: tabs.ts imports this module.
  void import('../../../tabs').then(({ createTabInWorktree }) => {
    createTabInWorktree(worktree.id, tab.paneId, 'file', { filePath })
    runtime.broadcastState()
  })
}

/**
 * What an `artifact` tab shows: its file, read now. The path comes from the
 * tab's own row, never from the renderer. A copy Orbital saved of an inline
 * artifact is touched on each read, so the 30-day sweep of those copies
 * (prunePersistedArtifacts) spares one that a tab is still showing.
 */
export function artifactTabContent(tabId: string): ArtifactSource {
  const tab = tables.tabs.get(tabId)
  const file = tab?.type === 'artifact' ? tab.config.artifact?.file : undefined
  if (!file || !isAbsolute(file)) throw new Error('This tab has no artifact to show.')
  const read = readArtifactFile(file)
  if (!read.ok) throw new Error(read.error.startsWith('File not found') ? 'The artifact file is gone.' : read.error)
  const rel = relative(chatArtifactsDir(), file)
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
    try {
      const at = new Date()
      utimesSync(file, at, at)
    } catch {}
  }
  return read.value
}

/* ---- tab lifecycle -------------------------------------------------------- */

/**
 * The view a new agent tab opens in: the workspace's default, narrowed to
 * terminal when the agent has no chat driver or its setup check has failed.
 * An unknown setup result does not hold the tab up; see watchSetup.
 */
export function defaultAgentView(worktree: Worktree, config: TabConfig): AgentView {
  if (getSettings().agentDefaultView === 'terminal') return 'terminal'
  const profile = agentProfileFor(worktree, { config })
  if (!profile || !hasChatDriver(profile.provider.id)) return 'terminal'
  const setup = cachedAgentSetup(profile.agentConfig?.id ?? profile.provider.id, agentExecPathFor(profile))
  return setup && !setup.ok ? 'terminal' : 'chat'
}

/** A freshly created chat-view agent tab. The session starts lazily, or now if the tab carries a prompt. */
export function startChatTab(worktree: Worktree, tab: Tab): void {
  const service = chatSession(tab.id)
  const profile = agentProfileFor(worktree, tab)
  const agentId = profile?.agentConfig?.id ?? profile?.provider.id
  const execPath = profile ? agentExecPathFor(profile) : undefined
  if (agentId && !cachedAgentSetup(agentId, execPath)) watchSetup(tab.id, agentId, execPath)
  const prompt = tab.config.agentPrompt?.trim()
  if (prompt) {
    clearAgentPrompt(tab.id)
    // A delegated child's first prompt is its brief: its turn reports back to the parent.
    service.send({ text: prompt, origin: tab.config.delegation ? 'delegation-brief' : 'human' }).catch((err: unknown) => {
      logger.warn('chat: starting prompt failed', { tab: tab.id, error: String(err) })
    })
  }
}

/**
 * The tab opened in chat before its agent's setup was known. If the check
 * fails and the conversation hasn't started, fall back to the terminal and
 * leave the reason in the chat log.
 */
function watchSetup(tabId: string, agentId: string, execPath: string | undefined): void {
  checkAgentSetup(agentId, { execPath })
    .then((status) => {
      if (status.ok) return
      const tab = tables.tabs.get(tabId)
      const service = sessions.get(tabId)
      if (!tab || tab.config.view !== 'chat' || service?.running || service?.busy()) return
      service?.notice('warn', `Opened in the terminal: ${status.message}`)
      void setAgentView(tabId, 'terminal', false)
    })
    .catch((err: unknown) => logger.warn('chat: setup check failed', { tab: tabId, error: String(err) }))
}

/**
 * The last `n` items of a tab's conversation, without making a session: from
 * the live one if there is one, else folded from its stored log. For the
 * snapshot a delegated child leaves behind as it closes.
 */
export function recentChatItems(tabId: string, n: number): TurnItem[] {
  const live = sessions.get(tabId)
  if (live) return live.recentItems(n)
  const state = emptyFold({ tabId } as Parameters<typeof emptyFold>[0])
  for (const row of eventStore().load(tabId)) foldEvent(state, row.event)
  return state.items.slice(-n)
}

/** A tab's stored chat log, oldest first: what a closed chat keeps to be reopened with. */
export function storedChatEvents(tabId: string): StoredChatEvent[] {
  return eventStore().load(tabId)
}

/** Put a log back under a (reopened) tab, before its session is made. */
export function restoreChatEvents(tabId: string, rows: StoredChatEvent[]): void {
  eventStore().replace(tabId, rows)
}

/** The tab is closing: end its session and drop its log. */
export async function closeChatSession(tabId: string): Promise<void> {
  const service = sessions.get(tabId)
  sessions.delete(tabId)
  forgetTabNaming(tabId)
  if (service) await service.dispose()
  else eventStore().clear(tabId)
}

/** End a session but keep its log (the worktree is being torn down or its PTYs killed). */
export async function stopChatSession(tabId: string): Promise<void> {
  await sessions.get(tabId)?.stop()
}

/** App quit: end every session now, without touching the closing DB. */
export function stopAllChatSessions(): void {
  shuttingDown = true
  for (const service of sessions.values()) void service.stop().catch(() => undefined)
  sessions.clear()
  void getOrbitalMcp()
    .then((mcp) => mcp.close())
    .catch(() => undefined)
}

/* ---- the view toggle ------------------------------------------------------ */

export async function setAgentView(tabId: string, view: AgentView, force: boolean): Promise<ChatViewSwitch> {
  const result = await switchView(tabId, view, force)
  // Agent updates wait while a tab shows the terminal; back in chat, they go.
  if (result.ok && view === 'chat') void delegation().deliver(tabId)
  return result
}

function switchView(tabId: string, view: AgentView, force: boolean): Promise<ChatViewSwitch> {
  return switchAgentView(tabId, view, force, {
    view: (id) => {
      const tab = tables.tabs.get(id)
      if (!tab || tab.type !== 'agent') throw new Error('not an agent tab')
      return tab.config.view
    },
    setView: (id, next) => {
      const tab = tables.tabs.get(id)
      if (!tab) return
      tables.tabs.updateConfig(id, { ...tab.config, view: next })
      runtime.broadcastState()
    },
    existingSession: (id) => sessions.get(id),
    session: (id) => chatSession(id),
    canChat: (id) => {
      const tab = tables.tabs.get(id)
      const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
      const profile = tab && worktree ? agentProfileFor(worktree, tab) : null
      if (!profile || !hasChatDriver(profile.provider.id)) {
        return { ok: false, message: `${profile?.provider.displayName ?? 'This agent'} has no chat view yet.` }
      }
      const setup = cachedAgentSetup(profile.agentConfig?.id ?? profile.provider.id, agentExecPathFor(profile))
      return setup && !setup.ok ? { ok: false, message: setup.message } : { ok: true }
    },
    ptyBusy: (id) => {
      const tab = tables.tabs.get(id)
      return !!tab && runtime.terminals.isAlive(id) && (tab.status === 'working' || tab.status === 'needs_attention')
    },
    killPty: (id) => runtime.terminals.killAndWait(id),
    startPty: (id) => {
      const tab = tables.tabs.get(id)
      const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
      if (tab && worktree) startPtyTab(worktree, tab)
    },
    loadHistory: (id) => loadHistory(id),
    reportStatus: (id, status) => chatStatus(id, status)
  })
}

/** Turns the tab's session took in the terminal, from Claude's transcript. Best effort. */
export async function loadHistory(tabId: string): Promise<TurnItem[] | null> {
  const tab = tables.tabs.get(tabId)
  const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  const sessionId = tab?.config.agentSessionId
  if (!tab || !worktree || !sessionId) return null
  const profile = agentProfileFor(worktree, tab)
  if (profile?.provider.id !== 'claude') return null
  let text: string
  try {
    text = await readFile(claudeTranscriptPath(profile.profileDir, worktree.path, sessionId), 'utf8')
  } catch {
    return null
  }
  return transcriptToItems(text, worktree.path)
}

/* ---- file references ------------------------------------------------------ */

const MAX_CHECK_PATHS = 500

/** Per tab: the outside-the-checkouts files resolved for it, the only ones it may ask to open. */
const resolvedExternal = new Map<string, Set<string>>()

/**
 * Where each file reference in a tab's chat points, for linking them and for
 * opening one on a click (see ./file-refs). Existence only: nothing is read.
 */
export async function resolveChatPaths(tabId: string, paths: string[]): Promise<Record<string, ChatPathTarget | null>> {
  const tab = tables.tabs.get(tabId)
  const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  const out: Record<string, ChatPathTarget | null> = {}
  if (!worktree || !Array.isArray(paths)) return out
  const cwd = sessions.get(tabId)?.snapshot().session.cwd
  const deps = {
    root: worktree.path,
    cwd: cwd && cwd !== worktree.path ? cwd : undefined,
    addDirs: agentAddDirs(roleOf(worktree), worktree),
    worktrees: tables.worktrees.list().map((w) => ({ id: w.id, path: w.path })),
    ownWorktreeId: worktree.id,
    isFile: (abs: string) => stat(abs).then((st) => st.isFile(), () => false)
  }
  const unique = [...new Set(paths.filter((p): p is string => typeof p === 'string'))].slice(0, MAX_CHECK_PATHS)
  await Promise.all(
    unique.map(async (raw) => {
      const target = await resolveChatPath(raw, deps)
      out[raw] = target
      if (target && 'external' in target) {
        let set = resolvedExternal.get(tabId)
        if (!set) resolvedExternal.set(tabId, (set = new Set()))
        set.add(samePathKey(target.external))
      }
    })
  )
  return out
}

/**
 * Open a file outside Orbital's checkouts from a chat link. Only a path this
 * tab's references resolved to is accepted, so the renderer cannot ask for an
 * arbitrary file; and a file that would run something is shown in its folder
 * rather than opened.
 */
export async function openChatExternalFile(tabId: string, path: string): Promise<void> {
  if (typeof path !== 'string' || !resolvedExternal.get(tabId)?.has(samePathKey(path))) {
    throw new Error('not a file this chat linked to')
  }
  if (!opensSafely(path)) {
    shell.showItemInFolder(path)
    return
  }
  const err = await shell.openPath(path)
  if (err) throw new Error(err)
}

export { publishInstruction }
