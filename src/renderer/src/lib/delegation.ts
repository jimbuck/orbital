import { providerLabel, resolveAgentRef } from '@shared/types'
import type { DelegationOutcome, DelegationView, Repo, Tab, TerminalStatus, Worktree } from '@shared/types'
import type { TurnItem } from '@shared/chat'
import { useStore, type Store } from '@renderer/store'
import { fireAndForget } from './bridge'
import { settingOf } from './settings'

/**
 * Agents delegating to agents, as the renderer reads them
 * (docs/agent-delegation-plan.md §8): the tree under a tab, where a child
 * lives, how a row's state reads, and the text Orbital writes into a
 * conversation when reports and steers are delivered. Everything but
 * {@link jumpToTab} is pure.
 */

/** A delegation's short handle, as the agents themselves say it. */
export const handleOf = (seq: number): string => `@${seq}`

/**
 * Whether a delegation still has a child to stop or leave running: open,
 * blocked (not final: an answered child carries on) or orphaned (still
 * running, under an heir).
 */
export function isOpenOutcome(outcome: DelegationOutcome | null): boolean {
  return outcome === null || outcome === 'blocked' || outcome === 'orphaned'
}

/** The open children a tab started (or inherited), by handle. */
export function openChildrenOf(agents: readonly DelegationView[], tabId: string): DelegationView[] {
  return agents.filter((a) => a.parentTabId === tabId && isOpenOutcome(a.outcome)).sort((a, b) => a.seq - b.seq)
}

export interface AgentNode {
  agent: DelegationView
  /** 0 for a direct child of the tab the tree hangs from. */
  level: number
}

/**
 * Every agent under `tabId`, parents before their children and siblings by
 * handle. For a tree's root, an agent with no living parent left (its record
 * outlived the tab that started it) is listed at the end rather than lost.
 */
export function subtreeOf(agents: readonly DelegationView[], tabId: string): AgentNode[] {
  const byParent = new Map<string, DelegationView[]>()
  for (const a of agents) {
    if (!a.parentTabId) continue
    const list = byParent.get(a.parentTabId)
    if (list) list.push(a)
    else byParent.set(a.parentTabId, [a])
  }
  const out: AgentNode[] = []
  const seen = new Set<string>()
  const walk = (parent: string, level: number): void => {
    for (const a of (byParent.get(parent) ?? []).sort((x, y) => x.seq - y.seq)) {
      if (seen.has(a.id)) continue
      seen.add(a.id)
      out.push({ agent: a, level })
      if (a.childTabId) walk(a.childTabId, level + 1)
    }
  }
  walk(tabId, 0)
  for (const a of agents) {
    if (a.rootTabId === tabId && !seen.has(a.id)) out.push({ agent: a, level: 0 })
  }
  return out
}

/** Where an agent's tab lives, for a row and for jumping to it. */
export interface TabPlace {
  tab: Tab
  worktree: Worktree
  paneId: string
  /** The repo's name; null in a project's folder session. */
  repo: string | null
}

export function placeOfTab(worktrees: readonly Worktree[], repos: readonly Repo[], tabId: string | null): TabPlace | null {
  if (!tabId) return null
  for (const worktree of worktrees) {
    for (const pane of worktree.panes) {
      const tab = pane.tabs.find((t) => t.id === tabId)
      if (tab) {
        const repo = worktree.repoId ? (repos.find((r) => r.id === worktree.repoId)?.name ?? null) : null
        return { tab, worktree, paneId: pane.id, repo }
      }
    }
  }
  return null
}

/**
 * Bring a tab on screen: its Worktree into the pane area, and the tab to the
 * front of its pane. False when the tab is gone.
 */
export function jumpToTab(tabId: string): boolean {
  const s = useStore.getState()
  const place = placeOfTab(s.worktrees, s.repos, tabId)
  if (!place) return false
  if (s.activeWorktreeId !== place.worktree.id) s.setActiveWorktree(place.worktree.id)
  s.setActivePane(place.worktree.id, place.paneId)
  fireAndForget(window.orbital.setActiveTab(place.paneId, tabId))
  return true
}

/**
 * How to name an agent tab to the human, and where to go when they click the
 * name. A delegated child goes by its handle; the agent the human started has
 * none, so it goes by its tab and Worktree ("Claude in orbital"). `tabId` is
 * null, and `label` empty, once the tab is closed.
 */
export interface AgentRef {
  label: string
  tabId: string | null
}

const GONE: AgentRef = { label: '', tabId: null }

export function agentRefOf(s: Pick<Store, 'worktrees' | 'repos' | 'delegations' | 'settings'>, tabId: string | null): AgentRef {
  const place = placeOfTab(s.worktrees, s.repos, tabId)
  if (!place || !tabId) return GONE
  const own = s.delegations.agents.find((a) => a.childTabId === tabId)
  if (own) return { label: handleOf(own.seq), tabId }
  const { tab, worktree } = place
  const defaultAgentId = s.repos.find((r) => r.id === worktree.repoId)?.defaultAgentId
  const agent = resolveAgentRef(settingOf(s.settings, 'agents'), tab.config.agentId, tab.config.agentProvider, defaultAgentId)
  const name = tab.config.title || tab.config.autoTitle || agent?.name || providerLabel(tab.config.agentId || tab.config.agentProvider || 'claude')
  return { label: `${name} in ${worktree.name}`, tabId }
}

/** How a delegation ended, in a word; null while it is open. */
export function outcomeLabel(outcome: DelegationOutcome | null): string | null {
  switch (outcome) {
    case 'reported':
      return 'done'
    case 'blocked':
      return 'blocked'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'stopped'
    case 'orphaned':
      return 'orphaned'
    default:
      return null
  }
}

/**
 * The dot an agent's row carries: its tab's live status, which is the truth
 * about what it is doing right now. Two readings on top of that: an agent at
 * rest that reported is done, and one whose tab is closed is at rest.
 */
export function agentDot(agent: Pick<DelegationView, 'childStatus' | 'outcome'>): TerminalStatus {
  const live = agent.childStatus ?? 'idle'
  if (live === 'idle' && agent.outcome === 'reported') return 'done'
  return live
}

/**
 * The first line of a report, for a row that has one line to give it. Agents
 * write markdown, and a row shows text: the marks that would only be noise in
 * one line (a heading's hashes, a bullet, backticks, emphasis, a link's
 * target) are dropped.
 */
export function firstLine(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  return line
    .replace(/^(#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .trim()
}

/* ---- What Orbital writes into a conversation ------------------------------ */

export type UpdateKind = 'done' | 'blocked' | 'failed' | 'progress'

/** One child's report, as delivered to its parent. */
export interface AgentUpdate {
  /** `@3`, or null when main no longer knew which agent it was. */
  handle: string | null
  /** The child's worktree and repo, as main wrote them: "api-auth, raptor". */
  where: string | null
  kind: UpdateKind
  /** Written by Orbital from the child's last message, not by a `report` call. */
  auto: boolean
  text: string
}

/** One message down from the parent: a steer, or the answer to a question. */
export interface ParentMessage {
  kind: 'steer' | 'answer'
  text: string
}

export interface AgentTraffic {
  updates: AgentUpdate[]
  fromParent: ParentMessage[]
}

const UP_HEADER = '[Orbital] Updates from your agents:'
const DOWN_HEADER = '[Orbital] From your parent agent:'
const VERB_KIND: Record<string, UpdateKind> = {
  finished: 'done',
  'is blocked': 'blocked',
  failed: 'failed',
  'reports progress': 'progress'
}
const UP_LINE = /^- (@\d+|An agent)(?: \((.*?)\))? (finished|is blocked|failed|reports progress)( \(from its last message\))?: "/
const DOWN_LINE = /^- (steer|answer): "/

/**
 * Read a delivery back into its parts. The text is what main's `formatInbox`
 * wrote (delegation/service.ts): a header per direction, a bullet per message,
 * the message quoted with its later lines indented two spaces. Null for
 * anything that is not exactly that, so the caller can show the text as it is.
 */
export function parseAgentTraffic(text: string): AgentTraffic | null {
  const out: AgentTraffic = { updates: [], fromParent: [] }
  let section: 'up' | 'down' | null = null
  /** The entry being read, whose text may run over the lines that follow. */
  let open: { text: string } | null = null
  const close = (): boolean => {
    if (!open) return true
    if (!open.text.endsWith('"')) return false
    open.text = open.text.slice(0, -1)
    open = null
    return true
  }
  for (const line of text.split('\n')) {
    if (line === UP_HEADER || line === DOWN_HEADER) {
      if (!close()) return null
      section = line === UP_HEADER ? 'up' : 'down'
      continue
    }
    if (line.startsWith('  ') && open) {
      open.text += `\n${line.slice(2)}`
      continue
    }
    // The blank line between the two sections.
    if (line === '' && open) {
      if (!close()) return null
      section = null
      continue
    }
    if (section === 'up') {
      const m = UP_LINE.exec(line)
      if (!m || !close()) return null
      const entry: AgentUpdate = {
        handle: m[1].startsWith('@') ? m[1] : null,
        where: m[2] ?? null,
        kind: VERB_KIND[m[3]],
        auto: !!m[4],
        text: line.slice(m[0].length)
      }
      out.updates.push(entry)
      open = entry
      continue
    }
    if (section === 'down') {
      const m = DOWN_LINE.exec(line)
      if (!m || !close()) return null
      const entry: ParentMessage = { kind: m[1] as ParentMessage['kind'], text: line.slice(m[0].length) }
      out.fromParent.push(entry)
      open = entry
      continue
    }
    return null
  }
  if (!close()) return null
  return out.updates.length + out.fromParent.length > 0 ? out : null
}

/**
 * The agent a `delegate` tool call started, read from what the tool answered
 * ("Started @3 in worktree api-auth (repo ...)."). Null for any other call,
 * and for a delegate that has not come back or was refused.
 */
export function delegatedTo(item: Extract<TurnItem, { kind: 'tool' }>): { handle: string; worktree: string } | null {
  if (!/^(mcp__orbital__)?delegate$/.test(item.tool)) return null
  if (item.status !== 'ok' || item.output?.isError) return null
  const m = /^Started (@\d+) in worktree (.+?) \(repo /.exec(item.output?.text ?? '')
  return m ? { handle: m[1], worktree: m[2] } : null
}
