/**
 * Agents delegating to agents (docs/agent-delegation-plan.md, phase 1): a
 * parent starts a child with a brief, the child reports back, and Orbital
 * delivers the reports to the parent between its turns.
 *
 * This is the logic, with everything it touches injected: storage, the
 * tabs, their chat sessions, and how a child is opened. `./index.ts` wires it
 * to the running app; tests wire it to fakes. The MCP server (orbital-mcp.ts)
 * only carries the calls in: the per-tab token there is the one identity
 * Orbital can trust, so every method that changes state takes the caller's
 * tab id from it, never from an argument.
 */
import type { ChatOrigin, PermissionMode, TurnItem } from '@shared/chat'
import type {
  Delegation,
  DelegationMessage,
  DelegationMessageKind,
  DelegationSettings,
  TabDelegation,
  TerminalStatus
} from '@shared/types'
import type { QueuedSend, TurnEnd } from '../services/agents/chat/session-service'
import type { DelegationStore } from './store'

/** The providers a child may run on: the ones whose chat sessions take the briefing and the MCP server. */
export const CHILD_PROVIDERS: readonly string[] = ['claude', 'codex']

/** What a child gets back when it tries to put something to the human. */
export const CANT_ASK_USER = "You can't ask the user. Call `report` with `blocked` and your question."

/** Tools a child may not use: they would wait on a human nobody is watching. */
export const CHILD_DENIED_TOOLS: Readonly<Record<string, string>> = {
  AskUserQuestion: CANT_ASK_USER,
  ExitPlanMode: CANT_ASK_USER
}

const MODE_RANK = { default: 0, acceptEdits: 1, auto: 2 } as const

/**
 * The permission mode a child starts in. Children run unattended: Claude in
 * `auto` (the classifier refuses clearly risky actions), Codex in
 * `acceptEdits` (workspace-write, asks to escalate; it has no `auto`). The
 * setting can only tighten that, and nothing here ever yields bypass.
 */
export function childPermissionMode(provider: string, setting: DelegationSettings['childPermissionMode']): PermissionMode {
  const ceiling = provider === 'codex' ? 'acceptEdits' : 'auto'
  return MODE_RANK[setting] < MODE_RANK[ceiling] ? setting : ceiling
}

/** Message kinds that wake their receiver. `progress` waits and rides along with the next wake. */
const WAKES: ReadonlySet<DelegationMessageKind> = new Set(['done', 'blocked', 'failed', 'steer', 'answer'])

/** A turn started by one of these is the parent's business, so its end reports back. */
const DELEGATED_ORIGINS: ReadonlySet<string> = new Set(['delegation-brief', 'steer', 'answer'])

/** Where a tab is and what it is doing, as delegation needs to know it. */
export interface TabFacts {
  tabId: string
  projectId: string
  worktree: string
  repo: string | null
  branch: string
  path: string
  status: TerminalStatus | null
  delegation?: TabDelegation
}

/** A chat session, as far as delegation uses one (ChatSessionService). */
export interface DelegationSession {
  busy(): boolean
  sendWhenIdle(build: () => QueuedSend | null): Promise<boolean>
  interrupt(): Promise<void>
  notice(level: 'info' | 'warn' | 'error', text: string): void
  recentItems(n: number): TurnItem[]
}

/** The `delegate` tool's arguments. */
export interface DelegateArgs {
  brief: string
  /** A repo of the caller's project, by name or id. Default: the caller's repo. */
  repo?: string
  /** An existing worktree of that repo (name, branch or id) to start the child in. */
  worktree?: string
  /** A new worktree's display name. Default: from the brief. */
  name?: string
  /** A new worktree's branch. Default: made from the name. */
  branch?: string
  /** The ref a new branch forks from. */
  base?: string
  /** A configured agent profile. Default: the repo's. */
  agent?: string
}

/** The child, once its tab exists. */
export interface ChildLaunch {
  tabId: string
  worktree: string
  repo: string | null
  branch: string
  path: string
}

export interface DelegationDeps {
  store: DelegationStore
  settings(): DelegationSettings
  tab(tabId: string): TabFacts | undefined
  /** The tab's chat session when it is a chat-view agent tab (made on demand), else undefined. */
  session(tabId: string): DelegationSession | undefined
  /**
   * Check that a child can be started as asked, before any record exists,
   * throwing to say why not. Returns what starts it: open or reuse the
   * worktree and create the child's tab, with `delegation` in its config.
   */
  prepareChild(caller: TabFacts, args: DelegateArgs): Promise<(delegation: TabDelegation) => Promise<ChildLaunch>>
  /** A one-line git summary of a checkout (changes, ahead/behind). */
  gitSummary?(path: string): Promise<string>
  /** Something the renderer shows changed. */
  changed?(): void
}

/** `@3`, `3` or `#3` to 3. */
export function parseHandle(handle: string): number | null {
  const m = /^[@#]?(\d+)$/.exec(String(handle).trim())
  return m ? Number(m[1]) : null
}

export const handleOf = (d: Pick<Delegation, 'seq'>): string => `@${d.seq}`

/** One delegation as the tools and the CLI show it. */
export interface AgentSummary {
  handle: string
  seq: number
  depth: number
  /** The parent's handle, `root` for the agent the human started, or null once that tab is gone. */
  parent: string | null
  worktree: string | null
  repo: string | null
  branch: string | null
  path: string | null
  /** The child tab's live status; null once it is closed. */
  status: TerminalStatus | null
  outcome: Delegation['outcome']
  brief: string
  result: string | null
  lastReport: { kind: DelegationMessageKind; text: string; auto: boolean; at: number } | null
  lastActivity: number
  autoWakes: number
}

/** A delegation with the live facts of its tabs, for listing. */
export function summarize(
  d: Delegation,
  deps: Pick<DelegationDeps, 'store' | 'tab'>
): AgentSummary {
  const child = d.childTabId ? deps.tab(d.childTabId) : undefined
  const parentLink = d.parentTabId ? deps.store.byChildTab(d.parentTabId) : undefined
  const reports = deps.store.messages(d.id).filter((m) => m.direction === 'up')
  const last = reports.at(-1)
  return {
    handle: handleOf(d),
    seq: d.seq,
    depth: d.depth,
    parent: parentLink ? handleOf(parentLink) : d.parentTabId ? 'root' : null,
    worktree: child?.worktree ?? null,
    repo: child?.repo ?? null,
    branch: child?.branch ?? null,
    path: child?.path ?? null,
    status: child?.status ?? null,
    outcome: d.outcome,
    brief: d.brief,
    result: d.result,
    lastReport: last ? { kind: last.kind, text: last.text, auto: last.auto, at: last.createdAt } : null,
    lastActivity: Math.max(d.updatedAt, last?.createdAt ?? 0),
    autoWakes: d.autoWakes
  }
}

/** First line, cut to `max` characters. */
function clip(text: string, max: number): string {
  const one = text.trim().replace(/\s+/g, ' ')
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** A one-line summary of an agent for list_agents. */
export function agentLine(s: AgentSummary): string {
  const where = s.worktree ? `${s.worktree} (${[s.repo, s.branch].filter(Boolean).join(', ')})` : '(tab closed)'
  const state = [s.status ?? 'closed', s.outcome ?? 'open'].join(', ')
  const report = s.lastReport ? ` Last report, ${s.lastReport.kind}: "${clip(s.lastReport.text, 160)}"` : ''
  return `${s.handle} ${where}: ${state}. Brief: "${clip(s.brief, 80)}".${report}`
}

/** How a report reads in the parent's update. */
const VERB: Record<DelegationMessageKind, string> = {
  done: 'finished',
  blocked: 'is blocked',
  failed: 'failed',
  progress: 'reports progress',
  steer: 'says',
  answer: 'answers'
}

/** A quoted report, its later lines indented under the bullet. */
const quote = (text: string): string => `"${text.trim().replace(/\r?\n/g, '\n  ')}"`

export class DelegationService {
  private readonly deps: DelegationDeps
  /** Tabs whose current turn already called `report` (done or blocked): auto-report holds off for them. */
  private readonly reported = new Set<string>()
  /** Receivers told their wake cap is hit, so they are told once until something is delivered. */
  private readonly capNoticed = new Set<string>()

  constructor(deps: DelegationDeps) {
    this.deps = deps
  }

  /* ---- MCP tools ---------------------------------------------------------- */

  /** Start a child on a brief. Returns the tool's reply. */
  async delegate(callerTabId: string, args: DelegateArgs): Promise<string> {
    const caller = this.caller(callerTabId)
    const brief = args.brief?.trim()
    if (!brief) throw new Error('A brief is required: the child sees nothing but it.')
    const limits = this.deps.settings()
    const depth = (caller.delegation?.depth ?? 0) + 1
    const rootTabId = caller.delegation?.rootTabId ?? callerTabId
    if (depth > limits.maxDepth) {
      throw new Error(
        `Can't delegate: the child would be ${depth} levels deep, and the limit is ${limits.maxDepth}. Do this part yourself${caller.delegation ? ', or report it to your parent as blocked' : ''}.`
      )
    }
    const open = this.deps.store.openUnderRoot(rootTabId)
    if (open >= limits.maxChildrenPerRoot) {
      throw new Error(
        `Can't delegate: this tree already has ${open} open agents, the limit. Wait for one to report, or stop one with stop_agent.`
      )
    }
    const start = await this.deps.prepareChild(caller, { ...args, brief })
    // The record first, so the child's tab is created with it in its config.
    const d = this.deps.store.create({ projectId: caller.projectId, parentTabId: callerTabId, rootTabId, depth, brief })
    let child: ChildLaunch
    try {
      child = await start({ id: d.id, parentTabId: callerTabId, rootTabId, depth })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.deps.store.setOutcome(d.id, 'failed', `Could not start: ${message}`)
      this.deps.changed?.()
      throw err
    }
    this.deps.store.setChild(d.id, child.tabId)
    this.deps.changed?.()
    const handle = handleOf(d)
    return [
      `Started ${handle} in worktree ${child.worktree} (repo ${child.repo ?? 'none'}, branch ${child.branch}, path ${child.path}).`,
      'It reports back on its own: end your turn when you have nothing else to do, and its report will arrive as a message.',
      JSON.stringify({ handle, worktree: child.worktree, repo: child.repo, branch: child.branch, path: child.path })
    ].join('\n')
  }

  /** The caller's children, or (`all`) its whole subtree. */
  listAgents(callerTabId: string, args: { all?: boolean } = {}): string {
    const caller = this.caller(callerTabId)
    const list = this.deps.store
      .list(caller.projectId)
      .filter((d) => (args.all ? this.inSubtree(d, callerTabId) : d.parentTabId === callerTabId))
    if (!list.length) return args.all ? 'No agents under you.' : 'You have not delegated to any agents.'
    return list.map((d) => agentLine(summarize(d, this.deps))).join('\n')
  }

  /** One agent in detail: the delegation, its git state, and the end of its transcript. */
  async agentStatus(callerTabId: string, args: { handle: string; items?: number }): Promise<string> {
    const d = this.resolve(callerTabId, args.handle)
    const s = summarize(d, this.deps)
    const lines = [agentLine(s), '', `Brief: ${d.brief}`]
    if (d.result) lines.push('', `Result: ${d.result}`)
    if (s.path && this.deps.gitSummary) {
      const git = await this.deps.gitSummary(s.path).catch((err: unknown) => `unavailable (${String(err)})`)
      lines.push('', `Git: ${git}`)
    }
    const n = Math.min(Math.max(args.items ?? 10, 1), 50)
    const session = d.childTabId ? this.deps.session(d.childTabId) : undefined
    if (session) {
      const items = session.recentItems(n).map(itemLine).filter(Boolean)
      lines.push('', `Last ${items.length} transcript items:`, ...items)
    } else {
      lines.push('', 'No chat transcript: the tab is closed or shows the terminal.')
    }
    return lines.join('\n')
  }

  /** A child reporting to its parent. */
  report(callerTabId: string, args: { kind: 'done' | 'blocked' | 'progress'; text: string }): string {
    const caller = this.caller(callerTabId)
    const link = caller.delegation
    const d = link ? this.deps.store.get(link.id) : undefined
    if (!d) throw new Error("You weren't started by another agent's `delegate`, so there is no parent to report to.")
    const text = args.text?.trim()
    if (!text) throw new Error('A report needs text the parent can act on.')
    // `progress` isn't the turn's answer, so it doesn't stand in for one.
    if (args.kind !== 'progress') this.reported.add(callerTabId)
    this.post(d, args.kind, text, false)
    return args.kind === 'progress'
      ? `Progress noted for your parent. It goes along with your next report.`
      : `Reported ${args.kind} to your parent. End your turn now.`
  }

  /** Interrupt a child and mark it cancelled. */
  async stopAgent(callerTabId: string, args: { handle: string }): Promise<string> {
    const d = this.resolve(callerTabId, args.handle)
    const session = d.childTabId ? this.deps.session(d.childTabId) : undefined
    if (session?.busy()) await session.interrupt()
    this.deps.store.setOutcome(d.id, 'cancelled')
    this.deps.changed?.()
    return `Stopped ${handleOf(d)}. Its worktree and branch are left as they are.`
  }

  /* ---- turn hooks (ChatServiceDeps) -------------------------------------- */

  turnStarted(tabId: string, _origin: ChatOrigin): void {
    this.reported.delete(tabId)
  }

  /**
   * A tab's turn ended. A child's turn that its parent started reports back
   * (unless it already did), and anything waiting for the tab is delivered.
   */
  turnEnded(tabId: string, end: TurnEnd): void {
    const reported = this.reported.has(tabId)
    this.reported.delete(tabId)
    const link = this.deps.tab(tabId)?.delegation
    const d = link ? this.deps.store.get(link.id) : undefined
    if (d && DELEGATED_ORIGINS.has(end.origin)) {
      if (end.state === 'done' && !reported) {
        // The parent must never be left waiting because the model forgot to report.
        const text = end.lastMessage ?? '(It ended its turn without writing anything.)'
        this.post(d, text.trimEnd().endsWith('?') ? 'blocked' : 'done', text, true)
      } else if (end.state === 'error') {
        this.post(d, 'failed', end.error ?? 'Its turn ended in an error.', true)
      }
    }
    // An interrupted turn was stopped on purpose (by the human, a view switch,
    // stop_agent): don't start another behind it. What waits goes with the next send.
    if (end.state !== 'interrupted') void this.deliver(tabId)
  }

  /** Everything waiting for a tab, to go along with the human's message. Wakes caps don't apply: a human sent it. */
  pendingUpdates(tabId: string): { text: string; sent(): void } | null {
    const inbox = this.deps.store.inbox(tabId)
    if (!inbox.length) return null
    return {
      text: this.formatInbox(inbox),
      sent: () => {
        this.deps.store.markDelivered(inbox.map((m) => m.id))
        this.capNoticed.delete(tabId)
        this.deps.changed?.()
      }
    }
  }

  /**
   * Deliver a tab's inbox now if it is idle and something in it wakes. Busy,
   * it goes when the running turn ends; in the terminal view or closed, it
   * waits. Resolves whether a message went.
   */
  async deliver(tabId: string): Promise<boolean> {
    const session = this.deps.session(tabId)
    if (!session || session.busy()) return false
    try {
      return await session.sendWhenIdle(() => this.wake(tabId))
    } catch {
      // The session couldn't start or send; the messages stay in the inbox.
      return false
    }
  }

  /* ---- internals ---------------------------------------------------------- */

  private caller(tabId: string): TabFacts {
    const tab = this.deps.tab(tabId)
    if (!tab) throw new Error('This tab is closed.')
    return tab
  }

  /** A handle in the caller's project, which must be under the caller. */
  private resolve(callerTabId: string, handle: string): Delegation {
    const caller = this.caller(callerTabId)
    const seq = parseHandle(handle)
    const d = seq === null ? undefined : this.deps.store.bySeq(caller.projectId, seq)
    if (!d || !this.inSubtree(d, callerTabId)) {
      throw new Error(`No agent ${seq === null ? handle : `@${seq}`} under you. list_agents shows yours.`)
    }
    return d
  }

  /** Whether `d` was started by `tabId` or by one of its descendants. */
  private inSubtree(d: Delegation, tabId: string): boolean {
    let cur: Delegation | undefined = d
    // Bounded: a tree is never deeper than the depth limit, and this must not spin on bad data.
    for (let hops = 0; cur && hops < 64; hops++) {
      if (cur.parentTabId === tabId) return true
      if (!cur.parentTabId) return false
      cur = this.deps.store.byChildTab(cur.parentTabId)
    }
    return false
  }

  /** Record a report going up, settle the outcome, and try to deliver it. */
  private post(d: Delegation, kind: 'done' | 'blocked' | 'failed' | 'progress', text: string, auto: boolean): void {
    this.deps.store.addMessage({ delegationId: d.id, direction: 'up', kind, text, auto })
    // A stopped child's late words still reach the parent, but it stays stopped.
    if (kind !== 'progress' && d.outcome !== 'cancelled') {
      this.deps.store.setOutcome(d.id, kind === 'done' ? 'reported' : kind, text)
    }
    this.deps.changed?.()
    if (d.parentTabId) void this.deliver(d.parentTabId)
  }

  /** The automatic delivery for a tab, if its inbox has something that wakes and the caps allow it. */
  private wake(tabId: string): QueuedSend | null {
    const inbox = this.deps.store.inbox(tabId)
    const waking = [...new Set(inbox.filter((m) => WAKES.has(m.kind)).map((m) => m.delegationId))]
    if (!waking.length) return null
    const capped = this.capReason(waking)
    if (capped) {
      this.noticeCap(tabId, capped)
      return null
    }
    return {
      input: { text: this.formatInbox(inbox), origin: 'agent-update' },
      sent: () => {
        this.deps.store.markDelivered(inbox.map((m) => m.id))
        for (const id of waking) this.deps.store.addWake(id)
        this.capNoticed.delete(tabId)
        this.deps.changed?.()
      }
    }
  }

  /** Why the wake caps forbid waking for these delegations, or null if they allow it. */
  private capReason(delegationIds: string[]): { reason: string; rootTabId: string | null } | null {
    const limits = this.deps.settings()
    for (const id of delegationIds) {
      const d = this.deps.store.get(id)
      if (!d) continue
      if (d.autoWakes >= limits.maxWakesPerDelegation) {
        return {
          reason: `${handleOf(d)} has woken its parent ${d.autoWakes} time${d.autoWakes === 1 ? '' : 's'}, the limit for one agent`,
          rootTabId: d.rootTabId
        }
      }
      const wakes = d.rootTabId ? this.deps.store.rootWakes(d.rootTabId) : 0
      if (wakes >= limits.maxWakesPerRoot) {
        return { reason: `this tree of agents has used its ${wakes} automatic wake${wakes === 1 ? '' : 's'}`, rootTabId: d.rootTabId }
      }
    }
    return null
  }

  /** Tell the human (in the receiver, and in the root if that is elsewhere) that delivery waits on them. */
  private noticeCap(tabId: string, capped: { reason: string; rootTabId: string | null }): void {
    if (this.capNoticed.has(tabId)) return
    this.capNoticed.add(tabId)
    this.deps
      .session(tabId)
      ?.notice('warn', `Updates from agents are waiting, but automatic delivery is paused: ${capped.reason}. Send a message here to deliver them and carry on.`)
    if (capped.rootTabId && capped.rootTabId !== tabId) {
      const where = this.deps.tab(tabId)
      this.deps
        .session(capped.rootTabId)
        ?.notice(
          'warn',
          `Automatic delivery is paused: ${capped.reason}. Updates are waiting in ${where ? `the agent in ${where.worktree}` : 'another agent'}; send a message there to deliver them.`
        )
    }
  }

  /** One message carrying a tab's whole inbox (the format in docs/agent-delegation-plan.md §4). */
  private formatInbox(inbox: DelegationMessage[]): string {
    const up = inbox.filter((m) => m.direction === 'up')
    const down = inbox.filter((m) => m.direction === 'down')
    const sections: string[] = []
    if (up.length) {
      const lines = up.map((m) => {
        const d = this.deps.store.get(m.delegationId)
        const child = d?.childTabId ? this.deps.tab(d.childTabId) : undefined
        const where = child ? ` (${[child.worktree, child.repo].filter(Boolean).join(', ')})` : ''
        const auto = m.auto && m.kind !== 'failed' ? ' (from its last message)' : ''
        return `- ${d ? handleOf(d) : 'An agent'}${where} ${VERB[m.kind]}${auto}: ${quote(m.text)}`
      })
      sections.push(['[Orbital] Updates from your agents:', ...lines].join('\n'))
    }
    if (down.length) {
      sections.push(['[Orbital] From your parent agent:', ...down.map((m) => `- ${m.kind}: ${quote(m.text)}`)].join('\n'))
    }
    return sections.join('\n\n')
  }
}

/** A transcript item as one line of agent_status. */
function itemLine(item: TurnItem): string {
  switch (item.kind) {
    case 'user':
      return `user${item.origin && item.origin !== 'human' ? ` (${item.origin})` : ''}: ${clip(item.text, 300)}`
    case 'assistant':
      return `assistant: ${clip(item.markdown, 600)}`
    case 'tool':
      return `tool ${item.tool} (${item.status})${item.title ? `: ${clip(item.title, 160)}` : ''}`
    case 'notice':
      return `notice (${item.level}): ${clip(item.text, 200)}`
    case 'plan':
      return `plan: ${item.entries.map((e) => `[${e.status}] ${e.text}`).join('; ')}`
    default:
      return ''
  }
}
