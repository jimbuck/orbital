/**
 * Agents delegating to agents (docs/agent-delegation-plan.md, phases 1 and 2):
 * a parent starts a child with a brief, the child reports back, and Orbital
 * delivers the reports to the parent between its turns. A parent can steer a
 * child or answer what it is stuck on; a child waiting on a request wakes its
 * parent; closing tabs and restarting the app leave every tree in a state
 * that still delivers.
 *
 * This is the logic, with everything it touches injected: storage, the
 * tabs, their chat sessions, and how a child is opened. `./index.ts` wires it
 * to the running app; tests wire it to fakes. The MCP server (orbital-mcp.ts)
 * only carries the calls in: the per-tab token there is the one identity
 * Orbital can trust, so every method that changes state takes the caller's
 * tab id from it, never from an argument.
 */
import { isAbsolute, relative, resolve } from 'node:path'
import type { ChatAnswer, ChatOrigin, ChatRequest, PermissionMode, PermissionRequest, TurnItem } from '@shared/chat'
import type {
  ChildrenOnClose,
  Delegation,
  DelegationMessage,
  DelegationMessageKind,
  DelegationSettings,
  DelegationWorktreesRemoved,
  MergedChildWorktree,
  TabDelegation,
  TerminalStatus,
  WorktreeKind
} from '@shared/types'
import type { QueuedSend, TurnEnd } from '../services/agents/chat/session-service'
import { isOpen, type DelegationStore } from './store'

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
  /** Requests the agent is waiting on, oldest first. */
  openRequests(): ChatRequest[]
  respond(requestId: string, answer: ChatAnswer): Promise<void>
  readonly provider: string
  permissionMode(): PermissionMode | undefined
  /** The last turn was cut off by the app going away (see ChatSessionService). */
  interruptedByRestart(): boolean
}

/** The one steer a child cut off by a restart gets (docs/agent-delegation-plan.md §6). */
export const RESTART_STEER = 'You were interrupted by an app restart. Continue.'

/** How many transcript items a closing child leaves on its delegation. */
const SNAPSHOT_ITEMS = 10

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
  /** The worktree's id when it was opened for this child (not an existing one it was started in). */
  createdWorktreeId?: string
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
  /** The worktree a tab is in, for removing child worktrees (docs/agent-delegation-plan.md §9). */
  worktreeOf?(tabId: string): WorktreeFacts | undefined
  /**
   * Remove a worktree and its checkout through the cockpit's own path
   * (worktree-lifecycle's removeWorktree): it refuses uncommitted changes
   * unless forced, and keeps the branch.
   */
  removeWorktree?(worktreeId: string, opts: { force: boolean }): Promise<void>
  /** Whether a checkout has no uncommitted changes. */
  isClean?(path: string): Promise<boolean>
  /** Whether `branch` is merged into `into` (an ancestor of it), asked in the checkout at `path`. */
  isMerged?(path: string, branch: string, into: string): Promise<boolean>
  /** Something the renderer shows changed. */
  changed?(): void
}

/** A worktree as removing a child's needs to know it. */
export interface WorktreeFacts {
  id: string
  kind: WorktreeKind
  name: string
  path: string
  branch: string
  repoId: string | null
  repo: string | null
  /** The branch of its repo's root checkout: where children fork from by default. */
  repoBranch: string | null
  /** Every agent tab in it. */
  agentTabIds: string[]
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
  /** Requests (see requestKey) whose parent was already woken: a request wakes it once. */
  private readonly notified = new Set<string>()
  /** The origin of each tab's running turn. */
  private readonly turnOrigins = new Map<string, ChatOrigin>()
  /** The messages each tab's running turn carried: back to the inbox if that turn errors. */
  private readonly carried = new Map<string, string[]>()
  /** How each tab's last turn ended, for a send told it went out after its turn had already ended. */
  private readonly lastEnd = new Map<string, TurnEnd['state']>()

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
    // From the row, not the tab's config: the row's root goes NULL when the
    // root tab closes, and the config's id would then point at no tab. An
    // orphan whose root is gone heads its own tree from here down.
    const own = caller.delegation ? this.deps.store.get(caller.delegation.id) : undefined
    const rootTabId = own?.rootTabId ?? callerTabId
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
    this.deps.store.setChild(d.id, child.tabId, child.createdWorktreeId ?? null)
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
    } else if (d.transcript) {
      lines.push('', 'Its tab is closed. Its last transcript items, saved as it closed:', d.transcript)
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
    await this.cancel(d)
    this.deps.changed?.()
    return `Stopped ${handleOf(d)}. Its worktree and branch are left as they are.`
  }

  /**
   * Remove the worktree a child ran in (docs/agent-delegation-plan.md §9):
   * only a child's under the caller, and only one delegation opened for a
   * child in the caller's subtree (never one an agent was merely started in),
   * never a root checkout or the caller's own, and not one holding agents
   * from outside the caller's subtree. Its
   * agents are stopped first; an open delegation ends `cancelled`, a settled
   * one keeps its outcome. The branch is kept. Uncommitted changes refuse
   * unless `force`, checked before anything is stopped.
   */
  async removeWorktree(callerTabId: string, args: { handle: string; force?: boolean }): Promise<string> {
    const d = this.resolve(callerTabId, args.handle)
    const handle = handleOf(d)
    const { worktreeOf, removeWorktree } = this.deps
    if (!worktreeOf || !removeWorktree) throw new Error("Removing worktrees isn't available here.")
    // The child's tab is the only link from a delegation to its worktree.
    const wt = d.childTabId ? worktreeOf(d.childTabId) : undefined
    if (!wt) {
      throw new Error(`${handle}'s tab is closed, so Orbital can't tell which worktree was its. The human can remove it from the rail.`)
    }
    if (wt.kind !== 'linked') throw new Error(`${handle} runs in ${wt.name}, a root checkout, which is never removed.`)
    if (worktreeOf(callerTabId)?.id === wt.id) throw new Error(`${wt.name} is your own worktree; you can't remove it from inside.`)
    if (!this.openedUnder(wt.id, callerTabId)) {
      throw new Error(`${wt.name} wasn't opened by a delegation under you (${handle} was started in it), so it isn't yours to remove.`)
    }
    const strangers = wt.agentTabIds.filter((t) => !this.underCaller(t, callerTabId))
    if (strangers.length) {
      throw new Error(`${wt.name} also holds ${strangers.length === 1 ? 'an agent' : 'agents'} not under you, so it isn't yours to remove.`)
    }
    const force = args.force === true
    // Checked before anything is stopped, so a refusal leaves the child running.
    if (!force && this.deps.isClean && !(await this.deps.isClean(wt.path))) {
      throw new Error(`${wt.name} has uncommitted changes. Have ${handle} commit them, or pass force: true to discard them.`)
    }
    const cancelled: { id: string; outcome: Delegation['outcome'] }[] = []
    for (const tabId of wt.agentTabIds) {
      const own = this.deps.store.byChildTab(tabId)
      if (!own) continue
      // Settled first, so closing the tab doesn't read as the child being closed on its parent.
      if (isOpen(own.outcome)) {
        cancelled.push({ id: own.id, outcome: own.outcome })
        await this.cancel(own)
      } else await this.interrupt(own)
    }
    this.deps.changed?.()
    try {
      await removeWorktree(wt.id, { force })
    } catch (err) {
      // Nothing was removed: what was cancelled for it is open again. An
      // interrupt can't be undone, but message_agent carries an agent on.
      for (const own of cancelled) this.deps.store.setOutcome(own.id, own.outcome)
      this.deps.changed?.()
      const why = err instanceof Error ? err.message : String(err)
      throw new Error(
        `Couldn't remove ${wt.name}: ${why}${cancelled.length ? ` Its agents were interrupted, but their delegations are still open; message_agent carries them on.` : ''}`
      )
    }
    return `Removed worktree ${wt.name} (${handle}). Its branch ${wt.branch} is kept.`
  }

  /**
   * A root's child worktrees that can go without losing anything: each one a
   * worktree the tree opened for a child that has settled, idle, holding no
   * agents from elsewhere,
   * with no uncommitted changes and its branch merged into the root's branch
   * (same repo) or its repo's root checkout branch. Git runs on every call,
   * so the renderer asks for it when it offers the cleanup, not per broadcast.
   */
  async mergedChildWorktrees(rootTabId: string): Promise<MergedChildWorktree[]> {
    const { worktreeOf, isClean, isMerged } = this.deps
    const rootFacts = this.deps.tab(rootTabId)
    if (!worktreeOf || !isClean || !isMerged || !rootFacts) return []
    const root = worktreeOf(rootTabId)
    const all = this.deps.store.list(rootFacts.projectId).filter((d) => d.rootTabId === rootTabId)
    const tree = new Set(all.flatMap((d) => (d.childTabId ? [d.childTabId] : [])))
    const byWorktree = new Map<string, { wt: WorktreeFacts; ds: Delegation[] }>()
    for (const d of all) {
      if (!d.childTabId || isOpen(d.outcome)) continue
      const wt = worktreeOf(d.childTabId)
      if (!wt || wt.kind !== 'linked' || wt.id === root?.id) continue
      // Only a worktree this tree opened for a child, never one a child was merely started in.
      if (!all.some((o) => o.worktreeId === wt.id)) continue
      const entry = byWorktree.get(wt.id) ?? { wt, ds: [] }
      entry.ds.push(d)
      byWorktree.set(wt.id, entry)
    }
    const out: MergedChildWorktree[] = []
    await Promise.all(
      [...byWorktree.values()].map(async ({ wt, ds }) => {
        // Every agent in it is a settled, idle member of this tree, or it isn't ours to offer.
        const settled = wt.agentTabIds.every((t) => {
          const own = this.deps.store.byChildTab(t)
          const status = this.deps.tab(t)?.status
          return tree.has(t) && !!own && !isOpen(own.outcome) && status !== 'working' && status !== 'needs_attention'
        })
        if (!settled || !wt.branch) return
        const targets = [...new Set([root?.repoId === wt.repoId ? root?.branch : undefined, wt.repoBranch])].filter(
          (b): b is string => !!b && b !== wt.branch
        )
        try {
          if (!(await isClean(wt.path))) return
          for (const into of targets) {
            if (await isMerged(wt.path, wt.branch, into)) {
              out.push({
                worktreeId: wt.id,
                name: wt.name,
                repo: wt.repo,
                branch: wt.branch,
                path: wt.path,
                mergedInto: into,
                handles: ds.map(handleOf)
              })
              return
            }
          }
        } catch {
          // A checkout git can't read isn't offered; the rail can still remove it by hand.
        }
      })
    )
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * Remove child worktrees the human picked from {@link mergedChildWorktrees}.
   * Each is checked against a fresh run of it, so one that changed since it
   * was offered (new commits, new changes, an agent back at work) is refused.
   */
  async removeMergedChildWorktrees(rootTabId: string, worktreeIds: string[]): Promise<DelegationWorktreesRemoved> {
    const offered = new Set((await this.mergedChildWorktrees(rootTabId)).map((w) => w.worktreeId))
    const result: DelegationWorktreesRemoved = { removed: [], failed: [] }
    for (const id of [...new Set(worktreeIds)]) {
      if (!offered.has(id) || !this.deps.removeWorktree) {
        result.failed.push({ worktreeId: id, error: 'It is no longer a merged, clean, finished child worktree of this agent.' })
        continue
      }
      try {
        await this.deps.removeWorktree(id, { force: false })
        result.removed.push(id)
      } catch (err) {
        result.failed.push({ worktreeId: id, error: err instanceof Error ? err.message : String(err) })
      }
    }
    if (result.removed.length) this.deps.changed?.()
    return result
  }

  /**
   * Steer an agent under the caller, or answer what it is stuck on. A child
   * with an open request can't take a message (the request is held inside its
   * running turn), so the text answers the request through respond() instead
   * (docs/agent-delegation-plan.md §5): a question gets the text as its
   * answer; a permission request is denied with the text as the reason, or
   * with `approve`, allowed, but only for what the child's mode allows anyway.
   */
  async messageAgent(callerTabId: string, args: { handle: string; text: string; approve?: boolean }): Promise<string> {
    const d = this.resolve(callerTabId, args.handle)
    const handle = handleOf(d)
    const text = args.text?.trim() ?? ''
    const child = d.childTabId ? this.deps.tab(d.childTabId) : undefined
    if (!d.childTabId || !child) throw new Error(`${handle}'s tab is closed, so it can't take a message.`)
    if (d.outcome === 'cancelled') throw new Error(`${handle} was stopped. Delegate the work again if it still needs doing.`)
    const session = this.deps.session(d.childTabId)
    const req = session?.openRequests()[0]
    if (session && req) return this.answer(callerTabId, d, session, child, req, text, args.approve === true)
    if (args.approve) throw new Error(`${handle} isn't waiting on a request, so there is nothing to approve.`)
    if (!text) throw new Error('A message needs text.')
    this.deps.store.addMessage({ delegationId: d.id, direction: 'down', kind: 'steer', text })
    // A steer is more work: the delegation is open again until the child reports on it.
    if (d.outcome !== null && d.outcome !== 'orphaned') this.deps.store.setOutcome(d.id, null)
    this.deps.changed?.()
    void this.deliver(d.childTabId)
    return session
      ? `Sent to ${handle}. It gets the message between its turns (now, if it is idle), and its reply arrives as a report.`
      : `Queued for ${handle}. Its tab shows the terminal, so the message waits until it is back in the chat view.`
  }

  /* ---- turn hooks (ChatServiceDeps) -------------------------------------- */

  /**
   * A turn started. One the human started in a tree's root resets the tree's
   * wake counters: the caps exist to stop agents looping unattended, and a
   * human carrying on in the root is the attention they wait for (the cap
   * notice says to send a message there). What the caps held back anywhere in
   * the tree is retried. A turn no send started (`unsolicited`) is not the
   * human, whatever its origin reads as, so it resets nothing.
   */
  turnStarted(tabId: string, origin: ChatOrigin, opts: { unsolicited?: boolean } = {}): void {
    this.reported.delete(tabId)
    this.turnOrigins.set(tabId, origin)
    this.lastEnd.delete(tabId)
    if (origin === 'human' && !opts.unsolicited && this.deps.store.rootWakes(tabId) > 0) this.resetWakes(tabId)
  }

  /**
   * A tab is waiting on a request (a permission prompt, a Codex escalation, a
   * question). For a delegated child nobody is watching, so its parent is
   * woken with a `blocked` report holding the request; once per request.
   * Not in a turn the human started there: they are watching it.
   */
  requestOpened(tabId: string, req: ChatRequest): void {
    const key = requestKey(tabId, req.id)
    if (this.notified.has(key)) return
    // The human started this turn in the child's tab, so the human is there to answer it.
    if (this.turnOrigins.get(tabId) === 'human') return
    const link = this.deps.tab(tabId)?.delegation
    const d = link ? this.deps.store.get(link.id) : undefined
    if (!d || d.outcome === 'cancelled') return
    this.notified.add(key)
    // Not `auto`: that marks a report made from the child's last message, and this is the request itself.
    this.post(d, 'blocked', requestText(req), false)
  }

  /**
   * A tab is closing (docs/agent-delegation-plan.md §6). Call it before the
   * tab's row is removed.
   *
   * As a child: its last transcript items are saved on its delegation (its
   * chat log goes with the tab), and an open delegation is cancelled with a
   * `failed` "was closed" report to its parent.
   *
   * As a parent: its open children are stopped (`stop`: the whole subtree is
   * cancelled) or left running (`orphan`, the default): marked orphaned and
   * handed to the nearest living ancestor, whose inbox their reports then go
   * to; with none left, the reports just stay on the delegation.
   */
  tabClosing(tabId: string, opts: { children?: ChildrenOnClose; transcript?: TurnItem[] } = {}): void {
    const own = this.deps.store.byChildTab(tabId)
    if (own) {
      const lines = (opts.transcript ?? []).slice(-SNAPSHOT_ITEMS).map(itemLine).filter(Boolean)
      if (lines.length) this.deps.store.setTranscript(own.id, lines.join('\n'))
      if (isOpen(own.outcome)) {
        this.deps.store.addMessage({ delegationId: own.id, direction: 'up', kind: 'failed', text: `${handleOf(own)} was closed.`, auto: true })
        this.deps.store.setOutcome(own.id, 'cancelled')
        if (own.parentTabId) void this.deliver(own.parentTabId)
      }
    }
    const open = this.deps.store.listOpen()
    const heir = this.livingAncestor(tabId)
    // Reports from children that have already settled, still undelivered,
    // would go nowhere with this tab: they go to the heir, whatever the choice.
    const settledWithReports = new Set(
      this.deps.store
        .inbox(tabId)
        .filter((m) => m.direction === 'up')
        .map((m) => m.delegationId)
    )
    let handedOn = false
    if (heir) {
      for (const id of settledWithReports) {
        const d = this.deps.store.get(id)
        if (!d || isOpen(d.outcome) || d.parentTabId !== tabId) continue
        this.deps.store.setParent(d.id, heir)
        handedOn = true
      }
    }
    if (opts.children === 'stop') {
      for (const d of open) if (this.inSubtree(d, tabId)) void this.cancel(d)
      if (heir && handedOn) void this.deliver(heir)
    } else {
      for (const d of open) {
        if (d.parentTabId !== tabId) continue
        this.deps.store.setParent(d.id, heir)
        this.deps.store.setOutcome(d.id, 'orphaned')
      }
      if (heir) void this.deliver(heir)
    }
    for (const key of [...this.notified]) if (key.startsWith(requestKey(tabId, ''))) this.notified.delete(key)
    this.reported.delete(tabId)
    this.capNoticed.delete(tabId)
    this.turnOrigins.delete(tabId)
    this.carried.delete(tabId)
    this.lastEnd.delete(tabId)
    this.deps.changed?.()
  }

  /**
   * After an app restart (docs/agent-delegation-plan.md §6): children whose
   * parent tab is gone are orphaned, to the nearest living ancestor as if the
   * parent had just closed; a child whose turn the restart cut off gets one
   * steer to continue, which counts against the wake caps like any wake; and
   * everything undelivered is delivered, starting its receiver's session.
   */
  async reconcile(): Promise<void> {
    for (const d of this.deps.store.listOpen()) {
      if (!d.parentTabId || !this.deps.tab(d.parentTabId)) {
        // The parent row is gone with its tab (its id is NULL now), so the root is the one ancestor left to find.
        const heir = d.parentTabId
          ? this.livingAncestor(d.parentTabId)
          : d.rootTabId && d.rootTabId !== d.childTabId && this.deps.tab(d.rootTabId)
            ? d.rootTabId
            : null
        this.deps.store.setParent(d.id, heir)
        if (d.outcome !== 'orphaned') this.deps.store.setOutcome(d.id, 'orphaned')
      }
      const session = d.childTabId && this.deps.tab(d.childTabId) ? this.deps.session(d.childTabId) : undefined
      if (session?.interruptedByRestart()) {
        this.deps.store.addMessage({ delegationId: d.id, direction: 'down', kind: 'steer', text: RESTART_STEER, auto: true })
      }
    }
    this.deps.changed?.()
    await Promise.all(this.deps.store.pendingReceivers().map((tabId) => this.deliver(tabId)))
  }

  /**
   * A tab's turn ended. A child's turn that its parent started reports back
   * (unless it already did), and anything waiting for the tab is delivered.
   */
  turnEnded(tabId: string, end: TurnEnd): void {
    const reported = this.reported.has(tabId)
    this.reported.delete(tabId)
    this.turnOrigins.delete(tabId)
    this.lastEnd.set(tabId, end.state)
    // What an errored turn carried never got its answer: it waits again, and
    // goes with the next send or wake rather than straight back into the error.
    const carried = this.carried.get(tabId)
    this.carried.delete(tabId)
    if (end.state === 'error' && carried?.length) {
      this.deps.store.markUndelivered(carried)
      this.deps.changed?.()
    }
    const retryNow = !(end.state === 'error' && carried?.length)
    const facts = this.deps.tab(tabId)
    const link = facts?.delegation
    const d = link ? this.deps.store.get(link.id) : undefined
    // A child's own children reporting to it wake it with an agent-update
    // turn: while its delegation is open, that turn is its parent's business too.
    const owed = !!d && (DELEGATED_ORIGINS.has(end.origin) || (end.origin === 'agent-update' && isOpen(d.outcome)))
    if (d && owed) {
      if (end.state === 'done' && !reported) {
        // Still waiting on children it started: their reports wake it, and it
        // reports when it has them. Ending the turn now isn't being done.
        if (facts && this.waitingOnChildren(tabId, facts.projectId)) return this.afterTurn(tabId, end, retryNow)
        // The parent must never be left waiting because the model forgot to report.
        const text = end.lastMessage ?? '(It ended its turn without writing anything.)'
        this.post(d, text.trimEnd().endsWith('?') ? 'blocked' : 'done', text, true)
      } else if (end.state === 'error') {
        this.post(d, 'failed', end.error ?? 'Its turn ended in an error.', true)
      }
    }
    this.afterTurn(tabId, end, retryNow)
  }

  /** Delivery once a turn has ended. */
  private afterTurn(tabId: string, end: TurnEnd, retryNow: boolean): void {
    // An interrupted turn was stopped on purpose (by the human, a view switch,
    // stop_agent): don't start another behind it. What waits goes with the next send.
    if (end.state !== 'interrupted' && retryNow) void this.deliver(tabId)
  }

  /**
   * Mark what a send carried delivered, remembering it against the turn it
   * started. Returns false, leaving it waiting, when that turn has already
   * ended in an error (a driver that fails as it starts).
   */
  private carry(tabId: string, ids: string[]): boolean {
    const running = this.turnOrigins.has(tabId)
    if (!running && this.lastEnd.get(tabId) === 'error') return false
    this.deps.store.markDelivered(ids)
    if (running) this.carried.set(tabId, ids)
    return true
  }

  /** Whether a tab has children it started that are still running (no outcome yet, or orphaned to it). */
  private waitingOnChildren(tabId: string, projectId: string): boolean {
    return this.deps.store
      .list(projectId)
      .some((c) => c.parentTabId === tabId && (c.outcome === null || c.outcome === 'orphaned'))
  }

  /**
   * The reports waiting for a tab, to go along with the human's message. Wake
   * caps don't apply: a human sent it. Steers from its parent stay behind: a
   * turn the human starts doesn't report back, so a steer folded into it
   * would never be answered. They go as their own turn when this one ends.
   */
  pendingUpdates(tabId: string): { text: string; sent(): void } | null {
    const inbox = this.deps.store.inbox(tabId).filter((m) => m.direction === 'up')
    if (!inbox.length) return null
    return {
      text: this.formatInbox(inbox),
      sent: () => {
        if (this.carry(tabId, inbox.map((m) => m.id))) this.capNoticed.delete(tabId)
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

  /** Mark a delegation cancelled, and interrupt its child if it is mid-turn. */
  private async cancel(d: Delegation): Promise<void> {
    this.deps.store.setOutcome(d.id, 'cancelled')
    await this.interrupt(d)
  }

  /** Interrupt a delegation's child if it is mid-turn. */
  private async interrupt(d: Delegation): Promise<void> {
    const session = d.childTabId ? this.deps.session(d.childTabId) : undefined
    if (session?.busy()) await session.interrupt().catch(() => undefined)
  }

  /** Whether a delegation in the caller's subtree opened this worktree for its child. */
  private openedUnder(worktreeId: string, callerTabId: string): boolean {
    const projectId = this.deps.tab(callerTabId)?.projectId
    if (!projectId) return false
    return this.deps.store.list(projectId).some((d) => d.worktreeId === worktreeId && this.inSubtree(d, callerTabId))
  }

  /** Whether a tab is a delegated child somewhere under the caller. */
  private underCaller(tabId: string, callerTabId: string): boolean {
    const own = this.deps.store.byChildTab(tabId)
    return !!own && this.inSubtree(own, callerTabId)
  }

  /**
   * Who takes over a closing tab's children: its parent, else the nearest
   * open tab further up, else its tree's root, else nobody.
   */
  private livingAncestor(tabId: string): string | null {
    const own = this.deps.store.byChildTab(tabId)
    let link = own
    // Bounded like inSubtree: never spin on bad data.
    for (let hops = 0; link?.parentTabId && hops < 64; hops++) {
      if (link.parentTabId !== tabId && this.deps.tab(link.parentTabId)) return link.parentTabId
      link = this.deps.store.byChildTab(link.parentTabId)
    }
    const root = own?.rootTabId
    return root && root !== tabId && this.deps.tab(root) ? root : null
  }

  /** Zero a tree's wake counters, and retry what the caps held back in it. */
  private resetWakes(rootTabId: string): void {
    this.deps.store.resetWakes(rootTabId)
    const inTree = (tabId: string): boolean => tabId === rootTabId || this.deps.tab(tabId)?.delegation?.rootTabId === rootTabId
    for (const tabId of [...this.capNoticed]) if (inTree(tabId)) this.capNoticed.delete(tabId)
    for (const tabId of this.deps.store.pendingReceivers()) if (tabId !== rootTabId && inTree(tabId)) void this.deliver(tabId)
    this.deps.changed?.()
  }

  /** message_agent to a child with an open request: answer the request through respond(). */
  private async answer(
    callerTabId: string,
    d: Delegation,
    session: DelegationSession,
    child: TabFacts,
    req: ChatRequest,
    text: string,
    approve: boolean
  ): Promise<string> {
    const handle = handleOf(d)
    let answer: ChatAnswer
    let reply: string
    if (approve) {
      const refusal =
        req.kind === 'permission'
          ? approvalRefusal(session.provider, session.permissionMode(), req, child.path)
          : `${handle} is waiting on a ${req.kind}, not a permission request.`
      if (refusal) {
        const up = this.deps.tab(callerTabId)?.delegation ? 'report it to your parent as blocked' : 'ask the human'
        throw new Error(`Not approved: ${refusal} Deny it with guidance (message_agent without approve), or ${up}.`)
      }
      answer = { kind: 'permission', decision: 'allow' }
      reply = `Approved ${handle}'s request to use ${(req as PermissionRequest).tool}; it carries on.`
    } else {
      if (!text) throw new Error(`${handle} is waiting on a ${req.kind === 'question' ? 'question' : 'request'}: answer it with text.`)
      if (req.kind === 'question') {
        const answers: Record<string, string> = {}
        for (const q of req.questions) answers[q.question] = text
        answer = { kind: 'question', answers }
        reply = `Answered ${handle}'s question; it carries on.`
      } else if (req.kind === 'permission') {
        answer = { kind: 'permission', decision: 'deny', message: text }
        reply = `Denied ${handle}'s request to use ${req.tool}, with your text as the reason; it carries on with that.`
      } else {
        answer = { kind: 'plan', approve: false, feedback: text }
        reply = `Turned down ${handle}'s plan, with your text as feedback; it carries on with that.`
      }
    }
    await session.respond(req.id, answer)
    const m = this.deps.store.addMessage({
      delegationId: d.id,
      direction: 'down',
      kind: 'answer',
      text: approve ? (text ? `Approved. ${text}` : 'Approved.') : text
    })
    // Answered on the spot: it never waits in the inbox.
    this.deps.store.markDelivered([m.id])
    if (d.outcome === 'blocked') this.deps.store.setOutcome(d.id, null)
    this.notified.delete(requestKey(child.tabId, req.id))
    this.deps.changed?.()
    return reply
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
    // A steer down the tree starts the child's turn as its parent's business,
    // so that turn reports back; reports up from children don't.
    const origin: ChatOrigin = inbox.some((m) => m.direction === 'down') ? 'steer' : 'agent-update'
    return {
      input: { text: this.formatInbox(inbox), origin },
      sent: () => {
        this.carry(tabId, inbox.map((m) => m.id))
        // Counted even when the turn errored: a retry is a wake too, so the caps bound them.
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
          `Automatic delivery is paused: ${capped.reason}. Updates are waiting in ${where ? `the agent in ${where.worktree}` : 'another agent'}. Send a message here to reset this tree's limits and carry on, or there to deliver them.`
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

/** A request's key in DelegationService.notified. */
const requestKey = (tabId: string, requestId: string): string => `${tabId}\n${requestId}`

/** A request as the `blocked` report its parent is woken with. */
export function requestText(req: ChatRequest): string {
  const how = 'Answer it with message_agent.'
  switch (req.kind) {
    case 'question': {
      const asked = req.questions.map((q) => {
        const options = q.options.map((o) => o.label).filter(Boolean)
        return `${q.header ? `${q.header}: ` : ''}${q.question}${options.length ? ` (options: ${options.join(', ')})` : ''}`
      })
      return ['It is asking:', ...asked, how].join('\n')
    }
    case 'permission': {
      const input = req.input === undefined ? '' : clip(JSON.stringify(req.input) ?? '', 400)
      return [
        `It is waiting for permission to use ${req.tool}${req.title && req.title !== req.tool ? ` (${req.title})` : ''}.`,
        ...(req.description ? [req.description] : []),
        ...(input ? [`Input: ${input}`] : []),
        `${how} Your text denies it, with the text as the reason; approve: true allows it, if its mode would anyway.`
      ].join('\n')
    }
    case 'plan':
      return ['It is asking to approve a plan:', clip(req.plan, 1200), how].join('\n')
  }
}

/** Claude tools that only read. One only asks when its mode doesn't allow it (outside the allowed dirs, or a rule). */
const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead'])
/** Claude tools that edit the one file named by `file_path` (or `notebook_path`). */
const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/**
 * Paths Claude Code asks about in every mode: its own config, git's internals,
 * editor and hook config, shell profiles. A prompt for one of these is the
 * human's call, so a parent may never approve it.
 */
const PROTECTED_DIRS: ReadonlySet<string> = new Set(['.git', '.claude', '.vscode', '.idea', '.husky'])
const PROTECTED_FILES: ReadonlySet<string> = new Set([
  '.gitconfig',
  '.gitmodules',
  '.mcp.json',
  '.claude.json',
  '.bashrc',
  '.bash_profile',
  '.zshrc',
  '.profile'
])

/** Whether a path inside the worktree is one {@link PROTECTED_DIRS} / {@link PROTECTED_FILES} covers. */
export function isProtectedPath(rel: string): boolean {
  const parts = rel.split(/[\\/]+/).filter(Boolean).map((p) => p.toLowerCase())
  const name = parts.at(-1) ?? ''
  return parts.some((p) => PROTECTED_DIRS.has(p)) || PROTECTED_FILES.has(name)
}

/**
 * Why a parent may not approve a child's permission request, or null if it
 * may. A parent can never approve beyond the child's mode, and Orbital only
 * says yes where it can tell for sure what the mode allows: edits (in
 * acceptEdits or auto) to an ordinary file inside the child's worktree.
 * Anything else turns on permission rules and a classifier Orbital can't
 * see, so it is refused: reads (which only ask when the mode doesn't allow
 * them), protected paths (.git/, .claude/, ...), shell commands, the web,
 * other MCP tools. So is every Codex request: Codex only asks to go beyond
 * the sandbox its mode sets.
 */
export function approvalRefusal(
  provider: string,
  mode: PermissionMode | undefined,
  req: PermissionRequest,
  cwd: string
): string | null {
  if (provider === 'codex') {
    return "Codex only asks to go beyond its sandbox (workspace-write), which is exactly what its mode doesn't allow."
  }
  if (provider !== 'claude') return `Orbital can't tell what a ${provider} agent's mode allows.`
  if (READ_TOOLS.has(req.tool)) {
    return `a ${req.tool} only asks when its mode doesn't allow it (outside the worktree, or a permission rule).`
  }
  if (EDIT_TOOLS.has(req.tool)) {
    if (mode !== 'acceptEdits' && mode !== 'auto') return `its mode (${mode ?? 'default'}) asks before every edit.`
    const input = (req.input ?? {}) as Record<string, unknown>
    const file = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null
    if (!file) return `Orbital can't tell which file the ${req.tool} call edits.`
    const rel = relative(cwd, resolve(cwd, file))
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return `${file} is outside its worktree, where its mode doesn't let it edit.`
    if (isProtectedPath(rel)) return `${file} is a protected path, which every mode asks the human about.`
    return null
  }
  return `Orbital can't tell whether its mode (${mode ?? 'default'}) allows ${req.tool}.`
}
