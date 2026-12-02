// @vitest-environment node
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '@shared/chat'
import {
  CodexAppServerDriver,
  codexChangeToEdit,
  codexMcpConfig,
  codexPolicyFor,
  codexProfileArgs
} from './codex-app-server'
import type { ChatStartOptions } from './driver'
import type { ChildProcessLike, SpawnFn } from './jsonrpc'

/** A stand-in for `codex app-server`: records what the driver writes and lets the test answer. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  pid = 4242
  sent: Record<string, any>[] = []
  private taken = new Set<Record<string, any>>()
  private wake: (() => void)[] = []

  constructor() {
    super()
    let buf = ''
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (d: string) => {
      buf += d
      let nl: number
      while ((nl = buf.indexOf('\n')) !== -1) {
        this.sent.push(JSON.parse(buf.slice(0, nl)))
        buf = buf.slice(nl + 1)
      }
      this.wake.splice(0).forEach((w) => w())
    })
  }

  kill(): boolean {
    this.exit(null)
    return true
  }

  exit(code: number | null): void {
    if (this.exitCode !== null) return
    this.exitCode = code ?? 1
    this.emit('exit', code, null)
  }

  send(msg: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(msg)}\n`)
  }

  /** The next message the driver wrote that matches, waiting for it if needed. */
  async next(pred: string | ((m: Record<string, any>) => boolean)): Promise<Record<string, any>> {
    const match = typeof pred === 'string' ? (m: Record<string, any>) => m.method === pred : pred
    for (;;) {
      const hit = this.sent.find((m) => !this.taken.has(m) && match(m))
      if (hit) {
        this.taken.add(hit)
        return hit
      }
      await new Promise<void>((r) => this.wake.push(r))
    }
  }

  /** Answer the next request for `method`. */
  async reply(method: string, result: unknown): Promise<Record<string, any>> {
    const req = await this.next(method)
    this.send({ id: req.id, result })
    return req
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5))

function setup(overrides: Partial<ChatStartOptions> = {}) {
  const child = new FakeChild()
  const spawns: { file: string; args: string[]; env: Record<string, string> }[] = []
  const spawn: SpawnFn = (file, args, opts) => {
    spawns.push({ file, args, env: opts.env })
    return child as unknown as ChildProcessLike
  }
  const driver = new CodexAppServerDriver({
    spawn,
    resolveLaunch: async () => ({ file: 'codex.exe', prefixArgs: [], env: {} }),
    clientVersion: '1.49.0',
    interruptTimeoutMs: 200,
    stopTimeoutMs: 100
  })
  const events: ChatEvent[] = []
  driver.on((e) => events.push(e))
  const opts: ChatStartOptions = { tabId: 't1', agentId: 'codex', cwd: '/repo', env: { PATH: '/bin' }, ...overrides }
  return { child, driver, events, spawns, opts }
}

async function started(overrides: Partial<ChatStartOptions> = {}) {
  const s = setup(overrides)
  const starting = s.driver.start(s.opts)
  await s.child.reply('initialize', { userAgent: 'codex_cli_rs/0.162.1 (Windows 11)' })
  await s.child.reply('thread/start', { thread: { id: 'thr_1' }, model: 'gpt-5.1-codex' })
  await starting
  return s
}

/** send() resolves after turn/start is answered, so answer it alongside. */
async function sendTurn(s: Awaited<ReturnType<typeof started>>, text = 'hello') {
  const sending = s.driver.send({ text })
  const req = await s.child.reply('turn/start', { turn: { id: 'turn_1', status: 'inProgress' } })
  await sending
  return req
}

const turnEvents = (events: ChatEvent[]) => events.filter((e) => e.t === 'turn')

describe('CodexAppServerDriver', () => {
  it('runs a full turn: handshake, thread, streaming reply, reasoning, usage', async () => {
    const s = setup({
      appendSystemPrompt: 'You are in Orbital.',
      addDirs: ['/other'],
      profileArgs: ['-c', 'model_reasoning_effort=high', '--yolo'],
      mcpServers: [{ name: 'orbital', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer x' } }]
    })
    const starting = s.driver.start(s.opts)
    const init = await s.child.reply('initialize', { userAgent: 'codex_cli_rs/0.162.1 (Windows 11)' })
    expect(init).toEqual({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'orbital', title: 'Orbital', version: '1.49.0' }, capabilities: { experimentalApi: true } }
    })
    expect(init.jsonrpc).toBeUndefined()
    const threadStart = await s.child.reply('thread/start', { thread: { id: 'thr_1' }, model: 'gpt-5.1-codex' })
    await starting
    expect(await s.child.next('initialized')).toEqual({ method: 'initialized' })
    expect(s.spawns[0]).toEqual({ file: 'codex.exe', args: ['app-server', '-c', 'model_reasoning_effort=high'], env: { PATH: '/bin' } })
    expect(threadStart.params).toEqual({
      cwd: '/repo',
      approvalPolicy: 'untrusted',
      sandbox: 'read-only',
      developerInstructions: 'You are in Orbital.',
      config: { 'mcp_servers.orbital': { url: 'http://127.0.0.1:9/mcp', http_headers: { Authorization: 'Bearer x' } } },
      threadSource: 'user'
    })
    expect(s.events).toContainEqual({
      t: 'session',
      info: { state: 'ready', sessionId: 'thr_1', model: 'gpt-5.1-codex', version: '0.162.1' }
    })

    const turnStart = await sendTurn(s, 'fix the bug')
    expect(turnStart.params).toEqual({
      threadId: 'thr_1',
      input: [{ type: 'text', text: 'fix the bug' }],
      cwd: '/repo',
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'readOnly' },
      summary: 'auto',
      model: 'gpt-5.1-codex'
    })
    const n = (method: string, params: Record<string, unknown>) => s.child.send({ method, params })
    n('turn/started', { threadId: 'thr_1', turn: { id: 'turn_1', status: 'inProgress', items: [] } })
    n('item/started', { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'userMessage', id: 'u1', content: [] } })
    n('item/started', { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'reasoning', id: 'r1', summary: [], content: [] } })
    n('item/reasoning/summaryTextDelta', { threadId: 'thr_1', turnId: 'turn_1', itemId: 'r1', delta: 'Looking', summaryIndex: 0 })
    n('item/reasoning/textDelta', { threadId: 'thr_1', turnId: 'turn_1', itemId: 'r1', delta: 'raw', contentIndex: 0 })
    n('item/completed', { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'reasoning', id: 'r1', summary: ['Looking at it'], content: [] } })
    n('item/started', { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'agentMessage', id: 'm1', text: '' } })
    n('item/agentMessage/delta', { threadId: 'thr_1', turnId: 'turn_1', itemId: 'm1', delta: 'Fixed ' })
    n('item/agentMessage/delta', { threadId: 'thr_1', turnId: 'turn_1', itemId: 'm1', delta: 'it.' })
    n('item/completed', { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'agentMessage', id: 'm1', text: 'Fixed it.' } })
    n('turn/plan/updated', {
      threadId: 'thr_1',
      turnId: 'turn_1',
      plan: [
        { step: 'Read', status: 'completed' },
        { step: 'Fix', status: 'inProgress' },
        { step: 'Test', status: 'pending' }
      ]
    })
    n('thread/tokenUsage/updated', {
      threadId: 'thr_1',
      turnId: 'turn_1',
      tokenUsage: {
        last: { inputTokens: 1200, cachedInputTokens: 800, outputTokens: 40, reasoningOutputTokens: 10, totalTokens: 1240 },
        total: { inputTokens: 1200, cachedInputTokens: 800, outputTokens: 40, reasoningOutputTokens: 10, totalTokens: 1240 },
        modelContextWindow: 272000
      }
    })
    n('turn/completed', { threadId: 'thr_1', turn: { id: 'turn_1', status: 'completed', items: [], durationMs: 3200 } })
    await tick()

    const turnId = (turnEvents(s.events)[0] as any).turnId
    const after = s.events.slice(s.events.findIndex((e) => e.t === 'item' && e.item.kind === 'user'))
    expect(after).toEqual([
      { t: 'item', item: { id: expect.any(String), kind: 'user', text: 'fix the bug', createdAt: expect.any(Number) } },
      { t: 'turn', turnId, state: 'running' },
      { t: 'delta', itemId: 'r1', kind: 'thinking', text: 'Looking' },
      { t: 'item', item: { id: 'r1', kind: 'thinking', text: 'Looking at it', final: true } },
      { t: 'delta', itemId: 'm1', kind: 'assistant', text: 'Fixed ' },
      { t: 'delta', itemId: 'm1', kind: 'assistant', text: 'it.' },
      { t: 'item', item: { id: 'm1', kind: 'assistant', markdown: 'Fixed it.', final: true } },
      {
        t: 'item',
        item: {
          id: `${turnId}-plan`,
          kind: 'plan',
          entries: [
            { text: 'Read', status: 'done' },
            { text: 'Fix', status: 'active' },
            { text: 'Test', status: 'pending' }
          ]
        }
      },
      {
        t: 'turn',
        turnId,
        state: 'done',
        usage: { inputTokens: 1200, outputTokens: 40, cacheReadTokens: 800, contextTokens: 1240, contextWindow: 272000, durationMs: 3200 }
      },
      { t: 'session', info: { lastTurnUsage: expect.objectContaining({ inputTokens: 1200 }) } }
    ])
  })

  it('sends images as data URLs', async () => {
    const s = await started()
    const sending = s.driver.send({ text: 'look', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
    const req = await s.child.reply('turn/start', { turn: { id: 'turn_1' } })
    await sending
    expect(req.params.input).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', url: 'data:image/png;base64,AAAA' }
    ])
  })

  it('turns a command approval into a permission request and answers it', async () => {
    const s = await started()
    await sendTurn(s)
    s.child.send({
      method: 'item/started',
      params: {
        threadId: 'thr_1',
        turnId: 'turn_1',
        item: { type: 'commandExecution', id: 'c1', command: 'npm test', cwd: '/repo', commandActions: [], status: 'inProgress' }
      }
    })
    s.child.send({
      id: 0,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'c1', command: 'npm test', cwd: '/repo', reason: 'needs network', startedAtMs: 1 }
    })
    await tick()
    const req = s.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    expect(req.req).toEqual({
      kind: 'permission',
      id: expect.stringMatching(/approval-0$/),
      tool: 'shell',
      toolUseId: 'c1',
      input: { command: 'npm test', cwd: '/repo' },
      title: 'Run: npm test',
      description: 'needs network',
      canAlwaysAllow: true
    })
    await s.driver.respond(req.req.id, { kind: 'permission', decision: 'allow_always' })
    expect(await s.child.next((m) => m.id === 0 && 'result' in m)).toEqual({ id: 0, result: { decision: 'acceptForSession' } })
    expect(s.events).toContainEqual({ t: 'request-done', id: req.req.id })

    s.child.send({ method: 'serverRequest/resolved', params: { threadId: 'thr_1', requestId: 0 } })
    s.child.send({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'c1', delta: 'ok 1\n' } })
    s.child.send({
      method: 'item/completed',
      params: {
        threadId: 'thr_1',
        turnId: 'turn_1',
        item: { type: 'commandExecution', id: 'c1', command: 'npm test', cwd: '/repo', status: 'completed', exitCode: 1, aggregatedOutput: 'ok 1\nnot ok 2\n' }
      }
    })
    await tick()
    expect(s.events.filter((e) => e.t === 'request-done')).toHaveLength(1)
    const tools = s.events.filter((e) => e.t === 'item' && e.item.kind === 'tool').map((e) => (e as any).item)
    expect(tools.map((t) => t.status)).toEqual(['running', 'running', 'error'])
    expect(tools[1].output).toEqual({ text: 'ok 1\n' })
    expect(tools[2]).toMatchObject({ id: 'c1', tool: 'shell', toolKind: 'exec', title: 'npm test', output: { text: 'ok 1\nnot ok 2\n', isError: true } })
  })

  it('maps file changes to edit tools and declines a patch', async () => {
    const s = await started()
    await sendTurn(s)
    const changes = [
      { path: '/repo/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n context\n' },
      { path: '/repo/new.ts', kind: { type: 'add' }, diff: 'export {}\n' }
    ]
    s.child.send({ method: 'item/started', params: { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'fileChange', id: 'f1', changes, status: 'inProgress' } } })
    s.child.send({ id: 3, method: 'item/fileChange/requestApproval', params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'f1', startedAtMs: 1 } })
    await tick()
    const req = s.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    expect(req.req).toMatchObject({ tool: 'apply_patch', toolUseId: 'f1', title: 'Edit 2 files', input: { changes } })
    await s.driver.respond(req.req.id, { kind: 'permission', decision: 'deny' })
    expect(await s.child.next((m) => m.id === 3 && 'result' in m)).toEqual({ id: 3, result: { decision: 'decline' } })
    s.child.send({ method: 'item/completed', params: { threadId: 'thr_1', turnId: 'turn_1', item: { type: 'fileChange', id: 'f1', changes, status: 'declined' } } })
    await tick()
    const tools = s.events.filter((e) => e.t === 'item' && e.item.kind === 'tool').map((e) => (e as any).item)
    expect(tools.slice(-2)).toEqual([
      expect.objectContaining({
        id: 'f1',
        toolKind: 'edit',
        status: 'denied',
        edit: { path: '/repo/a.ts', edits: [{ old: 'const a = 1\ncontext', new: 'const a = 2\ncontext' }] }
      }),
      expect.objectContaining({
        id: 'f1:1',
        status: 'denied',
        edit: { path: '/repo/new.ts', edits: [{ old: '', new: 'export {}\n' }], created: true }
      })
    ])
  })

  it('interrupts: cancels pending approvals, sends turn/interrupt, reports one interrupted turn', async () => {
    const s = await started()
    await sendTurn(s)
    s.child.send({ id: 9, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'c9', command: 'rm -rf build', startedAtMs: 1 } })
    await tick()
    const req = s.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    const interrupting = s.driver.interrupt()
    expect(await s.child.next((m) => m.id === 9 && 'result' in m)).toEqual({ id: 9, result: { decision: 'cancel' } })
    const intr = await s.child.next('turn/interrupt')
    expect(intr.params).toEqual({ threadId: 'thr_1', turnId: 'turn_1' })
    s.child.send({ id: intr.id, result: {} })
    // Codex may still call it completed; an interrupted turn stays interrupted.
    s.child.send({ method: 'turn/completed', params: { threadId: 'thr_1', turn: { id: 'turn_1', status: 'completed', items: [] } } })
    await interrupting
    expect(s.events).toContainEqual({ t: 'request-done', id: req.req.id })
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
    await s.driver.interrupt() // idle: no-op
    expect(turnEvents(s.events)).toHaveLength(2)
  })

  it('interrupt gives up waiting after the timeout but still ends the turn', async () => {
    const s = await started()
    await sendTurn(s)
    await s.driver.interrupt()
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
  })

  it('resumes a thread by id and falls back to a new thread when the rollout is gone', async () => {
    const s = setup({ session: { id: 'thr_9', resume: true } })
    const starting = s.driver.start(s.opts)
    await s.child.reply('initialize', {})
    const resume = await s.child.next('thread/resume')
    expect(resume.params).toMatchObject({ threadId: 'thr_9', cwd: '/repo', excludeTurns: true })
    s.child.send({ id: resume.id, error: { code: -32600, message: 'no rollout found for thread id thr_9' } })
    await s.child.reply('thread/start', { thread: { id: 'thr_10' } })
    await starting
    expect(s.events.some((e) => e.t === 'item' && e.item.kind === 'notice' && e.item.level === 'warn')).toBe(true)
    expect(s.events).toContainEqual({ t: 'session', info: { state: 'ready', sessionId: 'thr_10' } })
  })

  it('resumes an existing thread', async () => {
    const s = setup({ session: { id: 'thr_9', resume: true }, permissionMode: 'acceptEdits', addDirs: ['/lib'] })
    const starting = s.driver.start(s.opts)
    await s.child.reply('initialize', {})
    const resume = await s.child.reply('thread/resume', { thread: { id: 'thr_9' }, model: 'gpt-5' })
    await starting
    expect(resume.params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    const req = await sendTurn(s as any)
    expect(req.params.sandboxPolicy).toEqual({ type: 'workspaceWrite', writableRoots: ['/lib'] })
  })

  it('applies model and permission changes on the next turn', async () => {
    const s = await started()
    await s.driver.setModel('o4-mini')
    await s.driver.setPermissionMode('bypassPermissions')
    await expect(s.driver.setPermissionMode('plan')).rejects.toThrow()
    const req = await sendTurn(s)
    expect(req.params).toMatchObject({ model: 'o4-mini', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
  })

  it('reports a failed turn as an error', async () => {
    const s = await started()
    await sendTurn(s)
    s.child.send({ method: 'error', params: { threadId: 'thr_1', turnId: 'turn_1', willRetry: true, error: { message: 'stream disconnected' } } })
    s.child.send({
      method: 'turn/completed',
      params: { threadId: 'thr_1', turn: { id: 'turn_1', status: 'failed', items: [], error: { message: 'usage limit reached', codexErrorInfo: 'usageLimitExceeded' } } }
    })
    await tick()
    expect(turnEvents(s.events).at(-1)).toEqual({ t: 'turn', turnId: expect.any(String), state: 'error', error: 'usage limit reached' })
    expect(s.events.some((e) => e.t === 'item' && e.item.kind === 'notice' && /retrying/.test(e.item.text))).toBe(true)
  })

  it('reports a rejected turn/start as an error turn', async () => {
    const s = await started()
    const sending = s.driver.send({ text: 'x' })
    const req = await s.child.next('turn/start')
    s.child.send({ id: req.id, error: { code: -32600, message: 'thread not loaded' } })
    await sending
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'error'])
  })

  it('ends the turn with an error when the process dies mid-turn', async () => {
    const s = await started()
    await sendTurn(s)
    s.child.send({ id: 2, method: 'item/fileChange/requestApproval', params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'f', startedAtMs: 1 } })
    await tick()
    s.child.stderr.write('thread panicked at codex-core\n')
    await tick()
    s.child.exit(101)
    await tick()
    const last = turnEvents(s.events).at(-1) as any
    expect(last.state).toBe('error')
    expect(last.error).toMatch(/exited with code 101[\s\S]*panicked/)
    expect(s.events.filter((e) => e.t === 'request-done')).toHaveLength(1)
    expect(s.events.at(-1)).toEqual({ t: 'session', info: { state: 'error' } })
    await expect(s.driver.send({ text: 'again' })).rejects.toThrow()
  })

  it('rejects start when the process exits during the handshake', async () => {
    const s = setup()
    const starting = s.driver.start(s.opts)
    await s.child.next('initialize')
    s.child.stderr.write('error: unrecognized subcommand app-server\n')
    await tick()
    s.child.exit(2)
    await expect(starting).rejects.toThrow(/exited with code 2[\s\S]*unrecognized subcommand/)
    expect(s.events).toContainEqual({ t: 'session', info: { state: 'error' } })
  })

  it('stop() ends a running turn, withdraws requests and waits for exit', async () => {
    const s = await started()
    await sendTurn(s)
    s.child.send({ id: 4, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'c', command: 'ls', startedAtMs: 1 } })
    await tick()
    await Promise.all([s.driver.stop(), s.driver.stop()])
    expect(s.child.exitCode).not.toBeNull()
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
    expect(s.events.filter((e) => e.t === 'request-done')).toHaveLength(1)
    expect(s.events.at(-1)).toEqual({ t: 'session', info: { state: 'ended' } })
  })

  it('answers server requests it has no card for with an error', async () => {
    const s = await started()
    s.child.send({ id: 11, method: 'item/tool/requestUserInput', params: {} })
    expect(await s.child.next((m) => m.id === 11)).toMatchObject({ id: 11, error: { code: -32601 } })
  })

  it('never lets a throwing listener break the stream', async () => {
    const s = await started()
    s.driver.on(() => {
      throw new Error('listener bug')
    })
    await sendTurn(s)
    s.child.send({ method: 'turn/completed', params: { threadId: 'thr_1', turn: { id: 'turn_1', status: 'completed', items: [] } } })
    await tick()
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'done'])
  })
})

describe('CodexAppServerDriver and delegation', () => {
  it('records the send origin on its user items and sends a preamble ahead of the text', async () => {
    const s = await started()
    const sending = s.driver.send({ text: 'go on', origin: 'agent-update', preamble: [{ origin: 'agent-update', text: 'first' }] })
    const req = await s.child.reply('turn/start', { turn: { id: 'turn_1', status: 'inProgress' } })
    await sending
    expect(req.params.input).toEqual([{ type: 'text', text: 'first\n\ngo on' }])
    const users = s.events.flatMap((e) => (e.t === 'item' && e.item.kind === 'user' ? [e.item] : []))
    expect(users.map((u) => [u.text, u.origin])).toEqual([
      ['first', 'agent-update'],
      ['go on', 'agent-update']
    ])
  })

  it('maps a child start in acceptEdits to workspace-write, asking only to escalate', async () => {
    const s = setup({ permissionMode: 'acceptEdits' })
    const starting = s.driver.start(s.opts)
    await s.child.reply('initialize', { userAgent: 'codex_cli_rs/0.162.1 (Windows 11)' })
    const thread = await s.child.reply('thread/start', { thread: { id: 'thr_1' } })
    await starting
    expect(thread.params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    expect(s.events).toContainEqual(expect.objectContaining({ t: 'session', info: expect.objectContaining({ permissionMode: 'acceptEdits' }) }))
  })
})

describe('codex helpers', () => {
  it('codexChangeToEdit handles multi-hunk updates, deletes and moves', () => {
    expect(
      codexChangeToEdit({
        path: 'a.txt',
        kind: { type: 'update' },
        diff: '@@ -1 +1 @@\n-one\n+uno\n@@ -10,2 +10,2 @@\n ten\n-eleven\n+once\n\\ No newline at end of file\n'
      })
    ).toEqual({ path: 'a.txt', edits: [{ old: 'one', new: 'uno' }, { old: 'ten\neleven', new: 'ten\nonce' }] })
    expect(codexChangeToEdit({ path: 'gone.txt', kind: { type: 'delete' }, diff: 'bye\n' })).toEqual({
      path: 'gone.txt',
      edits: [{ old: 'bye\n', new: '' }]
    })
    expect(codexChangeToEdit({ path: 'from.txt', kind: { type: 'update' }, diff: '@@ -2 +2 @@\n-x\n+y\n\n\nMoved to: to.txt' }).path).toBe('to.txt')
  })

  it('codexPolicyFor maps permission modes', () => {
    expect(codexPolicyFor(undefined)).toEqual({ approvalPolicy: 'untrusted', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' } })
    expect(codexPolicyFor('plan').approvalPolicy).toBe('untrusted')
    expect(codexPolicyFor('acceptEdits').sandboxPolicy).toEqual({ type: 'workspaceWrite' })
    expect(codexPolicyFor('bypassPermissions').approvalPolicy).toBe('never')
  })

  it('codexProfileArgs passes only config overrides', () => {
    expect(codexProfileArgs(['-c', 'a.b=1', '--search', '--config=x=2', '-m', 'o3', '-c'])).toEqual(['-c', 'a.b=1', '-c', 'x=2'])
  })

  it('codexMcpConfig builds stdio servers and skips dotted names', () => {
    expect(
      codexMcpConfig([
        { name: 'fs', type: 'stdio', command: 'npx', args: ['mcp-fs'], env: { A: '1' } },
        { name: 'my.server', type: 'http', url: 'http://x' }
      ])
    ).toEqual({ config: { 'mcp_servers.fs': { command: 'npx', args: ['mcp-fs'], env: { A: '1' } } }, skipped: ['my.server'] })
  })
})
