/**
 * Delegation wired to the running app: the SQLite store, the tabs, the chat
 * sessions, worktree creation. The logic lives in ./service.ts.
 *
 * The chat modules and this one import each other, so everything here that
 * reaches into them does it inside a function, never at load time; tabs.ts
 * and worktree-lifecycle.ts are imported late for the same reason.
 */
import type { PermissionMode } from '@shared/chat'
import { resolveAgentRef, type ChildrenOnClose, type Tab, type TabConfig, type TabDelegation, type Worktree } from '@shared/types'
import { runtime, tables } from '../runtime'
import { getSettings } from '../services/settings'
import { getProvider } from '../services/agents/provider'
import { git } from '../services/git'
import { logger } from '../services/logger'
import { agentTabConfig } from '../agent-tab'
import { chatSession, recentChatItems } from '../services/agents/chat/sessions'
import type { DelegationTools } from '../services/agents/chat/orbital-mcp'
import { tabFacts } from './facts'
import { childBriefing, PARENT_BRIEFING } from './briefing'
import {
  CHILD_DENIED_TOOLS,
  CHILD_PROVIDERS,
  DelegationService,
  childPermissionMode,
  handleOf,
  type DelegateArgs,
  type TabFacts,
  type WorktreeFacts
} from './service'

let service: DelegationService | null = null

/** The app's delegation service, made on first use. */
export function delegation(): DelegationService {
  service ??= new DelegationService({
    store: tables.delegations,
    settings: () => getSettings().delegation,
    tab: tabFacts,
    session: (tabId) => {
      const tab = tables.tabs.get(tabId)
      // A tab in the terminal view can't take a message: its inbox waits.
      if (!tab || tab.type !== 'agent' || tab.config.view !== 'chat') return undefined
      return chatSession(tabId)
    },
    prepareChild,
    gitSummary,
    worktreeOf,
    removeWorktree: async (worktreeId, { force }) => {
      const { removeWorktree } = await import('../worktree-lifecycle')
      // The checkout goes too, as the rail's "delete" does; the branch stays.
      await removeWorktree(worktreeId, { removeWorktree: true, force })
    },
    isClean: async (path) => (await git.status(path)).clean,
    isMerged: (path, branch, into) => git.isAncestor(path, branch, into),
    changed: () => runtime.broadcastState()
  })
  return service
}

/** The delegation tools of the Orbital MCP server, bound to the tab whose token called them. */
export function delegationToolsFor(tab: Pick<Tab, 'id' | 'config'>): DelegationTools {
  const d = delegation()
  return {
    canReport: !!tab.config.delegation,
    delegate: (args) => d.delegate(tab.id, args),
    listAgents: (args) => d.listAgents(tab.id, args),
    agentStatus: (args) => d.agentStatus(tab.id, args),
    report: (args) => d.report(tab.id, args),
    stopAgent: (args) => d.stopAgent(tab.id, args),
    messageAgent: (args) => d.messageAgent(tab.id, args),
    removeWorktree: (args) => d.removeWorktree(tab.id, args)
  }
}

/** The worktree a tab is in, with the agent tabs in it (DelegationDeps.worktreeOf). */
function worktreeOf(tabId: string): WorktreeFacts | undefined {
  const tab = tables.tabs.get(tabId)
  const wt = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  if (!wt) return undefined
  const root = wt.repoId ? tables.worktrees.list().find((w) => w.repoId === wt.repoId && w.kind === 'root') : undefined
  return {
    id: wt.id,
    kind: wt.kind,
    name: wt.name,
    path: wt.path,
    branch: wt.branch,
    repoId: wt.repoId,
    repo: wt.repoId ? (tables.repos.get(wt.repoId)?.name ?? null) : null,
    repoBranch: root?.branch ?? null,
    agentTabIds: wt.panes.flatMap((p) => p.tabs).filter((t) => t.type === 'agent').map((t) => t.id)
  }
}

/**
 * An agent tab is about to be removed (closed, its pane closed, its worktree
 * removed). Its place in any tree is settled first, while its row and its
 * chat log still exist: see DelegationService.tabClosing. Never throws: a
 * close must not fail on delegation's account.
 */
export function delegationTabClosing(tabId: string, children: ChildrenOnClose = 'orphan'): void {
  try {
    // Only a delegated child leaves a snapshot behind: skip folding the log of any other tab.
    const transcript = tables.delegations.byChildTab(tabId) ? recentChatItems(tabId, 20) : []
    delegation().tabClosing(tabId, { children, transcript })
  } catch (err) {
    logger.error('delegation: settling a closing tab failed', { tab: tabId, error: String(err) })
  }
}

/** Restart reconciliation (DelegationService.reconcile), once the app is up. Never throws. */
export async function reconcileDelegations(): Promise<void> {
  try {
    await delegation().reconcile()
  } catch (err) {
    logger.error('delegation: restart reconciliation failed', { error: String(err) })
  }
}

/**
 * What a chat session's start takes from delegation: for a child, its
 * permission mode (set explicitly, never inherited) and the tools it may not
 * use; for every agent with the MCP server, the briefing.
 */
export function delegationStart(
  tab: Pick<Tab, 'config'>,
  provider: string,
  hasMcp: boolean
): { permissionMode?: PermissionMode; deniedTools?: Record<string, string>; briefing: string } {
  const link = tab.config.delegation
  const parts: string[] = []
  if (hasMcp) parts.push(PARENT_BRIEFING)
  if (!link) return { briefing: parts.join('\n\n') }
  const record = tables.delegations.get(link.id)
  const parentLink = tables.delegations.byChildTab(link.parentTabId)
  const parentTab = tabFacts(link.parentTabId)
  const parent = parentLink
    ? handleOf(parentLink)
    : `the agent in worktree ${parentTab?.worktree ?? '(closed)'}${parentTab?.repo ? ` of ${parentTab.repo}` : ''}`
  parts.unshift(childBriefing({ handle: record ? handleOf(record) : 'a delegated agent', parent }))
  return {
    permissionMode: childPermissionMode(provider, getSettings().delegation.childPermissionMode),
    deniedTools: { ...CHILD_DENIED_TOOLS },
    briefing: parts.join('\n\n')
  }
}

/** A worktree name from the brief's first words, when the parent gave none. */
export function nameFromBrief(brief: string): string {
  const words = (brief.split(/\r?\n/)[0] ?? '').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean)
  let name = ''
  for (const w of words.slice(0, 6)) {
    if ((name + ' ' + w).trim().length > 40) break
    name = (name + ' ' + w).trim()
  }
  return name || `agent-${Date.now()}`
}

/** Resolve where and on what a child starts; see DelegationDeps.prepareChild. */
async function prepareChild(caller: TabFacts, args: DelegateArgs) {
  const project = tables.projects.get(caller.projectId)
  if (!project) throw new Error("This tab's project is gone.")
  const repos = tables.repos.list().filter((r) => r.projectId === project.id)
  const names = repos.map((r) => r.name).join(', ')
  const callerTab = tables.tabs.get(caller.tabId)
  const callerWorktree = callerTab ? tables.worktrees.get(callerTab.worktreeId) : undefined
  const ref = args.repo?.trim()
  const repo = ref
    ? repos.find((r) => r.id === ref || r.name.toLowerCase() === ref.toLowerCase())
    : callerWorktree?.repoId
      ? tables.repos.get(callerWorktree.repoId)
      : repos.length === 1
        ? repos[0]
        : undefined
  if (!repo) {
    throw new Error(ref ? `No repo '${ref}' in project ${project.name} (repos: ${names}).` : `Say which repo with \`repo\`: one of ${names}.`)
  }

  // Throws for a profile that doesn't exist (naming the ones that do).
  const config = agentTabConfig(repo.id, { agent: args.agent, prompt: args.brief })
  const agents = getSettings().agents
  const provider = getProvider(resolveAgentRef(agents, config.agentId, undefined, repo.defaultAgentId)?.provider)
  if (!CHILD_PROVIDERS.includes(provider.id)) {
    const usable = agents.filter((a) => CHILD_PROVIDERS.includes(a.provider)).map((a) => a.name)
    throw new Error(
      `${provider.displayName} can't run a delegated agent: children run on Claude or Codex, whose chat sessions take the briefing and the Orbital tools.` +
        (usable.length ? ` Pass \`agent\` as one of: ${usable.join(', ')}.` : '')
    )
  }

  let existing: Worktree | undefined
  const wref = args.worktree?.trim()
  if (wref) {
    const inRepo = tables.worktrees.list().filter((w) => w.repoId === repo.id)
    const hits = inRepo.filter((w) => w.id === wref || w.name.toLowerCase() === wref.toLowerCase() || w.branch === wref)
    if (hits.length !== 1) {
      throw new Error(
        hits.length ? `Worktree '${wref}' is ambiguous in ${repo.name}.` : `No worktree '${wref}' in ${repo.name} (${inRepo.map((w) => w.name).join(', ')}).`
      )
    }
    existing = hits[0]
  }

  return async (link: TabDelegation) => {
    // Chat whatever the default view: only a chat session gets the briefing and the tools.
    const child: Pick<TabConfig, 'view' | 'delegation'> = { view: 'chat', delegation: link }
    if (existing) {
      const { createTabInWorktree } = await import('../tabs')
      const tab = createTabInWorktree(existing.id, null, 'agent', { ...config, ...child })
      runtime.broadcastState()
      return { tabId: tab.id, worktree: existing.name, repo: repo.name, branch: existing.branch, path: existing.path }
    }
    const { createWorktree } = await import('../worktree-lifecycle')
    const wt = await createWorktree({
      repoId: repo.id,
      name: args.name?.trim() || nameFromBrief(args.brief),
      branch: args.branch?.trim() || undefined,
      baseRef: args.base?.trim() || undefined,
      agent: { agent: args.agent, prompt: args.brief },
      agentTab: child
    })
    const tab = wt.panes.flatMap((p) => p.tabs).find((t) => t.config.delegation?.id === link.id)
    if (!tab) {
      logger.warn('delegation: worktree opened without its agent', { worktree: wt.name })
      throw new Error(`Opened worktree ${wt.name} (${wt.path}), but the agent could not start in it.`)
    }
    return { tabId: tab.id, worktree: wt.name, repo: repo.name, branch: wt.branch, path: wt.path, createdWorktreeId: wt.id }
  }
}

async function gitSummary(path: string): Promise<string> {
  const s = await git.status(path)
  const changed = s.staged.length + s.unstaged.length
  const files = changed ? `${changed} uncommitted file${changed === 1 ? '' : 's'}` : 'no uncommitted changes'
  const remote = s.upstream ? `${s.ahead} ahead, ${s.behind} behind ${s.upstream}` : 'no upstream (not pushed)'
  return `on ${s.branch || '(detached)'}; ${files}; ${remote}`
}

export type { DelegateArgs }
