// @vitest-environment node
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '@shared/chat'
import { ACP_AGENT_COMMANDS, AcpDriver, acpMcpServers, acpModeFor, permissionModeForAcp } from './acp'
import type { ChatStartOptions } from './driver'
import type { ChildProcessLike, SpawnFn } from './jsonrpc'

/** A stand-in ACP agent: records what the driver writes and lets the test answer. */
class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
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
    this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  }

  update(update: Record<string, unknown>, sessionId = 'sess_1'): void {
    this.send({ method: 'session/update', params: { sessionId, update } })
  }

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

  async reply(method: string, result: unknown): Promise<Record<string, any>> {
    const req = await this.next(method)
    this.send({ id: req.id, result })
    return req
  }

  /** The driver's answer to a request we sent with this id. */
  answer(id: number | string): Promise<Record<string, any>> {
    return this.next((m) => m.id === id && !('method' in m))
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5))
const CWD = resolve('/work/repo')

const AGENT_CAPS = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, embeddedContext: true },
    mcpCapabilities: { http: true }
  },
  agentInfo: { name: 'gemini-cli', version: '0.40.1' },
  authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }]
}

const MODES = {
  currentModeId: 'default',
  availableModes: [
    { id: 'default', name: 'Default' },
    { id: 'autoEdit', name: 'Auto Edit' },
    { id: 'plan', name: 'Plan' },
    { id: 'yolo', name: 'YOLO' }
  ]
}

function setup(overrides: Partial<ChatStartOptions> = {}, initResult: unknown = AGENT_CAPS) {
  const child = new FakeChild()
  const spawns: { file: string; args: string[] }[] = []
  const files = new Map<string, string>()
  const dirs: string[] = []
  const spawn: SpawnFn = (file, args) => {
    spawns.push({ file, args })
    return child as unknown as ChildProcessLike
  }
  const driver = new AcpDriver(
    { command: 'gemini', args: ['--acp'], label: 'Gemini CLI' },
    {
      spawn,
      resolveLaunch: async (execPath, command) => ({ file: execPath ?? `${command}.exe`, prefixArgs: [], env: {} }),
      clientVersion: '1.49.0',
      interruptTimeoutMs: 200,
      stopTimeoutMs: 100,
      fs: {
        readFile: async (p) => {
          const v = files.get(p)
          if (v === undefined) throw new Error(`ENOENT: ${p}`)
          return v
        },
        writeFile: async (p, c) => {
          files.set(p, c)
        },
        mkdir: async (p) => {
          dirs.push(p)
        }
      }
    }
  )
  const events: ChatEvent[] = []
  driver.on((e) => events.push(e))
  const opts: ChatStartOptions = { tabId: 't1', agentId: 'gemini', cwd: CWD, env: {}, ...overrides }
  const starting = driver.start(opts)
  void child.reply('initialize', initResult)
  return { child, driver, events, spawns, files, dirs, opts, starting }
}

async function started(overrides: Partial<ChatStartOptions> = {}, session: Record<string, unknown> = { sessionId: 'sess_1', modes: MODES }) {
  const s = setup(overrides)
  await s.child.reply('session/new', session)
  await s.starting
  return s
}

const turnEvents = (events: ChatEvent[]) => events.filter((e) => e.t === 'turn')
const items = (events: ChatEvent[]) => events.filter((e) => e.t === 'item').map((e) => (e as Extract<ChatEvent, { t: 'item' }>).item)

describe('AcpDriver', () => {
  it('runs a full turn: initialize, session/new, mode, streaming chunks, plan, usage', async () => {
    const s = setup({
      permissionMode: 'acceptEdits',
      execPath: 'C:\\tools\\gemini.exe',
      mcpServers: [
        { name: 'orbital', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } },
        { name: 'fs', type: 'stdio', command: 'npx', args: ['mcp-fs'], env: { A: '1' } }
      ]
    })
    const newSession = await s.child.reply('session/new', {
      sessionId: 'sess_1',
      modes: MODES,
      models: { currentModelId: 'gemini-3-pro', availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }] }
    })
    expect(newSession.params).toEqual({
      cwd: CWD,
      mcpServers: [
        { type: 'http', name: 'orbital', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
        { name: 'fs', command: 'npx', args: ['mcp-fs'], env: [{ name: 'A', value: '1' }] }
      ]
    })
    const init = s.child.sent.find((m) => m.method === 'initialize')
    expect(init).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
        clientInfo: { name: 'orbital', title: 'Orbital', version: '1.49.0' }
      }
    })
    const setMode = await s.child.reply('session/set_mode', {})
    expect(setMode.params).toEqual({ sessionId: 'sess_1', modeId: 'autoEdit' })
    await s.starting
    expect(s.spawns).toEqual([{ file: 'C:\\tools\\gemini.exe', args: ['--acp'] }])
    expect(s.events).toContainEqual({
      t: 'session',
      info: expect.objectContaining({
        state: 'ready',
        sessionId: 'sess_1',
        permissionMode: 'default',
        model: 'gemini-3-pro',
        version: '0.40.1',
        models: [{ id: 'gemini-3-pro', label: 'Gemini 3 Pro' }],
        capabilities: expect.objectContaining({ images: true, resume: true, setPermissionMode: true, planMode: true, setModel: true })
      })
    })
    expect(s.events).toContainEqual({ t: 'session', info: { permissionMode: 'acceptEdits' } })

    const mark = s.events.length
    await s.driver.send({ text: 'explain', images: [{ mediaType: 'image/png', data: 'QUJD' }] })
    const prompt = await s.child.next('session/prompt')
    expect(prompt.params).toEqual({
      sessionId: 'sess_1',
      prompt: [
        { type: 'text', text: 'explain' },
        { type: 'image', mimeType: 'image/png', data: 'QUJD' }
      ]
    })
    s.child.update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init', description: 'create GEMINI.md', input: { hint: 'path' } }] })
    s.child.update({ sessionUpdate: 'agent_thought_chunk', messageId: 'th1', content: { type: 'text', text: 'Let me ' } })
    s.child.update({ sessionUpdate: 'agent_thought_chunk', messageId: 'th1', content: { type: 'text', text: 'think' } })
    s.child.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It ' } })
    s.child.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'works.' } })
    s.child.update({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read', priority: 'high', status: 'completed' },
        { content: 'Explain', priority: 'low', status: 'in_progress' }
      ]
    })
    s.child.update({ sessionUpdate: 'usage_update', used: 5300, size: 1000000 })
    s.child.update({ sessionUpdate: 'current_mode_update', currentModeId: 'yolo' })
    s.child.send({ id: prompt.id, result: { stopReason: 'end_turn', usage: { totalTokens: 900, inputTokens: 800, outputTokens: 100, cachedReadTokens: 600 } } })
    await tick()

    const turnId = (turnEvents(s.events)[0] as any).turnId
    const evs = s.events.slice(mark)
    const thinkId = expect.stringMatching(/thinking-th1$/)
    const msgId = (evs.find((e) => e.t === 'delta' && e.kind === 'assistant') as any).itemId
    expect(evs).toEqual([
      { t: 'item', item: expect.objectContaining({ kind: 'user', text: 'explain', images: [{ mediaType: 'image/png', data: 'QUJD' }] }) },
      { t: 'turn', turnId, state: 'running' },
      { t: 'session', info: { commands: [{ name: 'init', description: 'create GEMINI.md', argumentHint: 'path' }] } },
      { t: 'delta', itemId: thinkId, kind: 'thinking', text: 'Let me ' },
      { t: 'delta', itemId: thinkId, kind: 'thinking', text: 'think' },
      { t: 'item', item: { id: thinkId, kind: 'thinking', text: 'Let me think', final: true } },
      { t: 'delta', itemId: msgId, kind: 'assistant', text: 'It ' },
      { t: 'delta', itemId: msgId, kind: 'assistant', text: 'works.' },
      { t: 'item', item: { id: msgId, kind: 'assistant', markdown: 'It works.', final: true } },
      {
        t: 'item',
        item: { id: `${turnId}-plan`, kind: 'plan', entries: [{ text: 'Read', status: 'done' }, { text: 'Explain', status: 'active' }] }
      },
      { t: 'session', info: { permissionMode: 'bypassPermissions' } },
      {
        t: 'turn',
        turnId,
        state: 'done',
        usage: { contextTokens: 5300, contextWindow: 1000000, inputTokens: 800, outputTokens: 100, cacheReadTokens: 600 }
      },
      { t: 'session', info: { lastTurnUsage: expect.objectContaining({ inputTokens: 800 }) } }
    ])
    expect(await s.driver.commands()).toEqual([{ name: 'init', description: 'create GEMINI.md', argumentHint: 'path' }])
  })

  it('runs a tool call through a permission request', async () => {
    const s = await started()
    await s.driver.send({ text: 'edit it' })
    const prompt = await s.child.next('session/prompt')
    s.child.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Editing.' } })
    s.child.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_1',
      title: 'Edit src/a.ts',
      kind: 'edit',
      status: 'pending',
      rawInput: { path: 'src/a.ts' }
    })
    s.child.send({
      id: 'perm-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'sess_1',
        toolCall: { toolCallId: 'call_1' },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow-always', name: 'Always allow edits', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
        ]
      }
    })
    await tick()
    const req = s.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    expect(req.req).toEqual({
      kind: 'permission',
      id: expect.stringMatching(/permission-perm-1$/),
      tool: 'edit',
      toolUseId: 'call_1',
      input: { path: 'src/a.ts' },
      title: 'Edit src/a.ts',
      canAlwaysAllow: true
    })
    await s.driver.respond(req.req.id, { kind: 'permission', decision: 'allow' })
    expect(await s.child.answer('perm-1')).toEqual({
      jsonrpc: '2.0',
      id: 'perm-1',
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } }
    })
    s.child.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress' })
    s.child.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'completed',
      content: [{ type: 'diff', path: '/work/repo/src/a.ts', oldText: 'a = 1', newText: 'a = 2' }]
    })
    s.child.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } })
    s.child.send({ id: prompt.id, result: { stopReason: 'end_turn' } })
    await tick()
    const all = items(s.events)
    const tools = all.filter((i) => i.kind === 'tool') as any[]
    expect(tools.map((t) => t.status)).toEqual(['pending', 'pending', 'running', 'ok'])
    expect(tools.at(-1)).toMatchObject({
      id: 'call_1',
      tool: 'edit',
      toolKind: 'edit',
      title: 'Edit src/a.ts',
      input: { path: 'src/a.ts' },
      edit: { path: '/work/repo/src/a.ts', edits: [{ old: 'a = 1', new: 'a = 2' }] }
    })
    const texts = all.filter((i) => i.kind === 'assistant') as any[]
    expect(texts.map((t) => t.markdown)).toEqual(['Editing.', 'Done.'])
    expect(texts[0].id).not.toBe(texts[1].id)
    expect(s.events.filter((e) => e.t === 'request-done')).toHaveLength(1)
  })

  it('maps deny and allow_always to the matching option kinds', async () => {
    const s = await started()
    await s.driver.send({ text: 'x' })
    const options = [
      { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
      { optionId: 'no-forever', name: 'Never', kind: 'reject_always' }
    ]
    s.child.send({ id: 21, method: 'session/request_permission', params: { sessionId: 'sess_1', toolCall: { toolCallId: 'c', title: 'Run ls', kind: 'execute' }, options } })
    s.child.send({ id: 22, method: 'session/request_permission', params: { sessionId: 'sess_1', toolCall: { toolCallId: 'd' }, options } })
    await tick()
    const reqs = s.events.filter((e) => e.t === 'request').map((e: any) => e.req)
    expect(reqs[0]).toMatchObject({ tool: 'execute', title: 'Run ls', canAlwaysAllow: false })
    await s.driver.respond(reqs[0].id, { kind: 'permission', decision: 'deny' })
    await s.driver.respond(reqs[1].id, { kind: 'permission', decision: 'allow_always' })
    expect((await s.child.answer(21)).result).toEqual({ outcome: { outcome: 'selected', optionId: 'no-forever' } })
    expect((await s.child.answer(22)).result).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } })
  })

  it('interrupts: session/cancel, cancelled outcome for pending requests, one interrupted turn', async () => {
    const s = await started()
    await s.driver.send({ text: 'long job' })
    const prompt = await s.child.next('session/prompt')
    s.child.send({
      id: 5,
      method: 'session/request_permission',
      params: { sessionId: 'sess_1', toolCall: { toolCallId: 'c1', title: 'rm -rf', kind: 'execute' }, options: [{ optionId: 'ok', name: 'OK', kind: 'allow_once' }] }
    })
    await tick()
    const interrupting = s.driver.interrupt()
    expect(await s.child.next('session/cancel')).toEqual({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'sess_1' } })
    expect((await s.child.answer(5)).result).toEqual({ outcome: { outcome: 'cancelled' } })
    s.child.send({ id: prompt.id, result: { stopReason: 'cancelled' } })
    await interrupting
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
    expect(s.events.filter((e) => e.t === 'request-done')).toHaveLength(1)
  })

  it('an interrupted turn stays interrupted even if the agent says end_turn', async () => {
    const s = await started()
    await s.driver.send({ text: 'x' })
    const prompt = await s.child.next('session/prompt')
    const interrupting = s.driver.interrupt()
    s.child.send({ id: prompt.id, result: { stopReason: 'end_turn' } })
    await interrupting
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
  })

  it('resumes with session/load and renders the replayed history without a turn', async () => {
    const s = setup({ session: { id: 'sess_old', resume: true } })
    const load = await s.child.next('session/load')
    expect(load.params).toEqual({ cwd: CWD, mcpServers: [], sessionId: 'sess_old' })
    s.child.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'earlier question' } }, 'sess_old')
    s.child.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'earlier answer' } }, 'sess_old')
    s.child.send({ id: load.id, result: { modes: MODES } })
    await s.starting
    const history = items(s.events).filter((i) => i.kind === 'user' || i.kind === 'assistant')
    expect(history).toEqual([
      { id: expect.any(String), kind: 'user', text: 'earlier question' },
      { id: expect.any(String), kind: 'assistant', markdown: 'earlier answer', final: true }
    ])
    expect(turnEvents(s.events)).toEqual([])
    expect(s.events).toContainEqual({ t: 'session', info: expect.objectContaining({ state: 'ready', sessionId: 'sess_old' }) })
    // A live turn's own user echo is not duplicated.
    await s.driver.send({ text: 'new' })
    s.child.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'new' } }, 'sess_old')
    await tick()
    expect(items(s.events).filter((i) => i.kind === 'user')).toHaveLength(2)
  })

  it('starts a new session when the agent cannot load one', async () => {
    const s = setup({ session: { id: 'sess_old', resume: true } }, { protocolVersion: 1, agentCapabilities: {} })
    await s.child.reply('session/new', { sessionId: 'sess_2' })
    await s.starting
    expect(s.child.sent.some((m) => m.method === 'session/load')).toBe(false)
    expect(items(s.events).some((i) => i.kind === 'notice' && i.level === 'warn')).toBe(true)
    expect(s.events).toContainEqual({
      t: 'session',
      info: expect.objectContaining({ sessionId: 'sess_2', capabilities: expect.objectContaining({ resume: false, images: false }) })
    })
  })

  it('falls back to a new session when session/load fails', async () => {
    const s = setup({ session: { id: 'gone', resume: true } })
    const load = await s.child.next('session/load')
    s.child.send({ id: load.id, error: { code: -32603, message: 'session not found' } })
    await s.child.reply('session/new', { sessionId: 'sess_3' })
    await s.starting
    expect(s.events).toContainEqual({ t: 'session', info: expect.objectContaining({ state: 'ready', sessionId: 'sess_3' }) })
  })

  it('explains a sign-in requirement instead of starting', async () => {
    const s = setup()
    const req = await s.child.next('session/new')
    s.child.send({ id: req.id, error: { code: -32000, message: 'Authentication required' } })
    await expect(s.starting).rejects.toThrow(/Gemini CLI needs you to sign in.*Log in with Google/)
    expect(s.events).toContainEqual({ t: 'session', info: { state: 'error' } })
    expect(s.child.exitCode).not.toBeNull()
  })

  it('serves fs reads and writes inside the session folders only', async () => {
    const s = await started({ addDirs: [resolve('/work/lib')] })
    const file = resolve(CWD, 'notes.txt')
    s.files.set(file, 'one\ntwo\nthree\nfour')
    s.child.send({ id: 30, method: 'fs/read_text_file', params: { sessionId: 'sess_1', path: file, line: 2, limit: 2 } })
    expect((await s.child.answer(30)).result).toEqual({ content: 'two\nthree' })
    s.child.send({ id: 31, method: 'fs/read_text_file', params: { sessionId: 'sess_1', path: resolve('/etc/passwd') } })
    expect((await s.child.answer(31)).error).toMatchObject({ code: -32602 })
    s.child.send({ id: 32, method: 'fs/read_text_file', params: { sessionId: 'sess_1', path: 'relative.txt' } })
    expect((await s.child.answer(32)).error).toMatchObject({ code: -32602 })
    s.child.send({ id: 33, method: 'fs/read_text_file', params: { sessionId: 'sess_1', path: resolve(CWD, '..', 'repo-evil', 'x') } })
    expect((await s.child.answer(33)).error).toMatchObject({ code: -32602 })
    const out = resolve('/work/lib/deep/new.ts')
    s.child.send({ id: 34, method: 'fs/write_text_file', params: { sessionId: 'sess_1', path: out, content: 'export {}' } })
    expect((await s.child.answer(34)).result).toEqual({})
    expect(s.files.get(out)).toBe('export {}')
    expect(s.dirs).toEqual([resolve('/work/lib/deep')])
    s.child.send({ id: 35, method: 'fs/read_text_file', params: { sessionId: 'sess_1', path: resolve(CWD, 'missing.txt') } })
    expect((await s.child.answer(35)).error).toMatchObject({ code: -32002 })
    s.child.send({ id: 36, method: 'terminal/create', params: { sessionId: 'sess_1', command: 'ls' } })
    expect((await s.child.answer(36)).error).toMatchObject({ code: -32601 })
  })

  it('drops images for an agent that does not take them', async () => {
    const s = setup({}, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } })
    await s.child.reply('session/new', { sessionId: 'sess_1' })
    await s.starting
    await s.driver.send({ text: 'see', images: [{ mediaType: 'image/png', data: 'x' }] })
    const prompt = await s.child.next('session/prompt')
    expect(prompt.params.prompt).toEqual([{ type: 'text', text: 'see' }])
    expect(items(s.events).some((i) => i.kind === 'notice' && /images/.test(i.text))).toBe(true)
  })

  it('reports a failed prompt and a crash as error turns', async () => {
    const s = await started()
    await s.driver.send({ text: 'one' })
    const prompt = await s.child.next('session/prompt')
    s.child.send({ id: prompt.id, error: { code: -32603, message: 'model overloaded' } })
    await tick()
    expect(turnEvents(s.events).at(-1)).toMatchObject({ state: 'error', error: 'model overloaded' })

    await s.driver.send({ text: 'two' })
    await s.child.next('session/prompt')
    s.child.stderr.write('fatal: out of memory\n')
    await tick()
    s.child.exit(134)
    await tick()
    const last = turnEvents(s.events).at(-1) as any
    expect(last.state).toBe('error')
    expect(last.error).toMatch(/exited with code 134[\s\S]*out of memory/)
    expect(s.events.at(-1)).toEqual({ t: 'session', info: { state: 'error' } })
  })

  it('refuses a permission mode the agent has no mode for', async () => {
    const s = await started({}, { sessionId: 'sess_1', modes: { currentModeId: 'agent', availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'ask', name: 'Ask' }] } })
    await expect(s.driver.setPermissionMode('bypassPermissions')).rejects.toThrow(/no mode/)
    await expect(s.driver.setModel('x')).rejects.toThrow()
  })

  it('stop() ends a running turn and the process', async () => {
    const s = await started()
    await s.driver.send({ text: 'x' })
    await s.child.next('session/prompt')
    await s.driver.stop()
    expect(turnEvents(s.events).map((e: any) => e.state)).toEqual(['running', 'interrupted'])
    expect(s.child.exitCode).not.toBeNull()
    expect(s.events.at(-1)).toEqual({ t: 'session', info: { state: 'ended' } })
  })
})

describe('AcpDriver and delegation', () => {
  it('records the send origin on its user items and sends a preamble ahead of the text', async () => {
    const s = await started()
    await s.driver.send({ text: 'mine', preamble: [{ origin: 'agent-update', text: 'theirs' }] })
    const prompt = await s.child.next('session/prompt')
    expect(prompt.params.prompt).toEqual([{ type: 'text', text: 'theirs\n\nmine' }])
    const users = items(s.events).filter((i) => i.kind === 'user')
    expect(users.map((u) => [u.text, u.kind === 'user' ? u.origin : undefined])).toEqual([
      ['theirs', 'agent-update'],
      ['mine', undefined]
    ])
  })
})

describe('acp helpers', () => {
  it('maps permission modes across agents', () => {
    const cursor = [{ id: 'agent' }, { id: 'plan' }, { id: 'ask' }]
    expect(acpModeFor('default', cursor)).toBe('agent')
    expect(acpModeFor('plan', cursor)).toBe('plan')
    expect(acpModeFor('acceptEdits', cursor)).toBeUndefined()
    const claude = [{ id: 'default' }, { id: 'acceptEdits' }, { id: 'plan' }, { id: 'bypassPermissions' }]
    expect(acpModeFor('acceptEdits', claude)).toBe('acceptEdits')
    expect(permissionModeForAcp('bypassPermissions', claude)).toBe('bypassPermissions')
    expect(permissionModeForAcp('ask', cursor)).toBeUndefined()
  })

  it('skips HTTP MCP servers the agent cannot use', () => {
    expect(acpMcpServers([{ name: 'o', type: 'http', url: 'http://x' }], false)).toEqual({ servers: [], skipped: ['o'] })
  })

  it('knows the common ACP launch commands', () => {
    expect(ACP_AGENT_COMMANDS.gemini).toMatchObject({ command: 'gemini', args: ['--acp'] })
    expect(ACP_AGENT_COMMANDS.cursor).toMatchObject({ command: 'cursor-agent', args: ['acp'] })
  })
})
