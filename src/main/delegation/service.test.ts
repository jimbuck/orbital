import { describe, expect, it } from 'vitest'
import type { ChatAnswer, ChatCapabilities, ChatEvent, ChatInput } from '@shared/chat'
import type { DelegationSettings, TabDelegation } from '@shared/types'
import type { AgentDriver, ChatStartOptions } from '../services/agents/chat/driver'
import { memoryChatEventStore } from '../services/agents/chat/event-log'
import { ChatSessionService } from '../services/agents/chat/session-service'
import { memoryDelegationStore } from './store'
import { DelegationService, childPermissionMode, parseHandle, type TabFacts } from './service'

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
  async respond(_id: string, _answer: ChatAnswer): Promise<void> {}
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

function world(limits: Partial<DelegationSettings> = {}) {
  const store = memoryDelegationStore()
  const tabs = new Map<string, TabFacts & { view: 'chat' | 'terminal' }>()
  const drivers = new Map<string, Driver>()
  const sessions = new Map<string, ChatSessionService>()
  const order: string[] = []
  let n = 0

  const session = (tabId: string): ChatSessionService | undefined => {
    const tab = tabs.get(tabId)
    if (!tab || tab.view !== 'chat') return undefined
    let s = sessions.get(tabId)
    if (!s) {
      s = new ChatSessionService(
        { tabId, agentId: 'claude', provider: 'claude', hasSession: false },
        {
          store: memoryChatEventStore(),
          broadcast: () => undefined,
          createDriver: () => {
            const d = new Driver()
            drivers.set(tabId, d)
            return d
          },
          prepareStart: async () => ({ opts: { tabId, agentId: 'claude', cwd: tab.path, env: {} } }),
          reportStatus: (id, status) => {
            const t = tabs.get(id)
            if (t) t.status = status
          },
          recordSession: () => undefined,
          canRun: (id) => tabs.get(id)?.view === 'chat',
          turnStarted: (id, origin) => service.turnStarted(id, origin),
          turnEnded: (id, end) => service.turnEnded(id, end),
          pendingUpdates: (id) => service.pendingUpdates(id)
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

  const service: DelegationService = new DelegationService({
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
        void session(id)!.send({ text: args.brief, origin: 'delegation-brief' })
        return { tabId: id, worktree: tab.worktree, repo: tab.repo, branch: tab.branch, path: tab.path }
      }
    }
  })

  addTab('root')
  const driver = (tabId: string): Driver => drivers.get(tabId)!
  const childOf = (reply: string): string => {
    const handle = /"handle":"(@\d+)"/.exec(reply)![1]
    return store.bySeq('p1', parseHandle(handle)!)!.childTabId!
  }
  return { store, tabs, service, session, driver, childOf, order, addTab }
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
