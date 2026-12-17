import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView, ChatAnswer, ChatCapabilities, ChatEvent, ChatEventEnvelope, ChatInput, PermissionMode, TurnItem, TurnUsage } from '@shared/chat'
import type { TerminalStatus } from '@shared/types'
import type { AgentDriver, ChatStartOptions } from './driver'
import { memoryChatEventStore } from './event-log'
import type { LoopSignal } from './loops'
import {
  COMPACT_AFTER,
  ChatSessionService,
  IDLE_COMPACT_AFTER_MS,
  IDLE_COMPACT_PROMPT,
  emptyFold,
  foldEvent,
  keepArtifacts,
  loopStopPrompt,
  switchAgentView,
  versionGap,
  startModeFor,
  withSessionChoices,
  type ChatServiceDeps,
  type ViewSwitchDeps
} from './session-service'

const CAPS: ChatCapabilities = {
  streaming: true,
  images: true,
  permissions: true,
  planMode: true,
  interrupt: true,
  resume: true,
  setModel: true,
  setPermissionMode: true,
  slashCommands: true,
  terminalView: true,
  artifacts: true,
  publish: true
}

class FakeDriver implements AgentDriver {
  readonly kind = 'claude-sdk' as const
  readonly capabilities = CAPS
  private listener: ((e: ChatEvent) => void) | null = null
  started: ChatStartOptions | null = null
  sent: ChatInput[] = []
  stopped = false
  interrupted = false
  answers: [string, ChatAnswer][] = []
  modes: string[] = []
  preApproved: [string, unknown][] = []
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.modes.push(mode)
  }
  preApprove(tool: string, input: unknown): void {
    this.preApproved.push([tool, input])
  }
  async start(opts: ChatStartOptions): Promise<void> {
    this.started = opts
  }
  async send(input: ChatInput): Promise<void> {
    this.sent.push(input)
  }
  async interrupt(): Promise<void> {
    this.interrupted = true
    this.emit({ t: 'turn', turnId: 'T', state: 'interrupted' })
  }
  async respond(id: string, answer: ChatAnswer): Promise<void> {
    this.answers.push([id, answer])
    this.emit({ t: 'request-done', id })
  }
  async stop(): Promise<void> {
    this.stopped = true
  }
  on(l: (e: ChatEvent) => void): () => void {
    this.listener = l
    return () => (this.listener = null)
  }
  emit(e: ChatEvent): void {
    this.listener?.(e)
  }
}

function setup(opts: { hasSession?: boolean; store?: ReturnType<typeof memoryChatEventStore> } = {}) {
  const store = opts.store ?? memoryChatEventStore()
  const drivers: FakeDriver[] = []
  const envelopes: ChatEventEnvelope[] = []
  const statuses: TerminalStatus[] = []
  const recorded: string[] = []
  const release = vi.fn()
  const deps: ChatServiceDeps = {
    store,
    broadcast: (env) => envelopes.push(env),
    createDriver: () => {
      const d = new FakeDriver()
      drivers.push(d)
      return d
    },
    prepareStart: async () => ({
      opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {}, session: { id: 'S1', resume: false } },
      release
    }),
    reportStatus: (_tab, s) => statuses.push(s),
    recordSession: (_tab, id) => recorded.push(id),
    sdkVersion: () => '0.3.332'
  }
  const service = new ChatSessionService({ tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: !!opts.hasSession }, deps)
  // drivers[0] is the capability probe made by the constructor.
  const driver = (): FakeDriver => drivers.at(-1)!
  return { service, store, envelopes, statuses, recorded, release, driver, drivers }
}

const assistant = (id: string, markdown: string): TurnItem => ({ kind: 'assistant', id, markdown, final: true })

describe('foldEvent', () => {
  it('upserts items in place, folds deltas, tracks requests and the turn, and resets', () => {
    const s = emptyFold({ tabId: 't', agentId: 'a', provider: 'claude', driver: 'claude-sdk', capabilities: CAPS, state: 'idle' })
    foldEvent(s, { t: 'turn', turnId: 'T', state: 'running' })
    foldEvent(s, { t: 'item', item: { kind: 'user', id: 'u', text: 'hi', createdAt: 5 } })
    foldEvent(s, { t: 'delta', itemId: 'a1', kind: 'assistant', text: 'He' })
    foldEvent(s, { t: 'delta', itemId: 'a1', kind: 'assistant', text: 'llo' })
    expect(s.items[1]).toEqual({ kind: 'assistant', id: 'a1', markdown: 'Hello', final: false })
    foldEvent(s, { t: 'item', item: assistant('a1', 'Hello!') })
    expect(s.items.map((i) => i.id)).toEqual(['u', 'a1'])
    expect(s.items[1]).toMatchObject({ markdown: 'Hello!', final: true })
    foldEvent(s, { t: 'item', item: { kind: 'user', id: 'u', text: 'edited' } })
    expect(s.items[0]).toMatchObject({ text: 'edited', createdAt: 5 })
    foldEvent(s, { t: 'request', req: { kind: 'plan', id: 'r', plan: 'p' } })
    expect(s.requests).toHaveLength(1)
    foldEvent(s, { t: 'request-done', id: 'r' })
    expect(s.requests).toHaveLength(0)
    foldEvent(s, { t: 'turn', turnId: 'T', state: 'done', usage: { outputTokens: 3 } })
    expect(s.turn).toBeNull()
    expect(s.session.lastTurnUsage).toEqual({ outputTokens: 3 })
    foldEvent(s, { t: 'reset', items: [assistant('x', 'only')] })
    expect(s.items.map((i) => i.id)).toEqual(['x'])
  })
})

describe('ChatSessionService', () => {
  it('starts the driver lazily on first send, with the prepared options', async () => {
    const t = setup()
    expect(t.drivers).toHaveLength(1) // the probe only
    await t.service.send({ text: '  hello  ' })
    expect(t.driver().started?.session).toEqual({ id: 'S1', resume: false })
    expect(t.driver().sent).toEqual([{ text: 'hello' }])
    await t.service.send({ text: 'again' })
    expect(t.drivers).toHaveLength(2)
  })

  it('numbers every event, persists all but deltas, and serves a snapshot at a cut-point', async () => {
    const t = setup()
    await t.service.send({ text: 'hi' })
    const d = t.driver()
    d.emit({ t: 'turn', turnId: 'T', state: 'running' })
    d.emit({ t: 'delta', itemId: 'a', kind: 'assistant', text: 'O' })
    d.emit({ t: 'item', item: assistant('a', 'OK') })
    const seqs = t.envelopes.map((e) => e.seq)
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    const snap = t.service.snapshot()
    expect(snap.seq).toBe(seqs.at(-1))
    expect(snap.turn).toEqual({ turnId: 'T', state: 'running' })
    expect(snap.items).toEqual([assistant('a', 'OK')])
    const stored = t.store.rows.get('t1')!
    expect(stored.some((r) => r.event.t === 'delta')).toBe(false)
    expect(stored.length).toBe(seqs.length - 1)
  })

  it('reloads the same conversation after a restart, closing what was left open', async () => {
    const first = setup()
    await first.service.send({ text: 'hi' })
    first.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    first.driver().emit({ t: 'item', item: assistant('a', 'partial') })
    first.driver().emit({ t: 'request', req: { kind: 'plan', id: 'r', plan: 'p' } })
    const lastSeq = first.envelopes.at(-1)!.seq

    const second = setup({ store: first.store })
    const snap = second.service.snapshot()
    expect(snap.items).toEqual([assistant('a', 'partial')])
    expect(snap.turn).toEqual({ turnId: 'T', state: 'interrupted' })
    expect(snap.requests).toEqual([{ kind: 'plan', id: 'r', plan: 'p', stale: true }])
    expect(snap.seq).toBeGreaterThan(lastSeq)
  })

  it('keeps a question left open across a restart, and answers it with a message', async () => {
    const first = setup()
    await first.service.send({ text: 'hi' })
    first.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    const q = { kind: 'question' as const, id: 'q', questions: [{ question: 'Which DB?', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }] }
    first.driver().emit({ t: 'request', req: q })

    const second = setup({ store: first.store })
    expect(second.service.snapshot().requests).toEqual([{ ...q, stale: true }])
    // Loading it again does not add it again.
    expect(setup({ store: first.store }).service.snapshot().requests).toEqual([{ ...q, stale: true }])

    await second.service.respond('q', { kind: 'question', answers: { 'Which DB?': 'Postgres' } })
    expect(second.service.snapshot().requests).toEqual([])
    expect(second.driver().sent.at(-1)?.text).toBe(
      'My answer to the question you asked before the session was interrupted:\n\n- Which DB?\n  → Postgres'
    )
  })

  it('dismisses a stale question on an empty answer, sending nothing', async () => {
    const first = setup()
    await first.service.send({ text: 'hi' })
    first.driver().emit({ t: 'request', req: { kind: 'question', id: 'q', questions: [{ question: 'A?', options: [] }] } })
    const second = setup({ store: first.store })
    second.service.snapshot()
    await second.service.respond('q', { kind: 'dismiss' })
    expect(second.service.snapshot().requests).toEqual([])
    expect(second.drivers.flatMap((d) => d.sent)).toEqual([])
  })

  it('approves a stale plan in the mode picked, by message', async () => {
    const first = setup()
    await first.service.send({ text: 'plan it' })
    first.driver().emit({ t: 'request', req: { kind: 'plan', id: 'p', plan: 'Do X' } })
    const second = setup({ store: first.store })
    second.service.snapshot()
    await second.service.respond('p', { kind: 'plan', approve: true, mode: 'acceptEdits' })
    expect(second.driver().modes).toEqual(['acceptEdits'])
    expect(second.driver().sent.at(-1)?.text).toMatch(/^I approve the plan you proposed/)
    expect(second.service.snapshot().requests).toEqual([])
  })

  it('allows a stale permission once, and drops its "always allow"', async () => {
    const first = setup()
    await first.service.send({ text: 'go' })
    const req = { kind: 'permission' as const, id: 'r', tool: 'Bash', input: { command: 'npm test' }, title: 'Bash: npm test', canAlwaysAllow: true }
    first.driver().emit({ t: 'request', req })
    const second = setup({ store: first.store })
    expect(second.service.snapshot().requests).toEqual([{ ...req, stale: true, canAlwaysAllow: false }])
    await second.service.respond('r', { kind: 'permission', decision: 'allow' })
    expect(second.driver().preApproved).toEqual([['Bash', { command: 'npm test' }]])
    expect(second.driver().sent.at(-1)?.text).toMatch(/you asked to use Bash: npm test\. I allow it/)
  })

  it('denies a stale permission with the reason, approving nothing', async () => {
    const first = setup()
    await first.service.send({ text: 'go' })
    first.driver().emit({ t: 'request', req: { kind: 'permission', id: 'r', tool: 'Bash', input: {}, title: 'Bash: rm -rf' } })
    const second = setup({ store: first.store })
    second.service.snapshot()
    await second.service.respond('r', { kind: 'permission', decision: 'deny', message: 'Use git clean' })
    expect(second.drivers.flatMap((d) => d.preApproved)).toEqual([])
    expect(second.driver().sent.at(-1)?.text).toMatch(/I denied it:\n\nUse git clean$/)
  })

  it('reports working, needs-attention and idle from the driver events', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    const d = t.driver()
    d.emit({ t: 'turn', turnId: 'T', state: 'running' })
    d.emit({ t: 'request', req: { kind: 'permission', id: 'p', tool: 'Bash', input: {} } })
    await t.service.respond('p', { kind: 'permission', decision: 'allow' })
    d.emit({ t: 'turn', turnId: 'T', state: 'done' })
    d.emit({ t: 'turn', turnId: 'T2', state: 'running' })
    d.emit({ t: 'turn', turnId: 'T2', state: 'error', error: 'boom' })
    expect(t.statuses).toEqual(['working', 'needs_attention', 'working', 'idle', 'working', 'error'])
  })

  it('records the session id the driver names', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    t.driver().emit({ t: 'session', info: { sessionId: 'S2', state: 'ready' } })
    expect(t.recorded).toEqual(['S2'])
  })

  it('starts on the first snapshot, new tab or not, and only once', async () => {
    for (const hasSession of [false, true]) {
      const t = setup({ hasSession })
      t.service.snapshot()
      t.service.snapshot()
      await new Promise((r) => setTimeout(r, 0))
      expect(t.drivers).toHaveLength(2) // the probe, then the one started
      expect(t.driver().started).not.toBeNull()
    }
  })

  it('starts again on the next snapshot after a stop (back from the terminal view)', async () => {
    const t = setup()
    t.service.snapshot()
    await new Promise((r) => setTimeout(r, 0))
    await t.service.stop()
    t.service.snapshot()
    await new Promise((r) => setTimeout(r, 0))
    expect(t.drivers).toHaveLength(3) // the probe, the first start, the restart
    expect(t.driver().started).not.toBeNull()
  })

  it('restarts the driver on the model and permission mode the conversation was on', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    t.driver().emit({ t: 'session', info: { models: [{ id: 'sonnet', label: 'Sonnet' }], model: 'sonnet', permissionMode: 'acceptEdits' } })
    await t.service.stop()
    await t.service.send({ text: 'again' })
    expect(t.driver().started).toMatchObject({ model: 'sonnet', permissionMode: 'acceptEdits' })
  })

  it('warns when the CLI has drifted far from the SDK', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    t.driver().emit({ t: 'session', info: { version: '2.1.400' } })
    expect(t.service.snapshot().items.some((i) => i.kind === 'notice' && i.level === 'warn')).toBe(true)
    expect(versionGap('0.3.332', '2.1.332')).toBe(0)
    expect(versionGap('0.3.332', 'nope')).toBeNull()
  })

  it('publishes an artifact by asking the session, and stores the claude.ai link it replies with', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    const d = t.driver()
    d.emit({ t: 'session', info: { capabilities: CAPS } })
    const art: TurnItem = { kind: 'artifact', id: 'art1', title: 'Chart', source: { file: 'C:/a/chart.html' } }
    t.service.addItem(art)
    await t.service.publishArtifact('art1', (item) => `publish ${item.id}`)
    expect(d.sent.at(-1)).toEqual({ text: 'publish art1' })
    d.emit({ t: 'turn', turnId: 'P', state: 'running' })
    d.emit({ t: 'item', item: assistant('r', 'Done: https://claude.ai/artifact/abc123') })
    expect(t.service.item('art1')).toMatchObject({ publishedUrl: 'https://claude.ai/artifact/abc123' })
    await expect(t.service.publishArtifact('nope', () => '')).rejects.toThrow()
  })

  it('serves how the last turn ended until the next starts, across a reload and a compaction', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    t.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    t.driver().emit({ t: 'turn', turnId: 'T', state: 'done', usage: { outputTokens: 7 } })
    const ended = { turnId: 'T', state: 'done', usage: { outputTokens: 7 } }
    expect(t.service.snapshot().turn).toEqual(ended)
    expect(setup({ store: t.store }).service.snapshot().turn).toEqual(ended)
    for (let i = 0; i <= COMPACT_AFTER; i++) t.driver().emit({ t: 'item', item: assistant(`a${i % 10}`, `v${i}`) })
    expect(setup({ store: t.store }).service.snapshot().turn).toEqual(ended)
    t.driver().emit({ t: 'turn', turnId: 'U', state: 'running' })
    expect(t.service.snapshot().turn).toEqual({ turnId: 'U', state: 'running' })
  })

  it('compacts a long log to the state it folds to, keeping the seq', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    for (let i = 0; i <= COMPACT_AFTER; i++) t.driver().emit({ t: 'item', item: assistant(`a${i % 10}`, `v${i}`) })
    const rows = t.store.rows.get('t1')!
    expect(rows.length).toBeLessThan(50)
    const reloaded = setup({ store: t.store })
    expect(reloaded.service.snapshot().items).toEqual(t.service.snapshot().items)
  })

  it('stop ends the driver, releases the MCP attachment and closes an open turn; dispose drops the log', async () => {
    const t = setup()
    await t.service.send({ text: 'go' })
    t.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    await t.service.stop()
    expect(t.driver().stopped).toBe(true)
    expect(t.release).toHaveBeenCalled()
    expect(t.service.snapshot().turn).toEqual({ turnId: 'T', state: 'interrupted' })
    await t.service.dispose()
    expect(t.store.rows.has('t1')).toBe(false)
  })
})

describe('withSessionChoices', () => {
  const opts: ChatStartOptions = { tabId: 't', agentId: 'claude', cwd: 'C:/repo', env: {} }
  const session = { tabId: 't', agentId: 'claude', provider: 'claude', driver: 'claude-sdk' as const, capabilities: CAPS, state: 'idle' as const }

  it("fills in the session's model and mode, drops an unsafe model, and leaves what the start sets", () => {
    const models = [{ id: 'opus[1m]', label: 'Opus' }, { id: 'x; rm -rf /', label: 'Bad' }]
    expect(withSessionChoices(opts, { ...session, models, model: 'opus[1m]', permissionMode: 'plan' })).toMatchObject({
      model: 'opus[1m]',
      permissionMode: 'plan'
    })
    expect(withSessionChoices(opts, { ...session, models, model: 'x; rm -rf /' }).model).toBeUndefined()
    // Not a picker choice: the id the CLI resolved when nothing was picked.
    expect(withSessionChoices(opts, { ...session, models, model: 'claude-opus-5-5' }).model).toBeUndefined()
    expect(withSessionChoices({ ...opts, model: 'haiku', permissionMode: 'default' }, { ...session, model: 'sonnet', permissionMode: 'plan' })).toMatchObject({
      model: 'haiku',
      permissionMode: 'default'
    })
    expect(withSessionChoices(opts, session)).toEqual(opts)
    expect(withSessionChoices(opts, { ...session, effort: 'high' }).effort).toBe('high')
    expect(withSessionChoices({ ...opts, effort: 'low' }, { ...session, effort: 'high' }).effort).toBe('low')
  })

  it("starts in the workspace's default only when neither the start nor the session chose a mode", () => {
    expect(withSessionChoices(opts, session, 'auto').permissionMode).toBe('auto')
    expect(withSessionChoices(opts, { ...session, permissionMode: 'plan' }, 'auto').permissionMode).toBe('plan')
    expect(withSessionChoices({ ...opts, permissionMode: 'acceptEdits' }, session, 'auto').permissionMode).toBe('acceptEdits')
  })
})

describe('startModeFor', () => {
  it('gives Claude the mode as set, Codex the nearest it has, and leaves other agents to their own', () => {
    expect(startModeFor('claude', 'auto')).toBe('auto')
    expect(startModeFor('claude', 'plan')).toBe('plan')
    expect(startModeFor('codex', 'auto')).toBe('acceptEdits')
    expect(startModeFor('codex', 'plan')).toBe('default')
    expect(startModeFor('gemini', 'auto')).toBeUndefined()
  })
})

describe('keepArtifacts', () => {
  const tool = (id: string, createdAt?: number): TurnItem => ({ kind: 'tool', id, tool: 'mcp__orbital__show_artifact', toolKind: 'mcp', status: 'ok', input: {}, createdAt })
  const artifact = (id: string, createdAt: number): TurnItem => ({ kind: 'artifact', id, title: id, source: { html: '<p>' }, createdAt })

  it('puts each artifact back after its tool call, else by time', () => {
    const user: TurnItem = { kind: 'user', id: 'u2', text: 'next' }
    const prev = [assistant('a', 'one'), tool('toolu_1'), artifact('art1', 50), user, assistant('b', 'two'), artifact('art2', 250)]
    const rebuilt = [{ ...assistant('x', 'one'), createdAt: 10 }, tool('toolu_1', 40), { ...assistant('y', 'two'), createdAt: 200 }, { ...assistant('z', 'three'), createdAt: 300 }]
    expect(keepArtifacts(prev, rebuilt).map((i) => i.id)).toEqual(['x', 'toolu_1', 'art1', 'y', 'art2', 'z'])
  })

  it('returns the rebuilt list untouched when there were no artifacts', () => {
    const rebuilt = [assistant('x', 'one')]
    expect(keepArtifacts([assistant('a', 'one')], rebuilt)).toBe(rebuilt)
  })
})

describe('switchAgentView', () => {
  function toggle(initial: AgentView, opts: { chatBusy?: boolean; ptyBusy?: boolean; canChat?: boolean } = {}) {
    let view: AgentView | undefined = initial
    const calls: string[] = []
    const chat = setup()
    const deps: ViewSwitchDeps = {
      view: () => view,
      setView: (_id, v) => {
        calls.push(`view:${v}`)
        view = v
      },
      existingSession: () => chat.service,
      session: () => chat.service,
      canChat: () => (opts.canChat === false ? { ok: false, message: 'not logged in' } : { ok: true }),
      ptyBusy: () => !!opts.ptyBusy,
      killPty: async () => {
        calls.push('killPty')
      },
      startPty: () => calls.push('startPty'),
      loadHistory: async () => [assistant('h', 'from the terminal')],
      reportStatus: (_id, s) => calls.push(`status:${s}`)
    }
    return { deps, calls, chat, view: () => view }
  }

  it('chat → terminal: busy without force; with force interrupts, stops, then starts the PTY', async () => {
    const t = toggle('chat')
    await t.chat.service.send({ text: 'go' })
    t.chat.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    expect(await switchAgentView('t1', 'terminal', false, t.deps)).toEqual({ ok: false, reason: 'busy' })
    expect(t.view()).toBe('chat')
    expect(await switchAgentView('t1', 'terminal', true, t.deps)).toEqual({ ok: true })
    expect(t.chat.driver().interrupted).toBe(true)
    expect(t.chat.driver().stopped).toBe(true)
    expect(t.calls).toEqual(['view:terminal', 'status:idle', 'startPty'])
  })

  it('terminal → chat: busy PTY needs force; kills the PTY first, then rebuilds history', async () => {
    const busy = toggle('terminal', { ptyBusy: true })
    expect(await switchAgentView('t1', 'chat', false, busy.deps)).toEqual({ ok: false, reason: 'busy' })
    expect(busy.calls).toEqual([])
    const t = toggle('terminal')
    expect(await switchAgentView('t1', 'chat', false, t.deps)).toEqual({ ok: true })
    expect(t.calls).toEqual(['killPty', 'view:chat', 'status:idle'])
    expect(t.chat.service.snapshot().items).toEqual([assistant('h', 'from the terminal')])
  })

  it('refuses chat for an agent that cannot, and is a no-op for the current view', async () => {
    const t = toggle('terminal', { canChat: false })
    expect(await switchAgentView('t1', 'chat', true, t.deps)).toEqual({ ok: false, reason: 'unsupported', message: 'not logged in' })
    expect(await switchAgentView('t1', 'terminal', false, t.deps)).toEqual({ ok: true })
    expect(t.calls).toEqual([])
  })

  it('runs one switch at a time per tab', async () => {
    const t = toggle('terminal')
    const a = switchAgentView('t1', 'chat', false, t.deps)
    const b = switchAgentView('t1', 'terminal', false, t.deps)
    expect(await a).toEqual({ ok: true })
    expect(await b).toEqual({ ok: true })
    expect(t.calls).toEqual(['killPty', 'view:chat', 'status:idle', 'view:terminal', 'status:idle', 'startPty'])
  })
})

describe('the session lock', () => {
  it('never starts a driver while the tab shows the terminal', async () => {
    const store = memoryChatEventStore()
    const drivers: AgentDriver[] = []
    let view: AgentView = 'terminal'
    const service = new ChatSessionService(
      { tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: true },
      {
        store,
        broadcast: () => undefined,
        createDriver: () => {
          const d = new FakeDriver()
          drivers.push(d)
          return d
        },
        prepareStart: async () => ({ opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {} } }),
        reportStatus: () => undefined,
        recordSession: () => undefined,
        canRun: () => view === 'chat'
      }
    )
    service.snapshot()
    await expect(service.send({ text: 'hi' })).rejects.toThrow(/terminal/)
    expect(drivers).toHaveLength(1) // the probe
    view = 'chat'
    await service.send({ text: 'hi' })
    expect(drivers).toHaveLength(2)
  })
})

describe('loops', () => {
  class InstantTurnDriver extends FakeDriver {
    async send(input: ChatInput): Promise<void> {
      await super.send(input)
      this.emit({ t: 'turn', turnId: `T${this.sent.length}`, state: 'running' })
    }
    signal(s: LoopSignal): void {
      this.started?.onLoopSignal?.(s)
    }
  }

  const created: LoopSignal = { t: 'created', id: 'c1', cron: '*/5 * * * *', prompt: 'check the deploy', recurring: true, label: 'Every 5 minutes', nextRunAt: 9 }

  function looping(store = memoryChatEventStore()) {
    const drivers: InstantTurnDriver[] = []
    const started: string[] = []
    const service = new ChatSessionService(
      { tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: false },
      {
        store,
        broadcast: () => undefined,
        createDriver: () => {
          const d = new InstantTurnDriver()
          drivers.push(d)
          return d
        },
        prepareStart: async () => ({ opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {} } }),
        reportStatus: () => undefined,
        recordSession: () => undefined,
        turnStarted: (_tab, origin) => started.push(origin)
      }
    )
    const driver = (): InstantTurnDriver => drivers.at(-1)!
    const end = (turnId = 'T') => driver().emit({ t: 'turn', turnId, state: 'done', usage: { costUsd: 0.01 } })
    return { service, driver, end, started, store }
  }

  it('shows a loop firing as its own message, runs the turn as the loop, and records how the run went', async () => {
    const t = looping()
    await t.service.send({ text: '/loop 5m check the deploy' })
    t.driver().signal(created)
    t.end('T1')
    expect(t.service.snapshot().session.loops).toEqual([expect.objectContaining({ id: 'c1', state: 'active', label: 'Every 5 minutes' })])

    // The loop fires: the session runs its prompt with nobody sending it.
    t.driver().signal({ t: 'prompt', text: 'check the deploy', source: 'schedule_wakeup' })
    t.driver().emit({ t: 'turn', turnId: 'T2', state: 'running' })
    t.driver().emit({ t: 'item', item: { kind: 'assistant', id: 'a2', markdown: 'Deploy is still green.', final: true } })
    t.end('T2')

    const fired = t.service.items().find((i) => i.kind === 'user' && i.origin === 'loop')
    expect(fired).toMatchObject({ text: 'check the deploy', loopId: 'c1' })
    expect(t.started.at(-1)).toBe('loop')
    expect(t.service.loops()[0]).toMatchObject({ runCount: 1, runs: [{ state: 'done', summary: 'Deploy is still green.', costUsd: 0.01 }] })
  })

  it('stops a loop by asking the agent, hidden from the thread, once the session is free', async () => {
    const t = looping()
    await t.service.send({ text: '/loop 5m check the deploy' })
    t.driver().signal(created)
    // Still busy with that turn: the stop waits for it.
    await t.service.stopLoop('c1')
    expect(t.service.loops()[0].state).toBe('stopping')
    expect(t.driver().sent.filter((s) => s.origin === 'loop-control')).toEqual([])

    t.end('T1')
    await vi.waitFor(() => expect(t.driver().sent.filter((s) => s.origin === 'loop-control')).toHaveLength(1))
    const ask = t.driver().sent.at(-1)!
    expect(ask.text).toBe(loopStopPrompt(t.service.loops()[0]))
    expect(ask.text).toMatch(/CronDelete \(id "c1"\)/)
    expect(t.service.items().filter((i) => i.kind === 'notice').at(-1)).toMatchObject({ text: expect.stringContaining('Asked Claude to stop') })

    t.driver().signal({ t: 'deleted', id: 'c1' })
    t.end('T2')
    expect(t.service.loops()[0]).toMatchObject({ state: 'ended', endedReason: 'stopped' })
  })

  it("says so, and lets Stop be pressed again, when the agent didn't cancel it", async () => {
    const t = looping()
    await t.service.send({ text: '/loop 5m check the deploy' })
    t.driver().signal(created)
    t.end('T1')
    await t.service.stopLoop('c1')
    expect(t.driver().sent.at(-1)?.origin).toBe('loop-control')
    t.end('T2')
    expect(t.service.loops()[0].state).toBe('active')
    expect(t.service.items().filter((i) => i.kind === 'notice').at(-1)).toMatchObject({ level: 'warn', text: expect.stringContaining('still scheduled') })
  })

  it("ends session-only loops when the session stops, and after a restart", async () => {
    const t = looping()
    await t.service.send({ text: 'go' })
    t.driver().signal(created)
    t.driver().signal({ ...created, id: 'kept', prompt: 'nightly', durable: true } as LoopSignal)
    t.end('T1')
    await t.service.stop()
    expect(t.service.loops().map((l) => [l.id, l.state, l.endedReason])).toEqual([
      ['c1', 'ended', 'session-ended'],
      ['kept', 'active', undefined]
    ])

    // Reopened from the stored log, the same holds.
    const again = looping(t.store)
    expect(again.service.loops().map((l) => l.state)).toEqual(['ended', 'active'])
  })
})

describe('idle compaction', () => {
  /** Starts a turn when sent to, at once (fake timers would hold a delayed start). */
  class InstantTurnDriver extends FakeDriver {
    async send(input: ChatInput): Promise<void> {
      await super.send(input)
      this.emit({ t: 'turn', turnId: `T${this.sent.length}`, state: 'running' })
    }
  }

  const HOUR_USAGE = { contextTokens: 120_000, cacheTtl: '1h' as const }

  function compacting(settings: { enabled: boolean; minTokens: number } = { enabled: true, minTokens: 60_000 }) {
    const drivers: InstantTurnDriver[] = []
    const ended: string[] = []
    const current = { ...settings }
    const service = new ChatSessionService(
      { tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: false },
      {
        store: memoryChatEventStore(),
        broadcast: () => undefined,
        createDriver: () => {
          const d = new InstantTurnDriver()
          drivers.push(d)
          return d
        },
        prepareStart: async () => ({ opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {} } }),
        reportStatus: () => undefined,
        recordSession: () => undefined,
        turnEnded: (_tab, end) => ended.push(end.origin),
        idleCompact: () => current
      }
    )
    const driver = (): InstantTurnDriver => drivers.at(-1)!
    /** One human turn, ended with this usage. */
    const turn = async (usage: TurnUsage, state: 'done' | 'error' = 'done') => {
      await service.send({ text: 'work' })
      driver().emit({ t: 'turn', turnId: `T${driver().sent.length}`, state, usage })
    }
    /** Let the timer fire and the queued send go out. */
    const idle = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
    }
    const compactSends = (): ChatInput[] => driver().sent.filter((s) => s.origin === 'idle-compact')
    return { service, driver, turn, idle, compactSends, settings: current, ended }
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('compacts a long 1-hour-cache conversation five minutes before the cache expires, and says so', async () => {
    const t = compacting()
    await t.turn(HOUR_USAGE)
    await t.idle(IDLE_COMPACT_AFTER_MS - 1_000)
    expect(t.compactSends()).toEqual([])
    await t.idle(1_000)
    expect(t.compactSends()).toEqual([{ text: IDLE_COMPACT_PROMPT, origin: 'idle-compact' }])
    expect(IDLE_COMPACT_PROMPT.startsWith('/compact ')).toBe(true)
    const notices = t.service.items().filter((i) => i.kind === 'notice')
    expect(notices.at(-1)).toMatchObject({ level: 'info', text: expect.stringContaining('120k-token') })
  })

  it("doesn't compact again after its own compaction, nor after any turn that compacted", async () => {
    const t = compacting()
    await t.turn(HOUR_USAGE)
    await t.idle(IDLE_COMPACT_AFTER_MS)
    expect(t.compactSends()).toHaveLength(1)
    // The compaction turn ends; its figures still read large.
    t.driver().emit({ t: 'turn', turnId: 'Tc', state: 'done', usage: { ...HOUR_USAGE, compacted: true } })
    expect(t.ended.at(-1)).toBe('idle-compact')
    await t.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(t.compactSends()).toHaveLength(1)
    // A human /compact is the same.
    await t.turn({ ...HOUR_USAGE, compacted: true })
    await t.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(t.compactSends()).toHaveLength(1)
  })

  it('leaves alone a 5-minute cache, a short conversation, a failed turn, and a disabled setting', async () => {
    const fiveMin = compacting()
    await fiveMin.turn({ contextTokens: 200_000, cacheTtl: '5m' })
    await fiveMin.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(fiveMin.compactSends()).toEqual([])

    const short = compacting({ enabled: true, minTokens: 150_000 })
    await short.turn(HOUR_USAGE)
    await short.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(short.compactSends()).toEqual([])

    const failed = compacting()
    await failed.turn(HOUR_USAGE, 'error')
    await failed.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(failed.compactSends()).toEqual([])

    const off = compacting({ enabled: false, minTokens: 60_000 })
    await off.turn(HOUR_USAGE)
    await off.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(off.compactSends()).toEqual([])
  })

  it('remembers the cache lifetime from an earlier turn when a later one wrote no cache', async () => {
    const t = compacting()
    await t.turn(HOUR_USAGE)
    await t.turn({ contextTokens: 130_000 })
    await t.idle(IDLE_COMPACT_AFTER_MS)
    expect(t.compactSends()).toHaveLength(1)
  })

  it('a new turn restarts the wait, and stopping the session cancels it', async () => {
    const t = compacting()
    await t.turn(HOUR_USAGE)
    await t.idle(IDLE_COMPACT_AFTER_MS - 60_000)
    await t.turn(HOUR_USAGE)
    await t.idle(IDLE_COMPACT_AFTER_MS - 60_000)
    expect(t.compactSends()).toEqual([])
    await t.idle(60_000)
    expect(t.compactSends()).toHaveLength(1)

    const s = compacting()
    await s.turn(HOUR_USAGE)
    await s.service.stop()
    await s.idle(IDLE_COMPACT_AFTER_MS * 2)
    expect(s.compactSends()).toEqual([])
  })

  it('checks again when the timer fires: the setting turned off, or someone waiting on a request, stops it', async () => {
    const t = compacting()
    await t.turn(HOUR_USAGE)
    t.settings.enabled = false
    await t.idle(IDLE_COMPACT_AFTER_MS)
    expect(t.compactSends()).toEqual([])

    const r = compacting()
    await r.turn(HOUR_USAGE)
    r.driver().emit({ t: 'request', req: { kind: 'permission', id: 'p1', tool: 'Bash', input: {} } })
    await r.idle(IDLE_COMPACT_AFTER_MS)
    expect(r.compactSends()).toEqual([])
  })
})

describe('sends, origins and turn hooks', () => {
  /** A driver that starts a turn when sent to, as the real ones do, and takes a while to start. */
  class TurnDriver extends FakeDriver {
    async start(opts: ChatStartOptions): Promise<void> {
      await new Promise((r) => setTimeout(r, 5))
      await super.start(opts)
    }
    async send(input: ChatInput): Promise<void> {
      await super.send(input)
      this.emit({ t: 'item', item: { kind: 'user', id: `u${this.sent.length}`, text: input.text } })
      this.emit({ t: 'turn', turnId: `T${this.sent.length}`, state: 'running' })
    }
  }

  function hooked(extra: Partial<ChatServiceDeps> = {}) {
    const drivers: TurnDriver[] = []
    const started: string[] = []
    const ended: Parameters<NonNullable<ChatServiceDeps['turnEnded']>>[1][] = []
    let view: AgentView = 'chat'
    const deps: ChatServiceDeps = {
      store: memoryChatEventStore(),
      broadcast: () => undefined,
      createDriver: () => {
        const d = new TurnDriver()
        drivers.push(d)
        return d
      },
      prepareStart: async () => ({ opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {} } }),
      reportStatus: () => undefined,
      recordSession: () => undefined,
      canRun: () => view === 'chat',
      turnStarted: (_tab, origin) => started.push(origin),
      turnEnded: (_tab, end) => ended.push(end),
      ...extra
    }
    const service = new ChatSessionService({ tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: false }, deps)
    return { service, driver: () => drivers.at(-1)!, started, ended, setView: (v: AgentView) => (view = v) }
  }

  it('serializes sends: two at once while the session starts cannot both start a turn', async () => {
    const t = hooked()
    const first = t.service.send({ text: 'one' })
    const second = t.service.send({ text: 'two' })
    await first
    await expect(second).rejects.toThrow(/already running/)
    expect(t.driver().sent.map((s) => s.text)).toEqual(['one'])
  })

  it('tells the hooks which origin started a turn, and how it ended with its last top-level message', async () => {
    const t = hooked()
    await t.service.send({ text: 'brief', origin: 'delegation-brief' })
    const d = t.driver()
    d.emit({ t: 'item', item: { kind: 'assistant', id: 'sub', parentId: 'task1', markdown: 'subagent says', final: true } })
    d.emit({ t: 'item', item: assistant('a1', 'All done.') })
    d.emit({ t: 'item', item: { kind: 'assistant', id: 'sub2', parentId: 'task1', markdown: 'later subagent', final: true } })
    d.emit({ t: 'turn', turnId: 'T1', state: 'done' })
    expect(t.started).toEqual(['delegation-brief'])
    expect(t.ended).toEqual([{ state: 'done', origin: 'delegation-brief', lastMessage: 'All done.' }])

    await t.service.send({ text: 'mine' })
    d.emit({ t: 'turn', turnId: 'T2', state: 'error', error: 'boom' })
    expect(t.ended[1]).toEqual({ state: 'error', origin: 'human', error: 'boom' })
  })

  it("sends waiting agent updates along with the human's message, and marks them sent only once it went", async () => {
    const sent = vi.fn()
    const t = hooked({ pendingUpdates: () => ({ text: '[Orbital] Updates', sent }) })
    await t.service.send({ text: 'hello' })
    expect(t.driver().sent[0]).toEqual({ text: 'hello', preamble: [{ origin: 'agent-update', text: '[Orbital] Updates' }] })
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it("doesn't fold updates into Orbital's own sends", async () => {
    const pendingUpdates = vi.fn(() => null)
    const t = hooked({ pendingUpdates })
    await t.service.send({ text: 'brief', origin: 'delegation-brief' })
    expect(pendingUpdates).not.toHaveBeenCalled()
  })

  it('sendWhenIdle builds its message only when its turn in the queue comes, and skips a busy or terminal tab', async () => {
    const t = hooked()
    const sent = vi.fn()
    const build = vi.fn(() => ({ input: { text: 'update', origin: 'agent-update' as const }, sent }))
    await t.service.send({ text: 'busy' })
    expect(await t.service.sendWhenIdle(build)).toBe(false)
    expect(build).not.toHaveBeenCalled()
    t.driver().emit({ t: 'turn', turnId: 'T1', state: 'done' })
    expect(await t.service.sendWhenIdle(build)).toBe(true)
    expect(t.driver().sent.at(-1)).toEqual({ text: 'update', origin: 'agent-update' })
    expect(sent).toHaveBeenCalledTimes(1)
    expect(t.started.at(-1)).toBe('agent-update')
    t.driver().emit({ t: 'turn', turnId: 'T2', state: 'done' })
    t.setView('terminal')
    expect(await t.service.sendWhenIdle(build)).toBe(false)
    expect(await t.service.sendWhenIdle(() => null)).toBe(false)
  })

  it('a hook that throws never breaks the event path', async () => {
    const t = hooked({
      turnEnded: () => {
        throw new Error('nope')
      }
    })
    await t.service.send({ text: 'x' })
    t.driver().emit({ t: 'turn', turnId: 'T1', state: 'done' })
    expect(t.service.snapshot().turn).toMatchObject({ state: 'done' })
  })

  it('tells requestOpened about each request the driver opens, and exposes the open ones, the provider and the mode', async () => {
    const opened: string[] = []
    const t = hooked({ requestOpened: (_tab, req) => opened.push(req.id) })
    await t.service.send({ text: 'x' })
    t.driver().emit({ t: 'session', info: { permissionMode: 'auto' } })
    t.driver().emit({ t: 'request', req: { kind: 'permission', id: 'p1', tool: 'Bash', input: {} } })
    expect(opened).toEqual(['p1'])
    expect(t.service.openRequests().map((r) => r.id)).toEqual(['p1'])
    expect(t.service.provider).toBe('claude')
    expect(t.service.permissionMode()).toBe('auto')
    await t.service.respond('p1', { kind: 'permission', decision: 'deny', message: 'no' })
    expect(t.service.openRequests()).toEqual([])
  })

  it('a throwing request hook never breaks the event path', async () => {
    const t = hooked({
      requestOpened: () => {
        throw new Error('nope')
      }
    })
    await t.service.send({ text: 'x' })
    t.driver().emit({ t: 'request', req: { kind: 'question', id: 'q1', questions: [] } })
    expect(t.service.snapshot().requests).toHaveLength(1)
  })
})

describe('interruptedByRestart', () => {
  const info = { tabId: 't1', agentId: 'claude', provider: 'claude', hasSession: true }
  const deps = (store: ReturnType<typeof memoryChatEventStore>, requestOpened = vi.fn()): ChatServiceDeps => ({
    store,
    broadcast: () => undefined,
    createDriver: () => new FakeDriver(),
    prepareStart: async () => ({ opts: { tabId: 't1', agentId: 'claude', cwd: 'C:/repo', env: {} } }),
    reportStatus: () => undefined,
    recordSession: () => undefined,
    requestOpened
  })

  it('is true only for the first load of a log that ended mid-turn, and never replays its requests', () => {
    const store = memoryChatEventStore()
    store.append('t1', 1, { t: 'turn', turnId: 'T1', state: 'running' })
    store.append('t1', 2, { t: 'request', req: { kind: 'question', id: 'q1', questions: [] } })
    const requestOpened = vi.fn()
    expect(new ChatSessionService(info, deps(store, requestOpened)).interruptedByRestart()).toBe(true)
    expect(requestOpened).not.toHaveBeenCalled()
    // Loading closed the turn in the log: the next run sees it ended.
    expect(new ChatSessionService(info, deps(store)).interruptedByRestart()).toBe(false)
  })

  it('is false for a log whose last turn ended, even if it was interrupted', () => {
    const store = memoryChatEventStore()
    store.append('t1', 1, { t: 'turn', turnId: 'T1', state: 'running' })
    store.append('t1', 2, { t: 'turn', turnId: 'T1', state: 'interrupted' })
    expect(new ChatSessionService(info, deps(store)).interruptedByRestart()).toBe(false)
  })
})

describe('rewind', () => {
  const user = (id: string, text: string): TurnItem => ({ kind: 'user', id, text })

  it('stops the driver, then shows only what the cut keeps, with the stopped turn’s footer gone', async () => {
    const t = setup()
    await t.service.send({ text: 'first' })
    const d = t.driver()
    d.emit({ t: 'item', item: user('u1', 'first') })
    d.emit({ t: 'item', item: assistant('a1', 'ok') })
    d.emit({ t: 'item', item: user('u2', 'second') })
    d.emit({ t: 'turn', turnId: 'T', state: 'running' })
    d.emit({ t: 'turn', turnId: 'T', state: 'interrupted' })
    let stoppedFirst = false
    await t.service.rewind(async () => {
      stoppedFirst = d.stopped
      return t.service.items().slice(0, 2)
    })
    expect(stoppedFirst).toBe(true)
    const snap = t.service.snapshot()
    expect(snap.items.map((i) => i.id)).toEqual(['u1', 'a1'])
    expect(snap.turn).toBeNull()
    // The next send starts a driver again.
    await t.service.send({ text: 'again' })
    expect(t.driver()).not.toBe(d)
  })

  it('refuses while a turn runs, and leaves everything as it was', async () => {
    const t = setup()
    await t.service.send({ text: 'first' })
    t.driver().emit({ t: 'turn', turnId: 'T', state: 'running' })
    const cut = vi.fn(async () => [])
    await expect(t.service.rewind(cut)).rejects.toThrow(/Stop the running turn/)
    expect(cut).not.toHaveBeenCalled()
    expect(t.driver().stopped).toBe(false)
  })
})
