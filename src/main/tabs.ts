import { existsSync } from 'node:fs'
import { ownsPty, paneTabs, type ChildrenOnClose, type CloseTabOptions, type TabType, type TabConfig, type Tab } from '@shared/types'
import { runtime, tables } from './runtime'
import { safeWrite } from './db/database'
import { removePane } from './services/layout'
import { startPtyTab } from './services/agents/launch'
import { pruneBriefings, briefingKey, deleteBriefing } from './services/agents/briefing'
import { prunePastedImages } from './services/pasted-images'
import { ptyExited, resetWorktree, tabsClosed } from './status'
import { closeChatSession, defaultAgentView, startChatTab, stopChatSession } from './services/agents/chat/sessions'
import { logger } from './services/logger'
import { rememberClosedChat } from './services/agents/chat/closed-chats'
import { delegationTabClosing } from './delegation'
import { noteWizardChatSession, wizardEmbeds } from './wizard-assist'

/** Tab and pane plumbing shared by the IPC handlers and the CLI control channel. */

/**
 * Create a tab in a Worktree (resolving the target pane) and start what runs
 * it: the PTY of a terminal or terminal-view agent tab, or the chat session of
 * a chat-view one. An agent tab that doesn't say which view gets the
 * workspace's default (see defaultAgentView); both the UI and the CLI come here.
 */
export function createTabInWorktree(
  worktreeId: string,
  paneId: string | null,
  type: TabType,
  config?: TabConfig,
  /** Runs once the row exists and before its terminal or chat starts: a reopened chat puts its log back here. */
  beforeStart?: (tab: Tab) => void
): Tab {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) throw new Error(`worktree ${worktreeId} not found`)
  const targetPane = paneId ?? tables.panes.firstPaneId(worktreeId)
  if (!targetPane) throw new Error(`worktree ${worktreeId} has no pane`)
  const tabConfig = type === 'agent' && !config?.view ? { ...config, view: defaultAgentView(worktree, config ?? {}) } : config
  const tab = tables.tabs.create({ worktreeId, paneId: targetPane, type, config: tabConfig })
  beforeStart?.(tab)
  if (ownsPty(tab)) startPtyTab(worktree, tab)
  else if (tab.type === 'agent') startChatTab(worktree, tab)
  return tab
}

/** End a chat session, with failures logged. Resolves once its processes have exited (or it failed). */
function endChat(tabId: string, forget: boolean): Promise<void> {
  return (forget ? closeChatSession(tabId) : stopChatSession(tabId)).catch((err: unknown) =>
    logger.warn('could not end chat session', { tab: tabId, error: String(err) })
  )
}

/** How long a worktree's teardown waits for its chat sessions' processes to exit. */
const CHAT_STOP_WAIT_MS = 5_000

/**
 * Let go of what the runtime holds for a tab that is about to be removed: its
 * PTY and, for an agent, its briefing file and its place in any delegation
 * tree (its open children are orphaned unless `children` says to stop them).
 * The row and the status bookkeeping are the caller's next two steps (see
 * {@link closeTab}).
 */
export function releaseTabRuntime(tab: Pick<Tab, 'id' | 'worktreeId' | 'type' | 'config'>, children?: ChildrenOnClose): void {
  if (ownsPty(tab)) runtime.terminals.kill(tab.id)
  // A wizard's chat outlives its tab: the wizard keeps the session to pick up again.
  noteWizardChatSession(tab, tab.config.agentSessionId)
  if (tab.type === 'agent') {
    // First: it reads the chat log the session's end below wipes.
    delegationTabClosing(tab.id, children)
    deleteBriefing(tab.worktreeId, tab.id)
    // Either view may have left a chat session or log behind (a toggled tab keeps its log).
    // In the background: nothing awaits a tab close.
    void endChat(tab.id, true)
  }
}

/**
 * Close a tab: PTY, briefing, row, and its share of the Worktree's status.
 * Closing the last tab leaves the (now empty) pane in place — it shows the
 * "Open a terminal" prompt. Panes only collapse when a tab is dragged out.
 */
export function closeTab(tabId: string, opts: CloseTabOptions = {}): void {
  const tab = tables.tabs.get(tabId)
  if (!tab) return
  // A wizard's chat and terminal go with it.
  if (tab.type === 'wizard' && tab.config.wizardId) {
    for (const embedded of wizardEmbeds(tab.worktreeId, tab.config.wizardId)) closeTab(embedded.id)
  }
  // Before the release: it drops the chat log the snapshot keeps. A wizard's
  // chat isn't offered back as a closed chat: reopening the wizard resumes it.
  if (!tab.config.embed) rememberClosedChat(tab)
  releaseTabRuntime(tab, opts.children)
  tables.tabs.remove(tabId)
  tabsClosed(tab.worktreeId, [tabId])
}

/**
 * Close a pane and every tab in it, collapsing the layout to its sibling.
 * Refuses the Worktree's last pane.
 */
export function closePane(worktreeId: string, paneId: string): void {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return
  if (worktree.panes.length <= 1) throw new Error('cannot close the last pane')
  const tabs = tables.tabs.inPane(paneId)
  for (const tab of tabs) {
    rememberClosedChat(tab)
    releaseTabRuntime(tab)
  }
  const next = removePane(worktree.layout, paneId)
  if (next) tables.worktrees.setLayout(worktreeId, next)
  tables.panes.remove(paneId) // cascades the pane's tabs
  tabsClosed(
    worktreeId,
    tabs.map((t) => t.id)
  )
}

/**
 * What a PTY's own exit means for its tab. An agent session that ends on its
 * own (`/exit`, or a crash) closes its tab; a plain terminal keeps its tab and
 * goes idle. TerminalManager.kill() does NOT emit 'exit', so this fires only
 * on a real process exit, never on worktree or app teardown.
 */
export function watchPtyExits(): void {
  runtime.terminals.on('exit', (e: { tabId: string }) => {
    // Nothing awaits this handler, so a DB failure here has nowhere to go but
    // uncaughtException — log it instead (safeWrite) and let the next event
    // re-derive the worktree's status.
    safeWrite('terminal exit', () => {
      const tab = tables.tabs.get(e.tabId)
      if (!tab) return
      if (tab.type === 'agent') closeTab(tab.id)
      else ptyExited(tab.id)
    })
  })
  // Enter in a terminal whose shell exited: start a new shell in the same tab.
  runtime.terminals.on('restart', (e: { tabId: string }) => {
    const tab = tables.tabs.get(e.tabId)
    const worktree = tab && tables.worktrees.get(tab.worktreeId)
    if (!tab || !worktree || tab.type !== 'terminal') return
    try {
      startPtyTab(worktree, tab)
    } catch (err) {
      // node-pty throws synchronously on a missing folder, say.
      logger.warn('could not restart terminal', { tab: tab.id, error: String(err) })
      const reason = err instanceof Error ? err.message : String(err)
      runtime.terminals.notify(tab.id, `\r\n\x1b[31m[could not restart: ${reason}]\x1b[0m\r\n`)
    }
  })
}

/**
 * Kill the worktree's PTYs and stop its chat sessions. Resolves once the chat
 * sessions' processes (the agent CLI and its MCP children, which hold the
 * folder as their cwd) have exited, or after CHAT_STOP_WAIT_MS, so a removal
 * that follows doesn't trip over them on Windows and can't hang on them.
 */
export async function killWorktreeTerminals(worktreeId: string): Promise<void> {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return
  const stopping: Promise<void>[] = []
  for (const pane of worktree.panes) {
    for (const tab of paneTabs(pane)) {
      if (ownsPty(tab)) runtime.terminals.kill(tab.id)
      else if (tab.type === 'agent') stopping.push(endChat(tab.id, false))
    }
  }
  if (!stopping.length) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn('chat sessions did not stop in time', { worktree: worktreeId })
      resolve()
    }, CHAT_STOP_WAIT_MS)
  })
  try {
    await Promise.race([Promise.all(stopping), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Drop an empty pane, collapsing the layout to its sibling — never the Worktree's last pane. */
export function collapseIfEmpty(worktreeId: string, paneId: string): void {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree || worktree.panes.length <= 1) return
  const pane = worktree.panes.find((p) => p.id === paneId)
  if (!pane || pane.tabs.length > 0) return
  const next = removePane(worktree.layout, paneId)
  if (next) tables.worktrees.setLayout(worktreeId, next)
  tables.panes.remove(paneId)
}

/**
 * Terminals start fresh across restarts (PRD §5): scrollback does not persist,
 * so respawn a clean PTY for every terminal tab and reset its status to idle.
 * An agent tab's PTY is fresh too, but the agent inside it picks its previous
 * conversation back up (see agentSession) — a reopened workspace should look
 * like the one that was closed, mid-task and all.
 */
export function resumeTerminals(): void {
  const keepBriefings = new Set<string>()
  for (const worktree of tables.worktrees.list()) {
    // Track every current agent tab so the prune below only drops orphans.
    for (const pane of worktree.panes) {
      for (const tab of paneTabs(pane)) {
        if (tab.type === 'agent') keepBriefings.add(briefingKey(worktree.id, tab.id))
      }
    }
    // A worktree may have been removed externally while the app was closed;
    // node-pty throws synchronously on a missing cwd, so skip such Worktrees.
    if (!existsSync(worktree.path)) continue
    // Every PTY below is fresh, so whatever status its tab was left in is
    // stale. Reset before spawning: a launch that fails then reports its own
    // error on top. Boot must not die on one worktree's status write (see safeWrite).
    safeWrite('resume reset status', () => resetWorktree(worktree.id))
    for (const pane of worktree.panes) {
      for (const tab of paneTabs(pane)) {
        // A chat-view agent tab has no PTY; its session starts when it is next used.
        if (!ownsPty(tab)) continue
        try {
          // spawnAgent owns its own error handling; spawnTerminal can throw synchronously.
          startPtyTab(worktree, tab)
        } catch (err) {
          console.error(`failed to respawn ${tab.type} ${tab.id}:`, err)
        }
      }
    }
  }
  // Drop briefing files left behind by tabs/worktrees removed while the app was closed.
  pruneBriefings(keepBriefings)
  prunePastedImages()
}
