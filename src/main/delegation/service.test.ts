import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChatAnswer, ChatCapabilities, ChatEvent, ChatInput, ChatRequest, PermissionMode, PermissionRequest } from '@shared/chat'
import type { ChildrenOnClose, DelegationSettings, TabDelegation, WorktreeKind } from '@shared/types'
import type { AgentDriver, ChatStartOptions } from '../services/agents/chat/driver'
import { memoryChatEventStore } from '../services/agents/chat/event-log'
import { ChatSessionService } from '../services/agents/chat/session-service'
import { memoryDelegationStore } from './store'
import {
  DelegationService,
  RESTART_STEER,
  approvalRefusal,
  childPermissionMode,
  parseHandle,
  requestText,
  type DelegationDeps,
  type TabFacts,
  type WorktreeFacts
} from './service'

/**
 * Delegation end to end over real ChatSessionServices: fake drivers, an
 * in-memory store, and a fake way to open a child (a tab appears; its brief is
 * sent the way startChatTab sends it).
 */

const CAPS = { streaming: true, images: false, permissions: true, planMode: false, interrupt: true, resume: true } as ChatCapabilities

/** Starts a turn on every send, as the real drivers do. The test ends it. */
class Driver implements AgentDriver {
  readonly kind = 'claude-sdk' as const
  readonly capabilities = CAPS
  sent: ChatInput[] = []
  private listener: ((e: ChatEvent) => void) | null = null
  private turn = 0
  async start(_opts: ChatStartOptions): Promise<void> {}
  async send(input: ChatInput): Promise<void> {
    this.sent.push(input)
    this.turn++
    this.emit({ t: 'item', item: { kind: 'user', id: `u${this.turn}`, text: input.text, ...(input.origin ? { origin: input.origin } : {}) } })
    this.emit({ t: 'turn', turnId: `T${this.turn}`, state: 'running' })
  }
  async interrupt(): Promise<void> {
    this.emit({ t: 'turn', turnId: `T${this.turn}`, state: 'interrupted' })
  }
  answers: { id: string; answer: ChatAnswer }[] = []
  async respond(id: string, answer: ChatAnswer): Promise<void> {
    this.answers.push({ id, answer })
    this.emit({ t: 'request-done', id })
  }
  /** Hold the running turn on a request, as a permission prompt or a question does. */
  ask(req: ChatRequest): void {
    this.emit({ t: 'request', req })
  }
  async stop(): Promise<void> {}
  on(l: (e: ChatEvent) => void): () => void {
    this.listener = l
    return () => (this.listener = null)
  }
  emit(e: ChatEvent): void {
    this.listener?.(e)
  }
  /** End the running turn, optionally after a final assistant message. */
  finish(state: 'done' | 'error' | 'interrupted', message?: string, error?: string): void {
    if (message) this.emit({ t: 'item', item: { kind: 'assistant', id: `a${this.turn}`, markdown: message, final: true } })
    this.emit({ t: 'turn', turnId: `T${this.turn}`, state, ...(error ? { error } : {}) })
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

const LIMITS: DelegationSettings = {
  maxDepth: 3,
  maxChildrenPerRoot: 6,
  maxWakesPerDelegation: 5,
  maxWakesPerRoot: 30,
  childPermissionMode: 'auto'
}

function world(limits: Partial<DelegationSettings> = {}, extra: Partial<DelegationDeps> = {}) {
  const store = memoryDelegationStore()
  const tabs = new Map<string, TabFacts & { view: 'chat' | 'terminal'; provider?: string; mode?: PermissionMode }>()
  const drivers = new Map<string, Driver>()
  const sessions = new Map<string, ChatSessionService>()
  // One log for every tab, kept across a simulated restart, as the SQLite one is.
  const logs = memoryChatEventStore()
  const order: string[] = []
  let n = 0

  const session = (tabId: string): ChatSessionService | undefined => {
    const tab = tabs.get(tabId)
    if (!tab || tab.view !== 'chat') return undefined
    let s = sessions.get(tabId)
    if (!s) {
      const provider = tab.provider ?? 'claude'
      s = new ChatSessionService(
        { tabId, agentId: provider, provider, hasSession: false },
        {
          store: logs,
          broadcast: () => undefined,
          createDriver: () => {
            const d = new Driver()
            drivers.set(tabId, d)
            return d
          },
          prepareStart: async () => ({
            opts: { tabId, agentId: provider, cwd: tab.path, env: {} },
            ...(tab.mode ? { info: { permissionMode: tab.mode } } : {})
          }),
          reportStatus: (id, status) => {
            const t = tabs.get(id)
            if (t) t.status = status
          },
          recordSession: () => undefined,
          canRun: (id) => tabs.get(id)?.view === 'chat',
          turnStarted: (id, origin, opts) => service.turnStarted(id, origin, opts),
          turnEnded: (id, end) => service.turnEnded(id, end),
          pendingUpdates: (id) => service.pendingUpdates(id),
          requestOpened: (id, req) => service.requestOpened(id, req),
          queueCleared: (id) => void service.deliver(id)
        }
      )
      sessions.set(tabId, s)
    }
    return s
  }

  const addTab = (id: string, delegation?: TabDelegation): TabFacts => {
    const tab = {
      tabId: id,
      projectId: 'p1',
      worktree: `wt-${id}`,
      repo: 'api',
      branch: `b-${id}`,
      path: `C:/wt/${id}`,
      status: 'idle' as const,
      view: 'chat' as const,
      ...(delegation ? { delegation } : {})
    }
    tabs.set(id, tab)
    return tab
  }

  const deps: DelegationDeps = {
    store,
    settings: () => ({ ...LIMITS, ...limits }),
    tab: (id) => tabs.get(id),
    session,
    prepareChild: async (_caller, args) => {
      if (args.agent === 'cursor') throw new Error('Cursor cannot run a delegated agent')
      return async (link) => {
        order.push(`tab after record ${store.get(link.id) ? 'yes' : 'no'}`)
        if (args.worktree === 'boom') throw new Error('git failed')
        const id = `c${++n}`
        const tab = addTab(id, link)
        // Started in an existing worktree when one is named; otherwise one is opened for it.
        if (args.worktree) tab.worktree = args.worktree
        void session(id)!.send({ text: args.brief, origin: 'delegation-brief' })
        return {
          tabId: id,
          worktree: tab.worktree,
          repo: tab.repo,
          branch: tab.branch,
          path: tab.path,
          ...(args.worktree ? {} : { createdWorktreeId: tab.worktree })
        }
      }
    },
    ...extra
  }
  let service = new DelegationService(deps)

  /**
   * Close a tab the way tabs.ts does: settle its tree, then the row goes (and
   * a parent id pointing at it goes NULL, as ON DELETE SET NULL does).
   */
  const closeTab = (id: string, children?: ChildrenOnClose): void => {
    service.tabClosing(id, { children, transcript: sessions.get(id)?.recentItems(20) })
    tabs.delete(id)
    sessions.delete(id)
    store.tabRemoved(id)
  }

  /** The app quits mid-whatever and starts again: new sessions over the same logs and tables. */
  const restart = (): void => {
    sessions.clear()
    drivers.clear()
    service = new DelegationService(deps)
  }

  addTab('root')
  const driver = (tabId: string): Driver => drivers.get(tabId)!
  const childOf = (reply: string): string => {
    const handle = /"handle":"(@\d+)"/.exec(reply)![1]
    return store.bySeq('p1', parseHandle(handle)!)!.childTabId!
  }
  return {
    store,
    tabs,
    get service() {
      return service
    },
    session,
    driver,
    childOf,
    order,
    addTab,
    closeTab,
    restart,
    logs
  }
}

describe('childPermissionMode', () => {
  it('runs Claude children in auto and Codex children in acceptEdits, and the setting only tightens', () => {
    expect(childPermissionMode('claude', 'auto')).toBe('auto')
    expect(childPermissionMode('codex', 'auto')).toBe('acceptEdits')
    expect(childPermissionMode('claude', 'acceptEdits')).toBe('acceptEdits')
    expect(childPermissionMode('codex', 'acceptEdits')).toBe('acceptEdits')
    expect(childPermissionMode('claude', 'default')).toBe('default')
    expect(childPermissionMode('codex', 'default')).toBe('default')
  })
})

describe('delegate', () => {
  it('writes the record before the child tab, and starts the child on its brief', async () => {
    const w = world()
    const reply = await w.service.delegate('root', { brief: 'Add the /health endpoint' })
    expect(reply).toMatch(/Started @1 in worktree wt-c1/)
    expect(w.order).toEqual(['tab after record yes'])
    const d = w.store.bySeq('p1', 1)!
    expect(d).toMatchObject({ parentTabId: 'root', rootTabId: 'root', depth: 1, childTabId: 'c1', outcome: null })
    expect(w.tabs.get('c1')?.delegation).toEqual({ id: d.id, parentTabId: 'root', rootTabId: 'root', depth: 1 })
    await flush()
    expect(w.driver('c1').sent[0]).toEqual({ text: 'Add the /health endpoint', origin: 'delegation-brief' })
  })

  it('enforces the depth and open-children limits with messages an agent can act on', async () => {
    const w = world({ maxDepth: 1, maxChildrenPerRoot: 2 })
    const child = w.childOf(await w.service.delegate('root', { brief: 'a' }))
    await expect(w.service.delegate(child, { brief: 'deeper' })).rejects.toThrow(/2 levels deep, and the limit is 1.*report it to your parent as blocked/)
    await w.service.delegate('root', { brief: 'b' })
    await expect(w.service.delegate('root', { brief: 'c' })).rejects.toThrow(/already has 2 open agents/)
    await expect(w.service.delegate('root', { brief: '  ' })).rejects.toThrow(/brief is required/)
  })

  it('refuses before any record exists when the child cannot be prepared, and marks a failed start', async () => {
    const w = world()
    await expect(w.service.delegate('root', { brief: 'x', agent: 'cursor' })).rejects.toThrow(/Cursor/)
    expect(w.store.list('p1')).toEqual([])
    await expect(w.service.delegate('root', { brief: 'x', worktree: 'boom' })).rejects.toThrow(/git failed/)
    expect(w.store.list('p1')[0]).toMatchObject({ outcome: 'failed', result: 'Could not start: git failed' })
  })
})

describe('auto-report', () => {
  async function started(limits: Partial<DelegationSettings> = {}) {
    const w = world(limits)
    const child = w.childOf(await w.service.delegate('root', { brief: 'do it' }))
    await flush()
    return { ...w, child, d: () => w.store.get(w.tabs.get(child)!.delegation!.id)! }
  }

  it("turns the last message of a brief's turn into a done report and wakes the idle parent with it", async () => {
    const w = await started()
    w.driver(w.child).finish('done', 'Added /health on b-c1. Tests pass.')
    await flush()
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'done', auto: true, text: 'Added /health on b-c1. Tests pass.' }])
    expect(w.d()).toMatchObject({ outcome: 'reported', result: 'Added /health on b-c1. Tests pass.', autoWakes: 1 })
    expect(w.driver('root').sent).toEqual([
      {
        text: '[Orbital] Updates from your agents:\n- @1 (wt-c1, api) finished (from its last message): "Added /health on b-c1. Tests pass."',
        origin: 'agent-update'
      }
    ])
    expect(w.store.inbox('root')).toEqual([])
  })

  it('sends a last message that ends in a question as blocked', async () => {
    const w = await started()
    w.driver(w.child).finish('done', 'Should I use Postgres or SQLite?')
    await flush()
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'blocked', auto: true }])
    expect(w.d().outcome).toBe('blocked')
    expect(w.driver('root').sent[0].text).toMatch(/@1 \(wt-c1, api\) is blocked \(from its last message\): "Should I use Postgres or SQLite\?"/)
  })

  it('does not report an interrupted turn', async () => {
    const w = await started()
    w.driver(w.child).finish('interrupted', 'half way')
    await flush()
    expect(w.store.messages(w.d().id)).toEqual([])
  })

  it('does not report a turn the human typed into the child', async () => {
    const w = await started()
    w.driver(w.child).finish('interrupted')
    await w.session(w.child)!.send({ text: 'what are you doing?' })
    w.driver(w.child).finish('done', 'Just checking things.')
    await flush()
    expect(w.store.messages(w.d().id)).toEqual([])
  })

  it('holds off when the child already reported in that turn, but not for a mere progress note', async () => {
    const w = await started()
    w.service.report(w.child, { kind: 'progress', text: 'halfway' })
    w.service.report(w.child, { kind: 'done', text: 'Explicit summary' })
    w.driver(w.child).finish('done', 'Bye.')
    await flush()
    expect(w.store.messages(w.d().id).map((m) => [m.kind, m.auto])).toEqual([
      ['progress', false],
      ['done', false]
    ])
    // The progress note rode along with the done report in one wake.
    expect(w.driver('root').sent).toHaveLength(1)
    expect(w.driver('root').sent[0].text).toMatch(/reports progress: "halfway"\n- @1 \(wt-c1, api\) finished: "Explicit summary"/)
  })

  it("holds a mid-level agent's report while its own children run, then reports from the turn their reports start", async () => {
    const w = await started()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.driver(w.child).finish('done', 'Delegated the endpoint to @2.')
    await flush()
    // Not done: it is waiting on @2.
    expect(w.store.messages(w.d().id)).toEqual([])
    expect(w.d().outcome).toBeNull()
    w.driver(g).finish('done', 'Endpoint added on b-c2.')
    await flush()
    expect(w.driver(w.child).sent.at(-1)).toMatchObject({ origin: 'agent-update' })
    w.driver(w.child).finish('done', 'Reviewed and merged @2. All done.')
    await flush()
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'done', auto: true, text: 'Reviewed and merged @2. All done.' }])
    expect(w.d().outcome).toBe('reported')
  })

  it("does not auto-report an agent-update turn once the child's delegation is settled", async () => {
    const w = await started()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.service.report(w.child, { kind: 'done', text: 'Handed off to @2; nothing more from me.' })
    w.driver(w.child).finish('done', 'Bye.')
    await flush()
    w.driver(g).finish('done', 'G done.')
    await flush()
    w.driver(w.child).finish('done', 'Noted.')
    await flush()
    expect(w.store.messages(w.d().id).map((m) => [m.kind, m.auto])).toEqual([['done', false]])
  })

  it('reports a turn that ended in an error as failed', async () => {
    const w = await started()
    w.driver(w.child).finish('error', undefined, 'API overloaded')
    await flush()
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'failed', text: 'API overloaded' }])
    expect(w.d().outcome).toBe('failed')
  })
})

describe('delivery', () => {
  async function twoChildren(limits: Partial<DelegationSettings> = {}) {
    const w = world(limits)
    const a = w.childOf(await w.service.delegate('root', { brief: 'a' }))
    const b = w.childOf(await w.service.delegate('root', { brief: 'b' }))
    await flush()
    return { ...w, a, b }
  }

  it("waits for a busy parent's turn to end, then batches what came in into one message", async () => {
    const w = await twoChildren()
    await w.session('root')!.send({ text: 'keep planning' })
    w.driver(w.a).finish('done', 'A done')
    w.driver(w.b).finish('done', 'B done')
    await flush()
    expect(w.driver('root').sent).toHaveLength(1)
    w.driver('root').finish('done', 'ok')
    await flush()
    const sent = w.driver('root').sent
    expect(sent).toHaveLength(2)
    expect(sent[1].origin).toBe('agent-update')
    expect(sent[1].text).toContain('- @1 (wt-c1, api) finished (from its last message): "A done"')
    expect(sent[1].text).toContain('- @2 (wt-c2, api) finished (from its last message): "B done"')
  })

  it('lets progress wait for the next wake', async () => {
    const w = await twoChildren()
    w.service.report(w.a, { kind: 'progress', text: 'step 1' })
    await flush()
    expect(w.driver('root')?.sent ?? []).toEqual([])
    expect(w.store.inbox('root')).toHaveLength(1)
  })

  it('leaves updates for a parent in the terminal view, and delivers them back in chat', async () => {
    const w = await twoChildren()
    w.tabs.get('root')!.view = 'terminal'
    w.driver(w.a).finish('done', 'A done')
    await flush()
    expect(w.store.inbox('root')).toHaveLength(1)
    w.tabs.get('root')!.view = 'chat'
    expect(await w.service.deliver('root')).toBe(true)
    expect(w.store.inbox('root')).toEqual([])
  })

  it("puts waiting updates in front of the human's message as their own item, without a wake", async () => {
    const w = await twoChildren({ maxWakesPerDelegation: 1 })
    w.service.report(w.a, { kind: 'progress', text: 'step 1' })
    await w.session('root')!.send({ text: 'status?' })
    expect(w.driver('root').sent[0]).toEqual({
      text: 'status?',
      preamble: [{ origin: 'agent-update', text: '[Orbital] Updates from your agents:\n- @1 (wt-c1, api) reports progress: "step 1"' }]
    })
    expect(w.store.inbox('root')).toEqual([])
    expect(w.store.get(w.tabs.get(w.a)!.delegation!.id)!.autoWakes).toBe(0)
  })

  it("lets the human's queued message go first at turn end, with the updates riding along", async () => {
    const w = await twoChildren()
    await w.session('root')!.send({ text: 'keep planning' })
    // The human typed while the turn ran: the renderer queued it, and says so.
    w.session('root')!.setHumanQueued(true)
    w.driver(w.a).finish('done', 'A done')
    w.driver('root').finish('done', 'ok')
    await flush()
    // Delivery held back for it rather than starting an agent-update turn.
    expect(w.driver('root').sent).toHaveLength(1)
    // The renderer sends the queued message, then reports the queue empty.
    void w.session('root')!.send({ text: 'and add docs' })
    w.session('root')!.setHumanQueued(false)
    await flush()
    expect(w.driver('root').sent).toHaveLength(2)
    expect(w.driver('root').sent[1]).toMatchObject({
      text: 'and add docs',
      preamble: [{ origin: 'agent-update', text: expect.stringContaining('A done') }]
    })
    expect(w.store.inbox('root')).toEqual([])
  })

  it('delivers what waited once the human takes the queued message back', async () => {
    const w = await twoChildren()
    await w.session('root')!.send({ text: 'keep planning' })
    w.session('root')!.setHumanQueued(true)
    w.driver(w.a).finish('done', 'A done')
    w.driver('root').finish('done', 'ok')
    await flush()
    expect(w.driver('root').sent).toHaveLength(1)
    w.session('root')!.setHumanQueued(false)
    await flush()
    expect(w.driver('root').sent[1]).toMatchObject({ origin: 'agent-update', text: expect.stringContaining('A done') })
  })

  it('puts what a wake carried back in the inbox when the turn it started errors, without retrying at once', async () => {
    const w = await twoChildren()
    w.driver(w.a).finish('done', 'A done')
    await flush()
    expect(w.driver('root').sent).toHaveLength(1)
    expect(w.store.inbox('root')).toEqual([])
    w.driver('root').finish('error', undefined, 'API overloaded')
    await flush()
    expect(w.store.inbox('root')).toMatchObject([{ kind: 'done', text: 'A done', deliveredAt: null }])
    expect(w.driver('root').sent).toHaveLength(1)
    // It goes with the next send.
    await w.session('root')!.send({ text: 'try again' })
    expect(w.driver('root').sent[1].preamble?.[0].text).toContain('A done')
    expect(w.store.inbox('root')).toEqual([])
    // A turn that finishes keeps what it carried delivered.
    w.driver('root').finish('done', 'ok')
    await flush()
    expect(w.store.inbox('root')).toEqual([])
  })

  it("puts the updates riding with the human's message back when that turn errors", async () => {
    const w = await twoChildren()
    w.service.report(w.a, { kind: 'progress', text: 'step 1' })
    await w.session('root')!.send({ text: 'status?' })
    expect(w.store.inbox('root')).toEqual([])
    w.driver('root').finish('error', undefined, 'boom')
    await flush()
    expect(w.store.inbox('root')).toMatchObject([{ kind: 'progress', text: 'step 1' }])
  })

  it('stops waking a parent at the per-delegation cap and says so once, until the human sends', async () => {
    const w = await twoChildren({ maxWakesPerDelegation: 1 })
    w.service.report(w.a, { kind: 'blocked', text: 'Which DB?' })
    await flush()
    w.driver('root').finish('done', 'answered')
    await flush()
    w.service.report(w.a, { kind: 'blocked', text: 'And which port?' })
    w.service.report(w.a, { kind: 'done', text: 'done anyway' })
    await flush()
    expect(w.driver('root').sent).toHaveLength(1)
    expect(w.store.inbox('root')).toHaveLength(2)
    const notices = w.session('root')!.snapshot().items.filter((i) => i.kind === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ level: 'warn', text: expect.stringMatching(/@1 has woken its parent 1 time, the limit/) })
    await w.session('root')!.send({ text: 'carry on' })
    expect(w.driver('root').sent[1].preamble?.[0].text).toMatch(/And which port\?[\s\S]*done anyway/)
    expect(w.store.inbox('root')).toEqual([])
  })

  it('stops at the per-root cap across a whole tree, telling the root when the receiver is elsewhere', async () => {
    const w = await twoChildren({ maxWakesPerRoot: 1 })
    const grandchild = w.childOf(await w.service.delegate(w.a, { brief: 'deeper' }))
    await flush()
    w.driver(w.b).finish('done', 'B done')
    await flush()
    expect(w.driver('root').sent).toHaveLength(1)
    w.driver(w.a).finish('interrupted')
    w.driver(grandchild).finish('done', 'G done')
    await flush()
    // The grandchild's parent is child a: it isn't woken, and the root hears why.
    expect(w.driver(w.a).sent).toHaveLength(1)
    expect(w.store.inbox(w.a)).toHaveLength(1)
    const rootNotice = w.session('root')!.snapshot().items.find((i) => i.kind === 'notice')
    expect(rootNotice).toMatchObject({ text: expect.stringMatching(/used its 1 automatic wake..*the agent in wt-c1/) })
  })
})

describe('the tools', () => {
  it('lists children or the whole subtree, and keeps ancestor tools inside the caller subtree', async () => {
    const w = world()
    const a = w.childOf(await w.service.delegate('root', { brief: 'alpha task' }))
    const b = w.childOf(await w.service.delegate('root', { brief: 'beta task' }))
    const g = w.childOf(await w.service.delegate(a, { brief: 'gamma task' }))
    await flush()
    expect(w.service.listAgents('root').split('\n').map((l) => l.split(' ')[0])).toEqual(['@1', '@2'])
    expect(w.service.listAgents('root', { all: true }).split('\n').map((l) => l.split(' ')[0])).toEqual(['@1', '@2', '@3'])
    expect(w.service.listAgents(a)).toMatch(/^@3 wt-c3 \(api, b-c3\): working, open\. Brief: "gamma task"/)
    expect(w.service.listAgents(g)).toBe('You have not delegated to any agents.')

    // The root reaches its grandchild; a sibling and a child's parent are out of bounds.
    expect(await w.service.agentStatus('root', { handle: '@3' })).toMatch(/Last 1 transcript items:\nuser \(delegation-brief\): gamma task/)
    await expect(w.service.agentStatus(b, { handle: '@3' })).rejects.toThrow(/No agent @3 under you/)
    await expect(w.service.stopAgent(a, { handle: '@1' })).rejects.toThrow(/No agent @1 under you/)
    await expect(w.service.stopAgent(g, { handle: 'nonsense' })).rejects.toThrow(/No agent nonsense under you/)

    expect(await w.service.stopAgent('root', { handle: '3' })).toMatch(/Stopped @3/)
    expect(w.store.bySeq('p1', 3)).toMatchObject({ outcome: 'cancelled' })
    await flush()
    // Interrupted, so no auto-report reached its parent.
    expect(w.store.inbox(a)).toEqual([])
  })

  it('only a delegated child can report', async () => {
    const w = world()
    expect(() => w.service.report('root', { kind: 'done', text: 'x' })).toThrow(/no parent to report to/)
    const a = w.childOf(await w.service.delegate('root', { brief: 'x' }))
    expect(() => w.service.report(a, { kind: 'done', text: ' ' })).toThrow(/needs text/)
  })
})

/** A root with one child started on a brief, its turn still running. */
async function withChild(limits: Partial<DelegationSettings> = {}) {
  const w = world(limits)
  const child = w.childOf(await w.service.delegate('root', { brief: 'do it' }))
  await flush()
  return { ...w, child, d: () => w.store.bySeq('p1', 1)! }
}

const QUESTION: ChatRequest = {
  kind: 'question',
  id: 'q1',
  questions: [{ question: 'Postgres or SQLite?', header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }]
}

const permission = (id: string, tool: string, input: unknown): PermissionRequest => ({ kind: 'permission', id, tool, input, title: tool })

describe('message_agent', () => {
  it('steers a child that reported: the delegation reopens, and the steered turn reports back', async () => {
    const w = await withChild()
    w.driver(w.child).finish('done', 'Added it.')
    await flush()
    w.driver('root').finish('done', 'ok')
    expect(w.d().outcome).toBe('reported')

    expect(await w.service.messageAgent('root', { handle: '@1', text: 'Also add a test.' })).toMatch(/Sent to @1/)
    await flush()
    expect(w.d().outcome).toBeNull()
    expect(w.driver(w.child).sent[1]).toEqual({ text: '[Orbital] From your parent agent:\n- steer: "Also add a test."', origin: 'steer' })
    w.driver(w.child).finish('done', 'Test added.')
    await flush()
    expect(w.d()).toMatchObject({ outcome: 'reported', result: 'Test added.' })
    expect(w.driver('root').sent.at(-1)?.text).toMatch(/finished \(from its last message\): "Test added\."/)
  })

  it('holds a steer for a busy child until its turn ends', async () => {
    const w = await withChild()
    await w.service.messageAgent('root', { handle: '@1', text: 'Use port 8080.' })
    await flush()
    expect(w.driver(w.child).sent).toHaveLength(1)
    expect(w.store.inbox(w.child)).toHaveLength(1)
    w.driver(w.child).finish('done', 'First part done.')
    await flush()
    expect(w.driver(w.child).sent[1]).toMatchObject({ origin: 'steer', text: expect.stringContaining('Use port 8080.') })
    expect(w.store.inbox(w.child)).toEqual([])
  })

  it('wakes the parent once with an open question, and answers it through respond()', async () => {
    const w = await withChild()
    w.driver(w.child).ask(QUESTION)
    w.driver(w.child).ask(QUESTION)
    await flush()
    expect(w.tabs.get(w.child)?.status).toBe('needs_attention')
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'blocked', auto: false }])
    expect(w.d().outcome).toBe('blocked')
    expect(w.driver('root').sent).toHaveLength(1)
    expect(w.driver('root').sent[0].text).toContain('@1 (wt-c1, api) is blocked: "It is asking:\n  Database: Postgres or SQLite? (options: Postgres, SQLite)')

    expect(await w.service.messageAgent('root', { handle: '@1', text: 'SQLite' })).toMatch(/Answered @1's question/)
    expect(w.driver(w.child).answers).toEqual([{ id: 'q1', answer: { kind: 'question', answers: { 'Postgres or SQLite?': 'SQLite' } } }])
    expect(w.d().outcome).toBeNull()
    // The answer went straight in: nothing waits in the child's inbox, and no new turn was sent.
    expect(w.store.inbox(w.child)).toEqual([])
    expect(w.store.messages(w.d().id).at(-1)).toMatchObject({ direction: 'down', kind: 'answer', text: 'SQLite', deliveredAt: expect.any(Number) })
    expect(w.driver(w.child).sent).toHaveLength(1)
    // Its turn carries on and reports as usual.
    w.driver(w.child).finish('done', 'Used SQLite.')
    await flush()
    expect(w.d()).toMatchObject({ outcome: 'reported', result: 'Used SQLite.' })
  })

  it('denies a permission request with the text, and approves only what the mode allows anyway', async () => {
    const w = await withChild()
    w.driver(w.child).emit({ t: 'session', info: { permissionMode: 'auto' } })
    w.driver(w.child).ask(permission('p1', 'Bash', { command: 'rm -rf build' }))
    await flush()
    expect(w.driver('root').sent[0].text).toMatch(/waiting for permission to use Bash[\s\S]*Input: \{"command":"rm -rf build"\}/)

    await expect(w.service.messageAgent('root', { handle: '@1', text: '', approve: true })).rejects.toThrow(
      /Not approved: Orbital can't tell whether its mode \(auto\) allows Bash\. .*or ask the human/
    )
    expect(w.driver(w.child).answers).toEqual([])
    await expect(w.service.messageAgent('root', { handle: '@1', text: ' ' })).rejects.toThrow(/answer it with text/)
    expect(await w.service.messageAgent('root', { handle: '@1', text: "Don't delete build." })).toMatch(/Denied @1's request to use Bash/)
    expect(w.driver(w.child).answers[0]).toEqual({ id: 'p1', answer: { kind: 'permission', decision: 'deny', message: "Don't delete build." } })

    w.driver(w.child).ask(permission('p2', 'Edit', { file_path: 'src/app.ts' }))
    expect(await w.service.messageAgent('root', { handle: '@1', text: '', approve: true })).toMatch(/Approved @1's request to use Edit/)
    expect(w.driver(w.child).answers[1]).toEqual({ id: 'p2', answer: { kind: 'permission', decision: 'allow' } })

    w.driver(w.child).ask(permission('p3', 'Write', { file_path: '../other/app.ts' }))
    await expect(w.service.messageAgent('root', { handle: '@1', text: '', approve: true })).rejects.toThrow(/outside its worktree/)
    // A mid-tree caller is told to send it up instead of asking the human.
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.driver(g).ask(permission('p4', 'WebFetch', { url: 'https://example.com' }))
    await expect(w.service.messageAgent(w.child, { handle: '@2', text: '', approve: true })).rejects.toThrow(/report it to your parent as blocked/)
  })

  it('refuses what it cannot do: approving with nothing open, a closed tab, a stopped child, outside the subtree', async () => {
    const w = await withChild()
    await expect(w.service.messageAgent('root', { handle: '@1', text: 'x', approve: true })).rejects.toThrow(/nothing to approve/)
    await expect(w.service.messageAgent('root', { handle: '@1', text: '' })).rejects.toThrow(/needs text/)
    await expect(w.service.messageAgent(w.child, { handle: '@1', text: 'x' })).rejects.toThrow(/No agent @1 under you/)
    await w.service.stopAgent('root', { handle: '@1' })
    await expect(w.service.messageAgent('root', { handle: '@1', text: 'x' })).rejects.toThrow(/was stopped/)
    const other = w.childOf(await w.service.delegate('root', { brief: 'other' }))
    w.closeTab(other)
    await expect(w.service.messageAgent('root', { handle: '@2', text: 'x' })).rejects.toThrow(/tab is closed/)
  })

  it("keeps a steer out of the human's message in the child, and sends it as its own turn after", async () => {
    const w = await withChild()
    w.driver(w.child).finish('interrupted')
    // Queued while the tab shows the terminal, so the human's message gets there first.
    w.tabs.get(w.child)!.view = 'terminal'
    await w.service.messageAgent('root', { handle: '@1', text: 'And update the docs.' })
    w.tabs.get(w.child)!.view = 'chat'
    await w.session(w.child)!.send({ text: 'what are you doing?' })
    expect(w.driver(w.child).sent.at(-1)).toEqual({ text: 'what are you doing?' })
    expect(w.store.inbox(w.child)).toMatchObject([{ kind: 'steer', text: 'And update the docs.' }])
    w.driver(w.child).finish('done', 'Just looking.')
    await flush()
    expect(w.driver(w.child).sent.at(-1)).toMatchObject({ origin: 'steer', text: expect.stringContaining('And update the docs.') })
  })

  it('queues for a child in the terminal view', async () => {
    const w = await withChild()
    w.tabs.get(w.child)!.view = 'terminal'
    expect(await w.service.messageAgent('root', { handle: '@1', text: 'later' })).toMatch(/Queued for @1/)
    expect(w.store.inbox(w.child)).toHaveLength(1)
  })
})

describe('blocked wakes from requests', () => {
  it("doesn't wake anyone for a tab that wasn't delegated, or for a stopped child", async () => {
    const w = await withChild()
    w.service.requestOpened('root', QUESTION)
    await w.service.stopAgent('root', { handle: '@1' })
    w.service.requestOpened(w.child, QUESTION)
    await flush()
    expect(w.store.messages(w.d().id)).toEqual([])
  })

  it("doesn't wake the parent for a request in a turn the human started in the child", async () => {
    const w = await withChild()
    w.driver(w.child).finish('interrupted')
    await w.session(w.child)!.send({ text: 'try the migration' })
    w.driver(w.child).ask(QUESTION)
    await flush()
    expect(w.store.messages(w.d().id)).toEqual([])
    expect(w.driver('root')?.sent ?? []).toEqual([])
  })

  it('words each kind of request for the parent', () => {
    expect(requestText(QUESTION)).toBe('It is asking:\nDatabase: Postgres or SQLite? (options: Postgres, SQLite)\nAnswer it with message_agent.')
    expect(requestText({ ...permission('p', 'Bash', { command: 'make' }), title: 'Run: make', description: 'Builds it' })).toBe(
      'It is waiting for permission to use Bash (Run: make).\nBuilds it\nInput: {"command":"make"}\nAnswer it with message_agent. Your text denies it, with the text as the reason; approve: true allows it, if its mode would anyway.'
    )
    expect(requestText({ kind: 'plan', id: 'x', plan: '1. do' })).toMatch(/^It is asking to approve a plan:\n1\. do/)
  })
})

describe('approvalRefusal', () => {
  const cwd = resolve('/repo/wt')
  it('approves edits inside the worktree in acceptEdits or auto', () => {
    expect(approvalRefusal('claude', 'auto', permission('a', 'Edit', { file_path: 'src/a.ts' }), cwd)).toBeNull()
    expect(approvalRefusal('claude', 'acceptEdits', permission('a', 'NotebookEdit', { notebook_path: join(cwd, 'n.ipynb') }), cwd)).toBeNull()
  })

  it('refuses whatever it cannot tell the mode allows', () => {
    expect(approvalRefusal('claude', 'default', permission('a', 'Edit', { file_path: 'src/a.ts' }), cwd)).toMatch(/asks before every edit/)
    expect(approvalRefusal('claude', undefined, permission('a', 'Write', { file_path: 'a' }), cwd)).toMatch(/\(default\)/)
    expect(approvalRefusal('claude', 'auto', permission('a', 'Write', { file_path: resolve('/elsewhere/a.ts') }), cwd)).toMatch(/outside its worktree/)
    expect(approvalRefusal('claude', 'auto', permission('a', 'Edit', {}), cwd)).toMatch(/which file/)
    expect(approvalRefusal('claude', 'auto', permission('a', 'Bash', { command: 'ls' }), cwd)).toMatch(/can't tell whether/)
    expect(approvalRefusal('codex', 'acceptEdits', permission('a', 'shell', { command: 'ls' }), cwd)).toMatch(/beyond its sandbox/)
    expect(approvalRefusal('gemini', 'auto', permission('a', 'Read', {}), cwd)).toMatch(/gemini/)
  })

  it('never approves a read: one only asks when the mode does not allow it', () => {
    expect(approvalRefusal('claude', 'default', permission('a', 'Read', { file_path: '/etc/hosts' }), cwd)).toMatch(/only asks when its mode/)
    expect(approvalRefusal('claude', 'auto', permission('a', 'Grep', { pattern: 'x' }), cwd)).toMatch(/only asks when its mode/)
  })

  it('never approves an edit to a protected path, inside the worktree or not', () => {
    for (const file of ['.git/config', '.claude/settings.json', 'sub/.Claude/agents/x.md', '.vscode/tasks.json', '.husky/pre-commit', '.mcp.json', '.gitmodules', '.git']) {
      expect(approvalRefusal('claude', 'auto', permission('a', 'Write', { file_path: file }), cwd)).toMatch(/protected path/)
    }
    // Lookalikes are ordinary files.
    expect(approvalRefusal('claude', 'auto', permission('a', 'Write', { file_path: '.github/workflows/ci.yml' }), cwd)).toBeNull()
    expect(approvalRefusal('claude', 'auto', permission('a', 'Edit', { file_path: 'docs/.claude-notes.md' }), cwd)).toBeNull()
  })
})

describe('closing tabs', () => {
  it('cancels a closed child, saves its last transcript items, and tells the parent it was closed', async () => {
    const w = await withChild()
    w.driver(w.child).emit({ t: 'item', item: { kind: 'assistant', id: 'x1', markdown: 'Working on the endpoint', final: true } })
    w.closeTab(w.child)
    await flush()
    expect(w.d()).toMatchObject({ outcome: 'cancelled', transcript: 'user (delegation-brief): do it\nassistant: Working on the endpoint' })
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'failed', text: '@1 was closed.', auto: true }])
    expect(w.driver('root').sent[0].text).toBe('[Orbital] Updates from your agents:\n- @1 failed: "@1 was closed."')
    expect(await w.service.agentStatus('root', { handle: '@1' })).toMatch(
      /saved as it closed:\nuser \(delegation-brief\): do it\nassistant: Working on the endpoint/
    )
  })

  it('leaves a child that already reported as reported, with only its snapshot added', async () => {
    const w = await withChild()
    w.driver(w.child).finish('done', 'All done.')
    await flush()
    w.closeTab(w.child)
    expect(w.d()).toMatchObject({ outcome: 'reported', result: 'All done.' })
    expect(w.d().transcript).toMatch(/assistant: All done\./)
    expect(w.store.messages(w.d().id).map((m) => m.kind)).toEqual(['done'])
  })

  it("orphans a closed parent's children to the nearest living ancestor, whose inbox their reports reach", async () => {
    const w = await withChild()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.closeTab(w.child)
    expect(w.store.bySeq('p1', 2)).toMatchObject({ parentTabId: 'root', outcome: 'orphaned' })
    // Still counted as open: it is running.
    expect(w.store.openUnderRoot('root')).toBe(1)
    await flush()
    w.driver('root').finish('done', 'noted')
    w.driver(g).finish('done', 'G done.')
    await flush()
    expect(w.store.bySeq('p1', 2)).toMatchObject({ outcome: 'reported' })
    expect(w.driver('root').sent.at(-1)?.text).toMatch(/@2 \(wt-c2, api\) finished \(from its last message\): "G done\."/)
  })

  it("hands a closed parent's undelivered reports from settled children to the heir", async () => {
    const w = await withChild()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    // The child is busy, so the grandchild's report waits in its inbox.
    w.driver(g).finish('done', 'G done.')
    await flush()
    expect(w.store.inbox(w.child)).toHaveLength(1)
    expect(w.store.bySeq('p1', 2)?.outcome).toBe('reported')
    w.closeTab(w.child, 'stop')
    await flush()
    expect(w.store.bySeq('p1', 2)).toMatchObject({ parentTabId: 'root', outcome: 'reported' })
    w.driver('root').finish('done', 'ok')
    await flush()
    expect(w.driver('root').sent.at(-1)?.text).toMatch(/@2 \(wt-c2, api\) finished \(from its last message\): "G done\."/)
  })

  it('stops the whole subtree when asked to', async () => {
    const w = await withChild()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.closeTab('root', 'stop')
    await flush()
    expect(w.store.list('p1').map((d) => d.outcome)).toEqual(['cancelled', 'cancelled'])
    expect(w.tabs.get(g)?.status).toBe('idle')
    expect(w.store.messages(w.store.bySeq('p1', 2)!.id)).toEqual([])
  })

  it('lets an orphan whose root closed delegate, heading its own tree', async () => {
    const w = await withChild()
    w.closeTab('root')
    expect(w.d()).toMatchObject({ rootTabId: null, outcome: 'orphaned' })
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    expect(w.store.bySeq('p1', 2)).toMatchObject({ parentTabId: w.child, rootTabId: w.child, depth: 2 })
    expect(w.tabs.get(g)?.delegation).toMatchObject({ parentTabId: w.child, rootTabId: w.child })
  })

  it("keeps the reports of a closed root's orphans on their delegation", async () => {
    const w = await withChild()
    w.closeTab('root')
    expect(w.d()).toMatchObject({ parentTabId: null, outcome: 'orphaned' })
    w.driver(w.child).finish('done', 'Nobody to tell.')
    await flush()
    expect(w.store.messages(w.d().id)).toMatchObject([{ kind: 'done', deliveredAt: null }])
    expect(w.store.pendingReceivers()).toEqual([])
  })
})

describe('restart reconciliation', () => {
  it('steers a child whose turn the restart cut off, once, counting the wake', async () => {
    const w = await withChild()
    w.restart()
    await w.service.reconcile()
    await flush()
    expect(w.driver(w.child).sent).toEqual([{ text: `[Orbital] From your parent agent:\n- steer: "${RESTART_STEER}"`, origin: 'steer' }])
    expect(w.d().autoWakes).toBe(1)
    // That turn is the parent's business, so it reports back.
    w.driver(w.child).finish('done', 'Picked up where I was.')
    await flush()
    expect(w.d().outcome).toBe('reported')

    // Idle at the next restart: no steer.
    w.restart()
    await w.service.reconcile()
    await flush()
    expect(w.store.messages(w.d().id).filter((m) => m.kind === 'steer')).toHaveLength(1)
  })

  it('does not steer a child that was stopped or finished', async () => {
    const w = await withChild()
    w.driver(w.child).finish('interrupted')
    w.restart()
    await w.service.reconcile()
    expect(w.store.messages(w.d().id)).toEqual([])
  })

  it('orphans children whose parent tab is gone, and delivers what waited', async () => {
    const w = await withChild()
    const g = w.childOf(await w.service.delegate(w.child, { brief: 'deeper' }))
    await flush()
    w.tabs.get('root')!.view = 'terminal'
    // It waits on @2, so it reports for itself rather than leaving it to the auto-report.
    w.service.report(w.child, { kind: 'done', text: 'C done.' })
    w.driver(w.child).finish('done', 'C done.')
    await flush()
    expect(w.store.inbox('root')).toHaveLength(1)
    // The child's tab went away without settling its tree (an older build, a crash).
    w.tabs.delete(w.child)
    w.store.setParent(w.store.bySeq('p1', 2)!.id, null)
    w.tabs.get('root')!.view = 'chat'
    w.restart()
    await w.service.reconcile()
    await flush()
    expect(w.store.bySeq('p1', 2)).toMatchObject({ parentTabId: 'root', outcome: 'orphaned' })
    expect(w.driver('root').sent).toHaveLength(1)
    expect(w.driver('root').sent[0].text).toMatch(/@1 finished: "C done\."/)
    // The grandchild was cut off too: it gets its steer, and its report now goes to the root.
    expect(w.driver(g).sent[0]).toMatchObject({ origin: 'steer' })
    w.driver('root').finish('done', 'ok')
    w.driver(g).finish('done', 'G done.')
    await flush()
    expect(w.driver('root').sent.at(-1)?.text).toMatch(/@2 \(wt-c2, api\) finished \(from its last message\): "G done\."/)
  })
})

describe('wake-cap reset', () => {
  it("resets a tree's wake counters when the human carries on in its root, and retries held-back updates", async () => {
    const w = world({ maxWakesPerRoot: 1 })
    const a = w.childOf(await w.service.delegate('root', { brief: 'a' }))
    const b = w.childOf(await w.service.delegate('root', { brief: 'b' }))
    const g = w.childOf(await w.service.delegate(a, { brief: 'deeper' }))
    await flush()
    w.driver(b).finish('done', 'B done')
    await flush()
    w.driver(a).finish('interrupted')
    w.driver(g).finish('done', 'G done')
    await flush()
    expect(w.store.inbox(a)).toHaveLength(1)
    expect(w.store.rootWakes('root')).toBe(1)
    w.driver('root').finish('done', 'ok')
    await flush()

    // A turn the human starts in a child is not the root's: nothing resets.
    await w.session(b)!.send({ text: 'hello' })
    expect(w.store.rootWakes('root')).toBe(1)

    // A turn the root's agent started by itself (no send) is not the human either.
    w.driver('root').emit({ t: 'turn', turnId: 'Tbg', state: 'running' })
    expect(w.store.rootWakes('root')).toBe(1)
    w.driver('root').emit({ t: 'turn', turnId: 'Tbg', state: 'done' })
    await flush()

    await w.session('root')!.send({ text: 'carry on' })
    await flush()
    // Reset, then spent again on the update the cap had held back in child a.
    expect(w.driver(a).sent.at(-1)).toMatchObject({ origin: 'agent-update', text: expect.stringContaining('G done') })
    expect(w.store.rootWakes('root')).toBe(1)
    expect(w.store.bySeq('p1', 2)!.autoWakes).toBe(0)
  })
})

/**
 * Worktrees over the test world: each tab sits in its `worktree` (a name that
 * doubles as the id), the root's is a root checkout, and removing one closes
 * its tabs the way releaseWorktreeRuntime does. Git is stubbed: `dirty` paths
 * have changes, `merged` holds `branch->into` pairs.
 */
function withWorktrees() {
  const kinds = new Map<string, WorktreeKind>([['wt-root', 'root']])
  const repos = new Map<string, string>()
  const dirty = new Set<string>()
  const merged = new Set<string>()
  const removed: { id: string; force: boolean }[] = []
  const worktreeOf = (tabId: string): WorktreeFacts | undefined => {
    const t = w.tabs.get(tabId)
    if (!t) return undefined
    return {
      id: t.worktree,
      kind: kinds.get(t.worktree) ?? 'linked',
      name: t.worktree,
      path: `C:/wt/${t.worktree}`,
      branch: t.worktree === 'wt-root' ? 'b-root' : `b-${t.worktree}`,
      repoId: repos.get(t.worktree) ?? 'r1',
      repo: 'api',
      repoBranch: 'main',
      agentTabIds: [...w.tabs.values()].filter((x) => x.worktree === t.worktree).map((x) => x.tabId)
    }
  }
  // Its closures only run once `w` exists.
  const w = world(
    {},
    {
      worktreeOf,
      removeWorktree: async (id, { force }) => {
        if (!force && dirty.has(`C:/wt/${id}`)) throw new Error('The worktree has uncommitted changes.')
        removed.push({ id, force })
        for (const t of [...w.tabs.values()]) if (t.worktree === id) w.closeTab(t.tabId)
      },
      isClean: async (path) => !dirty.has(path),
      isMerged: async (_path, branch, into) => merged.has(`${branch}->${into}`)
    }
  )
  return Object.assign(w, { kinds, repos, dirty, merged, removed })
}

describe('remove_worktree', () => {
  it("stops a running child, cancels its delegation, and removes its worktree without a 'was closed' report", async () => {
    const w = withWorktrees()
    const child = w.childOf(await w.service.delegate('root', { brief: 'do it' }))
    await flush()
    expect(w.tabs.get(child)?.status).toBe('working')
    const reply = await w.service.removeWorktree('root', { handle: '@1' })
    expect(reply).toBe('Removed worktree wt-c1 (@1). Its branch b-wt-c1 is kept.')
    expect(w.removed).toEqual([{ id: 'wt-c1', force: false }])
    expect(w.store.bySeq('p1', 1)?.outcome).toBe('cancelled')
    expect(w.store.messages(w.store.bySeq('p1', 1)!.id)).toEqual([])
    expect(w.tabs.has(child)).toBe(false)
  })

  it('keeps the outcome of a child that already reported', async () => {
    const w = withWorktrees()
    const child = w.childOf(await w.service.delegate('root', { brief: 'do it' }))
    await flush()
    w.driver(child).finish('done', 'Merged-ready on b-wt-c1.')
    await flush()
    await w.service.removeWorktree('root', { handle: '@1' })
    expect(w.store.bySeq('p1', 1)).toMatchObject({ outcome: 'reported', result: 'Merged-ready on b-wt-c1.' })
  })

  it("refuses outside the caller's subtree, root checkouts, its own worktree, others' agents, and closed tabs", async () => {
    const w = withWorktrees()
    const c1 = w.childOf(await w.service.delegate('root', { brief: 'one' }))
    const c2 = w.childOf(await w.service.delegate('root', { brief: 'two' }))
    const g = w.childOf(await w.service.delegate(c1, { brief: 'three' }))
    await flush()
    // A sibling's child is not under c2; nor is anything above the caller.
    await expect(w.service.removeWorktree(c2, { handle: '@3' })).rejects.toThrow(/No agent @3 under you/)
    await expect(w.service.removeWorktree(c1, { handle: '@1' })).rejects.toThrow(/No agent @1 under you/)
    // @3 started in its parent's own worktree.
    w.tabs.get(g)!.worktree = w.tabs.get(c1)!.worktree
    await expect(w.service.removeWorktree(c1, { handle: '@3' })).rejects.toThrow(/wt-c1 is your own worktree/)
    // @2 started in the root checkout.
    w.tabs.get(c2)!.worktree = 'wt-root'
    await expect(w.service.removeWorktree('root', { handle: '@2' })).rejects.toThrow(/root checkout, which is never removed/)
    // The human's own agent shares @1's worktree.
    w.addTab('human').worktree = 'wt-c1'
    await expect(w.service.removeWorktree('root', { handle: '@1' })).rejects.toThrow(/an agent not under you/)
    w.tabs.delete('human')
    w.closeTab(g)
    await expect(w.service.removeWorktree(c1, { handle: '@3' })).rejects.toThrow(/tab is closed/)
    expect(w.removed).toEqual([])
    expect(w.store.list('p1').map((d) => d.outcome)).toEqual([null, null, 'cancelled'])
  })

  it('refuses a worktree delegation did not open, even for a child started in it', async () => {
    const w = withWorktrees()
    w.addTab('human').worktree = 'wt-mine'
    const child = w.childOf(await w.service.delegate('root', { brief: 'do it', worktree: 'wt-mine' }))
    w.tabs.delete('human')
    await flush()
    expect(w.store.bySeq('p1', 1)).toMatchObject({ worktreeId: null })
    await expect(w.service.removeWorktree('root', { handle: '@1' })).rejects.toThrow(/wt-mine wasn't opened by a delegation under you/)
    expect(w.removed).toEqual([])
    expect(w.tabs.get(child)?.status).toBe('working')
    // Nor is it offered for cleanup once the child is done and its branch merged.
    w.driver(child).finish('done', 'done')
    await flush()
    w.merged.add('b-wt-mine->b-root')
    expect(await w.service.mergedChildWorktrees('root')).toEqual([])
  })

  it('reopens what it cancelled when the removal itself fails', async () => {
    const w = withWorktrees()
    w.childOf(await w.service.delegate('root', { brief: 'do it' }))
    await flush()
    // Clean when checked, dirty by the time the lifecycle looks.
    const isClean = async (): Promise<boolean> => {
      w.dirty.add('C:/wt/wt-c1')
      return true
    }
    Object.assign(w.service['deps'], { isClean })
    await expect(w.service.removeWorktree('root', { handle: '@1' })).rejects.toThrow(
      /Couldn't remove wt-c1: The worktree has uncommitted changes\. Its agents were interrupted, but their delegations are still open/
    )
    expect(w.store.bySeq('p1', 1)?.outcome).toBeNull()
    expect(w.removed).toEqual([])
  })

  it('refuses uncommitted changes before stopping anything, unless forced', async () => {
    const w = withWorktrees()
    const child = w.childOf(await w.service.delegate('root', { brief: 'do it' }))
    await flush()
    w.dirty.add('C:/wt/wt-c1')
    await expect(w.service.removeWorktree('root', { handle: '@1' })).rejects.toThrow(/uncommitted changes.*force: true/)
    expect(w.store.bySeq('p1', 1)?.outcome).toBeNull()
    expect(w.tabs.get(child)?.status).toBe('working')
    await w.service.removeWorktree('root', { handle: '@1', force: true })
    expect(w.removed).toEqual([{ id: 'wt-c1', force: true }])
  })
})

describe('merged child worktrees', () => {
  it("offers a finished tree's clean, merged, idle child worktrees, and removes only those", async () => {
    const w = withWorktrees()
    const kids: string[] = []
    for (const brief of ['merged', 'dirty', 'still open', 'unmerged', 'other repo', 'shared']) {
      kids.push(w.childOf(await w.service.delegate('root', { brief })))
    }
    await flush()
    for (const [i, kid] of kids.entries()) if (i !== 2) w.driver(kid).finish('done', `done ${i}`)
    await flush()
    w.merged.add('b-wt-c1->b-root')
    w.merged.add('b-wt-c2->b-root')
    w.dirty.add('C:/wt/wt-c2')
    w.merged.add('b-wt-c3->b-root')
    // Another repo's child is measured against that repo's root checkout branch.
    w.repos.set('wt-c5', 'r2')
    w.merged.add('b-wt-c5->main')
    w.merged.add('b-wt-c6->b-root')
    w.addTab('human').worktree = 'wt-c6'

    const offered = await w.service.mergedChildWorktrees('root')
    expect(offered).toEqual([
      { worktreeId: 'wt-c1', name: 'wt-c1', repo: 'api', branch: 'b-wt-c1', path: 'C:/wt/wt-c1', mergedInto: 'b-root', handles: ['@1'] },
      { worktreeId: 'wt-c5', name: 'wt-c5', repo: 'api', branch: 'b-wt-c5', path: 'C:/wt/wt-c5', mergedInto: 'main', handles: ['@5'] }
    ])
    // Only a root's own tree: a child asks about nothing.
    expect(await w.service.mergedChildWorktrees(kids[0])).toEqual([])

    const result = await w.service.removeMergedChildWorktrees('root', ['wt-c1', 'wt-c2'])
    expect(result).toEqual({
      removed: ['wt-c1'],
      failed: [{ worktreeId: 'wt-c2', error: expect.stringMatching(/no longer a merged, clean, finished child worktree/) }]
    })
    expect(w.removed).toEqual([{ id: 'wt-c1', force: false }])
    expect(w.store.bySeq('p1', 1)?.outcome).toBe('reported')
  })
})
