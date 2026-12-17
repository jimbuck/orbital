import { describe, expect, it, vi } from 'vitest'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatEvent, TurnItem } from '@shared/chat'
import {
  ClaudeSdkDriver,
  InputQueue,
  bucketError,
  claudeToolEdit,
  claudeToolKind,
  claudeToolTitle,
  loopSignalFromTool,
  resultUsage,
  todosToEntries,
  toolResultOutput,
  type QueryHandle
} from './claude-sdk-driver'
import type { ChatStartOptions } from './driver'

/**
 * The driver against a fake Query fed with message shapes copied (trimmed)
 * from the phase 0 spike's real CLI log.
 */

const SID = '5b33f1a0-4491-4ed1-9dbc-925650f93de8'
const MSG = 'msg_011ChQGjxrryqnb88fvkLXUM'

class FakeQuery implements QueryHandle {
  readonly out = new InputQueue<SDKMessage>()
  readonly sent: SDKUserMessage[] = []
  closed = false
  interrupt = vi.fn(async () => undefined as unknown)
  setModel = vi.fn(async () => undefined)
  applyFlagSettings = vi.fn(async () => undefined)
  setPermissionMode = vi.fn(async (mode: string) => ({ mode }))
  initializationResult = vi.fn(async () => ({
    commands: [{ name: 'review', description: 'Review a PR', argumentHint: '<pr>' }],
    models: [
      { value: 'sonnet', displayName: 'Sonnet', description: 'Fast' },
      { value: 'opus', displayName: 'Opus', description: 'Deep', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'bogus'] }
    ]
  }))

  constructor(
    readonly prompt: AsyncIterable<SDKUserMessage>,
    readonly options: Options
  ) {
    void (async () => {
      for await (const m of prompt) this.sent.push(m)
    })()
  }

  emit(...msgs: unknown[]): void {
    for (const m of msgs) this.out.push(m as SDKMessage)
  }

  close(): void {
    this.closed = true
    this.out.end()
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return this.out[Symbol.asyncIterator]()
  }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function setup(startOpts: Partial<ChatStartOptions> = {}) {
  const queries: FakeQuery[] = []
  let n = 0
  const driver = new ClaudeSdkDriver({
    query: ({ prompt, options }) => {
      const q = new FakeQuery(prompt, options)
      queries.push(q)
      return q
    },
    resolveLaunch: async () => ({ kind: 'exe', path: 'C:/bin/claude.exe' }),
    newId: () => `id${++n}`,
    now: () => 1000,
    settleMs: 50
  })
  const events: ChatEvent[] = []
  driver.on((e) => events.push(e))
  const start = driver.start({
    tabId: 't1',
    agentId: 'claude',
    cwd: 'C:/repo',
    env: { PATH: 'x', ANTHROPIC_API_KEY: 'sk-ant-api-abcd1234' },
    session: { id: SID, resume: false },
    ...startOpts
  })
  const items = (): TurnItem[] => events.flatMap((e) => (e.t === 'item' ? [e.item] : []))
  const lastItem = (id: string): TurnItem | undefined => items().filter((i) => i.id === id).at(-1)
  return { driver, events, queries, start, items, lastItem, q: () => queries.at(-1)! }
}

const init = (extra: Record<string, unknown> = {}) => ({
  type: 'system',
  subtype: 'init',
  cwd: 'C:/repo',
  session_id: SID,
  tools: ['Task', 'AskUserQuestion', 'Bash', 'Edit', 'Write'],
  model: 'claude-haiku-5-5',
  permissionMode: 'default',
  slash_commands: ['cook', 'orbital'],
  apiKeySource: 'none',
  claude_code_version: '2.1.332',
  ...extra
})

const stream = (event: unknown) => ({ type: 'stream_event', event, session_id: SID, parent_tool_use_id: null, api_message_id: MSG })

const result = (extra: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 4174,
  session_id: SID,
  total_cost_usd: 0.0064,
  usage: {
    input_tokens: 4,
    cache_creation_input_tokens: 27807,
    cache_read_input_tokens: 59323,
    output_tokens: 262,
    iterations: [{ input_tokens: 2, output_tokens: 59, cache_read_input_tokens: 40620, cache_creation_input_tokens: 5890 }]
  },
  modelUsage: { 'claude-haiku-5-5': { contextWindow: 1000000 } },
  ...extra
})

describe('ClaudeSdkDriver options', () => {
  it('starts one query with the full harness, the minted session and Orbital MCP server', async () => {
    const t = setup({
      mcpServers: [{ name: 'orbital', type: 'http', url: 'http://127.0.0.1:5000/mcp', headers: { authorization: 'Bearer x' } }],
      appendSystemPrompt: 'briefing',
      addDirs: ['C:/other']
    })
    await t.start
    const o = t.q().options
    expect(o).toMatchObject({
      pathToClaudeCodeExecutable: 'C:/bin/claude.exe',
      cwd: 'C:/repo',
      sessionId: SID,
      persistSession: true,
      includePartialMessages: true,
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'briefing' },
      additionalDirectories: ['C:/other'],
      mcpServers: { orbital: { type: 'http', url: 'http://127.0.0.1:5000/mcp', headers: { authorization: 'Bearer x' } } }
    })
    expect(o.resume).toBeUndefined()
    expect(typeof o.canUseTool).toBe('function')
    expect(t.driver.capabilities.artifacts).toBe(true)
  })

  it('resumes a stored session', async () => {
    const t = setup({ session: { id: SID, resume: true } })
    await t.start
    expect(t.q().options.resume).toBe(SID)
    expect(t.q().options.sessionId).toBeUndefined()
  })

  it('loads commands and models before the first turn, and reports the session ready', async () => {
    const t = setup()
    await t.start
    await flush()
    expect(t.events).toContainEqual({
      t: 'session',
      info: {
        state: 'ready',
        permissionMode: 'default',
        commands: [{ name: 'review', description: 'Review a PR', argumentHint: '<pr>' }],
        models: [
          { id: 'sonnet', label: 'Sonnet', description: 'Fast' },
          { id: 'opus', label: 'Opus', description: 'Deep', efforts: ['low', 'high'] }
        ]
      }
    })
  })
})

describe('ClaudeSdkDriver mapping', () => {
  it('maps init to session facts; publish only when an Artifact tool exists', async () => {
    const t = setup()
    await t.start
    t.q().emit(init())
    await flush()
    const info = t.events.filter((e) => e.t === 'session').map((e) => (e as Extract<ChatEvent, { t: 'session' }>).info)
    expect(info.at(-1)).toMatchObject({
      state: 'ready',
      sessionId: SID,
      model: 'claude-haiku-5-5',
      permissionMode: 'default',
      version: '2.1.332'
    })
    expect(info.at(-1)?.capabilities?.publish).toBe(false)
    t.q().emit(init({ tools: ['Artifact', 'Bash'] }))
    await flush()
    expect(t.driver.capabilities.publish).toBe(true)
  })

  it('sends user input, then streams text as deltas followed by the final item, and ends the turn', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'Say OK', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
    await flush()
    expect(t.q().sent[0].message).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Say OK' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
      ]
    })
    expect(t.items()[0]).toMatchObject({ kind: 'user', text: 'Say OK' })
    const turn = t.events.find((e) => e.t === 'turn') as Extract<ChatEvent, { t: 'turn' }>
    expect(turn.state).toBe('running')

    t.q().emit(
      init(),
      stream({ type: 'message_start', message: { id: MSG, content: [] } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'O' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'K' } }),
      { type: 'assistant', message: { id: MSG, content: [{ type: 'text', text: 'OK' }] }, parent_tool_use_id: null, session_id: SID },
      stream({ type: 'content_block_stop', index: 0 }),
      result()
    )
    await flush()
    const deltas = t.events.filter((e) => e.t === 'delta')
    expect(deltas).toEqual([
      { t: 'delta', itemId: `${MSG}:0`, kind: 'assistant', text: 'O' },
      { t: 'delta', itemId: `${MSG}:0`, kind: 'assistant', text: 'K' }
    ])
    expect(t.lastItem(`${MSG}:0`)).toMatchObject({ kind: 'assistant', markdown: 'OK', final: true })
    const end = t.events.filter((e) => e.t === 'turn').at(-1) as Extract<ChatEvent, { t: 'turn' }>
    expect(end).toMatchObject({ turnId: turn.turnId, state: 'done' })
    expect(end.usage).toMatchObject({ outputTokens: 262, costUsd: 0.0064, contextWindow: 1000000 })
  })

  it('maps a tool call, its denied result, and the permission request between them', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'write a file' })
    const input = { file_path: 'C:/repo/spike.txt', content: 'hello' }
    t.q().emit({
      type: 'assistant',
      message: { id: MSG, content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input }] },
      parent_tool_use_id: null,
      session_id: SID
    })
    await flush()
    expect(t.lastItem('toolu_1')).toMatchObject({
      kind: 'tool',
      tool: 'Write',
      toolKind: 'edit',
      status: 'running',
      title: 'spike.txt',
      edit: { path: 'C:/repo/spike.txt', edits: [{ old: '', new: 'hello' }] }
    })

    const canUseTool = t.q().options.canUseTool!
    const decision = canUseTool('Write', input, {
      signal: new AbortController().signal,
      toolUseID: 'toolu_1',
      suggestions: [{ type: 'addRules', rules: [{ toolName: 'Write' }], behavior: 'allow', destination: 'session' }]
    } as never)
    await flush()
    const req = t.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    expect(req.req).toMatchObject({ kind: 'permission', id: 'toolu_1', tool: 'Write', canAlwaysAllow: true })
    expect(t.lastItem('toolu_1')).toMatchObject({ status: 'pending' })

    await t.driver.respond('toolu_1', { kind: 'permission', decision: 'deny' })
    expect(await decision).toEqual({ behavior: 'deny', message: 'The user denied this.' })
    expect(t.events).toContainEqual({ t: 'request-done', id: 'toolu_1' })

    t.q().emit({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', content: 'Denied by the user.', is_error: true, tool_use_id: 'toolu_1' }]
      },
      parent_tool_use_id: null,
      session_id: SID,
      tool_result_meta: [{ id: 'toolu_1', non_execution_kind: 'permission-rule' }]
    })
    await flush()
    expect(t.lastItem('toolu_1')).toMatchObject({ status: 'denied', output: { text: 'Denied by the user.', isError: true } })
  })

  it('allow_always hands back the suggested rules; Orbital MCP tools never prompt', async () => {
    const t = setup()
    await t.start
    const canUseTool = t.q().options.canUseTool!
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }]
    const p = canUseTool('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 'tb', suggestions } as never)
    await t.driver.respond('tb', { kind: 'permission', decision: 'allow_always' })
    expect(await p).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' }, updatedPermissions: suggestions })
    const auto = await canUseTool('mcp__orbital__show_artifact', { title: 'x' }, { signal: new AbortController().signal, toolUseID: 'ta' } as never)
    expect(auto).toEqual({ behavior: 'allow', updatedInput: { title: 'x' } })
    expect(t.events.filter((e) => e.t === 'request')).toHaveLength(1)
  })

  it('lets a pre-approved call through once, without asking', async () => {
    const t = setup()
    await t.start
    const canUseTool = t.q().options.canUseTool!
    const opts = (id: string): never => ({ signal: new AbortController().signal, toolUseID: id }) as never
    t.driver.preApprove('Bash', { description: 'tests', command: 'npm test' })
    // Same call, keys in another order: through.
    expect(await canUseTool('Bash', { command: 'npm test', description: 'tests' }, opts('t1'))).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm test', description: 'tests' }
    })
    // Only once: the next one asks.
    void canUseTool('Bash', { command: 'npm test', description: 'tests' }, opts('t2'))
    expect(t.events.filter((e) => e.t === 'request')).toHaveLength(1)
  })

  it('turns AskUserQuestion into a question and returns the answers in the input', async () => {
    const t = setup()
    await t.start
    const input = {
      questions: [{ question: 'Which lib?', header: 'Library', multiSelect: false, options: [{ label: 'a', description: 'A' }, { label: 'b', description: 'B' }] }]
    }
    const p = t.q().options.canUseTool!('AskUserQuestion', input, { signal: new AbortController().signal, toolUseID: 'tq' } as never)
    const req = t.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>
    expect(req.req).toEqual({
      kind: 'question',
      id: 'tq',
      questions: [{ question: 'Which lib?', header: 'Library', multiSelect: false, options: [{ label: 'a', description: 'A' }, { label: 'b', description: 'B' }] }]
    })
    await t.driver.respond('tq', { kind: 'question', answers: { 'Which lib?': 'b' } })
    expect(await p).toEqual({ behavior: 'allow', updatedInput: { ...input, answers: { 'Which lib?': 'b' } } })
  })

  it('turns ExitPlanMode into a plan approval; approving can switch the mode', async () => {
    const t = setup()
    await t.start
    const canUseTool = t.q().options.canUseTool!
    const p = canUseTool('ExitPlanMode', { plan: '1. do it' }, { signal: new AbortController().signal, toolUseID: 'tp' } as never)
    expect((t.events.find((e) => e.t === 'request') as Extract<ChatEvent, { t: 'request' }>).req).toEqual({ kind: 'plan', id: 'tp', plan: '1. do it' })
    await t.driver.respond('tp', { kind: 'plan', approve: true, mode: 'acceptEdits' })
    expect(await p).toEqual({
      behavior: 'allow',
      updatedInput: { plan: '1. do it' },
      updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
    })
    const rejected = canUseTool('ExitPlanMode', { plan: 'x' }, { signal: new AbortController().signal, toolUseID: 'tp2' } as never)
    await t.driver.respond('tp2', { kind: 'plan', approve: false, feedback: 'smaller steps' })
    expect(await rejected).toEqual({ behavior: 'deny', message: 'smaller steps' })
  })

  it('a query reopened later keeps a mode set by plan approval or by the CLI', async () => {
    for (const how of ['plan', 'status'] as const) {
      const t = setup({ session: { id: SID, resume: true } })
      await t.start
      if (how === 'plan') {
        const p = t.q().options.canUseTool!('ExitPlanMode', { plan: 'p' }, { signal: new AbortController().signal, toolUseID: 'tp' } as never)
        await t.driver.respond('tp', { kind: 'plan', approve: true, mode: 'acceptEdits' })
        await p
      } else {
        t.q().emit({ type: 'system', subtype: 'status', permissionMode: 'acceptEdits', session_id: SID })
        await flush()
      }
      expect(t.events).toContainEqual({ t: 'session', info: { permissionMode: 'acceptEdits' } })
      // The session to resume is gone: the driver opens a fresh query.
      await t.driver.send({ text: 'hello' })
      await flush()
      t.q().emit(result({ subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${SID}`] }))
      await flush()
      await flush()
      expect(t.queries).toHaveLength(2)
      expect(t.queries[1].options.permissionMode).toBe('acceptEdits')
    }
  })

  it('shows TodoWrite as a plan, nests subagent items, and maps rate limits', async () => {
    const t = setup()
    await t.start
    t.q().emit(
      {
        type: 'assistant',
        message: {
          id: 'm2',
          content: [
            { type: 'tool_use', id: 'todo1', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } }
          ]
        },
        parent_tool_use_id: null
      },
      { type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'inside' }] }, parent_tool_use_id: 'task1' },
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1795993200, rateLimitType: 'seven_day', utilization: 0.32 } }
    )
    await flush()
    expect(t.lastItem('todo1')).toMatchObject({ kind: 'plan', entries: [{ text: 'a', status: 'done' }, { text: 'b', status: 'active' }] })
    expect(t.items().find((i) => i.kind === 'assistant')).toMatchObject({ parentId: 'task1', markdown: 'inside' })
    expect(t.events).toContainEqual({
      t: 'session',
      info: { rateLimit: { status: 'allowed', resetsAt: 1795993200, type: 'seven_day', utilization: 0.32 } }
    })
  })

  it('reports an interrupted turn as interrupted although the result says success', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'count to 300' })
    t.q().interrupt.mockImplementation(async () => {
      t.q().emit(result())
      throw new Error('Query closed before response received')
    })
    await t.driver.interrupt()
    await flush()
    expect(t.events.filter((e) => e.t === 'turn').at(-1)).toMatchObject({ state: 'interrupted' })
  })

  it('buckets a failed turn by what the user must do, naming the API key', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'hi' })
    t.q().emit(
      { type: 'assistant', message: { id: 'm9', content: [{ type: 'text', text: 'Invalid API key' }] }, error: 'authentication_failed', parent_tool_use_id: null },
      result({ subtype: 'success', is_error: true, api_error_status: 401, result: 'Invalid API key' })
    )
    await flush()
    const end = t.events.filter((e) => e.t === 'turn').at(-1) as Extract<ChatEvent, { t: 'turn' }>
    expect(end.state).toBe('error')
    expect(end.error).toContain('ending 1234')
    expect(t.items().at(-1)).toMatchObject({ kind: 'notice', level: 'error' })
  })

  it('starts fresh, says so, and replays the message when the session to resume is gone', async () => {
    const t = setup({ session: { id: SID, resume: true } })
    await t.start
    await t.driver.send({ text: 'hello again' })
    await flush()
    t.q().emit(result({ subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${SID}`] }))
    await flush()
    await flush()
    expect(t.queries).toHaveLength(2)
    expect(t.queries[0].closed).toBe(true)
    expect(t.queries[1].options.resume).toBeUndefined()
    expect(t.queries[1].options.sessionId).toBeDefined()
    expect(t.queries[1].options.sessionId).not.toBe(SID)
    expect(t.queries[1].sent.map((m) => m.message)).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hello again' }] }])
    expect(t.items().some((i) => i.kind === 'notice' && /could not be found/.test(i.text))).toBe(true)
  })

  it('setModel / setPermissionMode use the control methods; stop closes the query once', async () => {
    const t = setup()
    await t.start
    await t.driver.setModel('sonnet')
    expect(t.q().setModel).toHaveBeenCalledWith('sonnet')
    await expect(t.driver.setModel('bad model; rm')).rejects.toThrow()
    // init names the resolved id; the picked alias is what the picker knows.
    t.q().emit(init())
    await flush()
    const models = t.events.filter((e) => e.t === 'session' && e.info.model).map((e) => (e as Extract<ChatEvent, { t: 'session' }>).info.model)
    expect(models.at(-1)).toBe('sonnet')
    await t.driver.setPermissionMode('plan')
    expect(t.events).toContainEqual({ t: 'session', info: { permissionMode: 'plan' } })
    await t.driver.stop()
    await t.driver.stop()
    expect(t.q().closed).toBe(true)
    expect(t.events.filter((e) => e.t === 'session' && e.info.state === 'ended')).toHaveLength(1)
  })

  it('setEffort applies the flag setting, carries it to the next query, and null clears it', async () => {
    const t = setup()
    await t.start
    await t.driver.setEffort('high')
    expect(t.q().applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high' })
    expect(t.events).toContainEqual({ t: 'session', info: { effort: 'high' } })
    await expect(t.driver.setEffort('huge' as never)).rejects.toThrow()
    await t.driver.setEffort(null)
    expect(t.q().applyFlagSettings).toHaveBeenLastCalledWith({ effortLevel: null })
    expect(t.events.at(-1)).toEqual({ t: 'session', info: { effort: undefined } })

    const picked = setup({ effort: 'max' })
    await picked.start
    expect(picked.q().options.effort).toBe('max')
  })

  it('/clear (conversation_reset) empties the thread and takes the new session id', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'hello' })
    t.q().emit(init())
    t.q().emit(result())
    await flush()
    t.q().emit({ type: 'conversation_reset', session_id: SID })
    t.q().emit(init({ session_id: 'new-session' }))
    await flush()
    expect(t.events).toContainEqual({ t: 'reset', items: [expect.objectContaining({ kind: 'notice', text: 'Conversation cleared.' })] })
    expect(t.events.at(-1)).toMatchObject({ t: 'session', info: { sessionId: 'new-session' } })
  })

  it('offers auto instead of skip-permissions, and stays put with a notice when a mode is refused', async () => {
    const t = setup()
    await t.start
    const offered = t.events.find((e) => e.t === 'session' && e.info.permissionModes)
    expect(offered).toMatchObject({ info: { permissionModes: ['default', 'acceptEdits', 'plan', 'auto'] } })
    await t.driver.setPermissionMode('auto')
    expect(t.q().setPermissionMode).toHaveBeenCalledWith('auto')
    expect(t.events).toContainEqual({ t: 'session', info: { permissionMode: 'auto' } })
    t.q().setPermissionMode.mockRejectedValueOnce(new Error('Auto mode is not available'))
    await t.driver.setPermissionMode('acceptEdits')
    expect(t.events.at(-1)).toEqual({ t: 'session', info: { permissionMode: 'auto' } })
    expect(t.items().some((i) => i.kind === 'notice' && /not available/.test(i.text))).toBe(true)
  })
})

describe('ClaudeSdkDriver and delegation', () => {
  it('records each send origin on its user items, and sends a preamble ahead of the text in one message', async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: 'Do the thing', origin: 'delegation-brief' })
    await flush()
    expect(t.items()[0]).toMatchObject({ kind: 'user', text: 'Do the thing', origin: 'delegation-brief' })
    t.q().emit(init(), result())
    await flush()
    await t.driver.send({ text: 'and now this', preamble: [{ origin: 'agent-update', text: '[Orbital] Updates' }] })
    await flush()
    const users = t.items().filter((i) => i.kind === 'user')
    expect(users.slice(1)).toEqual([
      { kind: 'user', id: expect.any(String), text: '[Orbital] Updates', origin: 'agent-update', createdAt: 1000 },
      { kind: 'user', id: expect.any(String), text: 'and now this', createdAt: 1000, lineId: expect.any(String) }
    ])
    // The message goes under the uuid its item records: where a rewind finds it in the transcript.
    expect((t.q().sent[1] as { uuid?: string }).uuid).toBe((users[2] as { lineId?: string }).lineId)
    expect(t.q().sent[1].message).toEqual({ role: 'user', content: [{ type: 'text', text: '[Orbital] Updates\n\nand now this' }] })
  })

  it('starts in the permission mode it is given, and refuses denied tools without asking', async () => {
    const t = setup({ permissionMode: 'auto', deniedTools: { AskUserQuestion: "You can't ask the user." } })
    await t.start
    expect(t.q().options.permissionMode).toBe('auto')
    const canUseTool = t.q().options.canUseTool!
    const denied = await canUseTool('AskUserQuestion', { questions: [] }, { signal: new AbortController().signal, toolUseID: 'tq' } as never)
    expect(denied).toEqual({ behavior: 'deny', message: "You can't ask the user." })
    expect(t.events.some((e) => e.t === 'request')).toBe(false)
    // The read-only delegation tools never prompt either.
    expect(await canUseTool('mcp__orbital__report', { kind: 'done', text: 'x' }, { signal: new AbortController().signal, toolUseID: 'tr' } as never)).toMatchObject({ behavior: 'allow' })
  })
})

describe('mapping helpers', () => {
  it('kinds, titles and edits by tool', () => {
    expect(claudeToolKind('Bash')).toBe('exec')
    expect(claudeToolKind('mcp__orbital__open_file')).toBe('mcp')
    expect(claudeToolKind('Grep')).toBe('search')
    expect(claudeToolTitle('Bash', { command: 'npm test\nmore', description: undefined })).toBe('npm test')
    expect(claudeToolTitle('Read', { file_path: 'C:\\repo\\src\\a.ts' }, 'C:\\repo')).toBe('src\\a.ts')
    expect(claudeToolTitle('mcp__orbital__show_artifact', {})).toBeUndefined()
    expect(claudeToolTitle('mcp__orbital__show_artifact', { title: 'Planet sizes', html: '<p>' })).toBe('Planet sizes')
    expect(claudeToolEdit('MultiEdit', { file_path: 'a', edits: [{ old_string: 'x', new_string: 'y' }] })).toEqual({
      path: 'a',
      edits: [{ old: 'x', new: 'y' }]
    })
    expect(todosToEntries({ todos: [{ content: 'a', status: 'pending' }] })).toEqual([{ text: 'a', status: 'pending' }])
  })

  it('tool output keeps text and images', () => {
    expect(
      toolResultOutput([{ type: 'text', text: 'hi' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QQ' } }], false)
    ).toEqual({ text: 'hi', images: [{ mediaType: 'image/jpeg', data: 'QQ' }] })
  })

  it('usage and error buckets', () => {
    expect(resultUsage(result())).toMatchObject({ inputTokens: 4, contextTokens: 2 + 59 + 40620 + 5890 })
    expect(bucketError({ assistantError: 'rate_limit' })).toMatch(/Rate limited/)
    expect(bucketError({ apiStatus: 401 })).toMatch(/\/login/)
    expect(bucketError({ errors: ['boom'] })).toBe('Claude Code failed: boom')
  })

  it('reads the prompt cache lifetime from the cache writes: any 1-hour write means the 1-hour cache', () => {
    const withWrites = (cache_creation: Record<string, number>) =>
      resultUsage(result({ usage: { ...result().usage, cache_creation } }))
    expect(withWrites({ ephemeral_1h_input_tokens: 5000, ephemeral_5m_input_tokens: 0 }).cacheTtl).toBe('1h')
    expect(withWrites({ ephemeral_1h_input_tokens: 5000, ephemeral_5m_input_tokens: 300 }).cacheTtl).toBe('1h')
    expect(withWrites({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 300 }).cacheTtl).toBe('5m')
    expect(withWrites({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 }).cacheTtl).toBeUndefined()
    expect(resultUsage(result()).cacheTtl).toBeUndefined()
  })
})

describe('ClaudeSdkDriver loops', () => {
  type Hook = (input: unknown, toolUseId: string | undefined, opts: { signal: AbortSignal }) => Promise<unknown>
  const hookOf = (o: Options, event: 'UserPromptSubmit' | 'Stop'): Hook => o.hooks![event]![0].hooks[0] as unknown as Hook
  const call = (h: Hook, input: unknown) => h(input, undefined, { signal: new AbortController().signal })

  it('registers no hooks when nobody listens for loops', async () => {
    const t = setup()
    await t.start
    expect(t.q().options.hooks).toBeUndefined()
  })

  it("tells a prompt the session ran by itself from Orbital's own sends, and passes on the Stop hook's job list", async () => {
    const signals: unknown[] = []
    const t = setup({ onLoopSignal: (s) => signals.push(s) })
    await t.start
    await t.driver.send({ text: '/loop 1m Reply with exactly: tick' })
    expect(await call(hookOf(t.q().options, 'UserPromptSubmit'), { prompt: '/loop 1m Reply with exactly: tick' })).toEqual({})
    expect(signals).toEqual([])
    await call(hookOf(t.q().options, 'UserPromptSubmit'), { prompt: 'Reply with exactly: tick', source: 'schedule_wakeup' })
    // As the probe saw it, `next_fire_at` included (the SDK's type leaves it out).
    await call(hookOf(t.q().options, 'Stop'), {
      session_crons: [{ id: 'c8ed2800', schedule: '*/1 * * * *', recurring: true, prompt: 'Reply with exactly: tick', next_fire_at: 1797534263546.0615 }]
    })
    expect(signals).toEqual([
      { t: 'prompt', text: 'Reply with exactly: tick', source: 'schedule_wakeup' },
      { t: 'jobs', complete: true, jobs: [{ id: 'c8ed2800', cron: '*/1 * * * *', prompt: 'Reply with exactly: tick', recurring: true, nextRunAt: 1797534263546 }] }
    ])
  })

  it('reads CronCreate and ScheduleWakeup results as the loops they made', async () => {
    const signals: unknown[] = []
    const t = setup({ onLoopSignal: (s) => signals.push(s) })
    await t.start
    await t.driver.send({ text: '/loop 1m tick' })
    const toolCall = (id: string, name: string, input: unknown) => ({
      type: 'assistant',
      message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name, input }] },
      parent_tool_use_id: null,
      session_id: SID
    })
    const toolResult = (id: string, result: unknown, isError = false) => ({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...(isError ? { is_error: true } : {}) }] },
      tool_use_result: result,
      parent_tool_use_id: null,
      session_id: SID
    })
    t.q().emit(
      toolCall('t1', 'CronCreate', { cron: '*/1 * * * *', prompt: 'tick', recurring: true }),
      toolResult('t1', { id: 'c8ed2800', humanSchedule: 'Every minute', recurring: true, durable: false, nextFireAt: 1797534203546.06, maxAgeMs: 2592000000 }),
      toolCall('t2', 'ScheduleWakeup', { delaySeconds: 1200, reason: 'Idle heartbeat.', prompt: '/loop tick', noop: true }),
      toolResult('t2', { scheduledFor: 1797535860000, clampedDelaySeconds: 1200, wasClamped: false }),
      toolCall('t3', 'CronDelete', { id: 'gone' }),
      toolResult('t3', { id: 'gone' }, true)
    )
    await flush()
    expect(signals).toEqual([
      { t: 'created', id: 'c8ed2800', cron: '*/1 * * * *', prompt: 'tick', recurring: true, label: 'Every minute', nextRunAt: 1797534203546, expiresAt: 1000 + 2592000000 },
      { t: 'wakeup', prompt: '/loop tick', reason: 'Idle heartbeat.', noop: true, nextRunAt: 1797535860000 }
    ])
  })

  it('maps each scheduling tool, and nothing else', () => {
    expect(loopSignalFromTool('CronDelete', { id: 'a' }, { id: 'a', endedLoopWakeup: true }, 0)).toEqual({ t: 'deleted', id: 'a' })
    expect(loopSignalFromTool('ScheduleWakeup', { stop: true }, { stopped: true, cancelledWakeups: 1 }, 0)).toEqual({ t: 'wakeup', prompt: '', stopped: true })
    expect(loopSignalFromTool('CronList', {}, { jobs: [{ id: 'a', cron: '0 * * * *', humanSchedule: 'Every hour', prompt: 'p', nextFireAt: 7 }] }, 0)).toEqual({
      t: 'jobs',
      complete: false,
      jobs: [{ id: 'a', cron: '0 * * * *', prompt: 'p', recurring: true, label: 'Every hour', nextRunAt: 7 }]
    })
    expect(loopSignalFromTool('CronCreate', { cron: '0 9 * * *', prompt: 'p', recurring: false }, { id: 'b', recurring: false, maxAgeMs: 99 }, 0)).toEqual({
      t: 'created',
      id: 'b',
      cron: '0 9 * * *',
      prompt: 'p',
      recurring: false
    })
    expect(loopSignalFromTool('Bash', { command: 'ls' }, {}, 0)).toBeNull()
    expect(loopSignalFromTool('CronCreate', { cron: '* * * * *' }, {}, 0)).toBeNull()
  })
})

describe('ClaudeSdkDriver compaction', () => {
  it("marks the turn that compacted, with what the compaction kept as the context, once", async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: '/compact' })
    t.q().emit(
      init(),
      { type: 'system', subtype: 'compact_boundary', session_id: SID, compact_metadata: { trigger: 'manual', pre_tokens: 150_000, post_tokens: 9_000 } },
      result()
    )
    await flush()
    const ends = (): Extract<ChatEvent, { t: 'turn' }>[] =>
      t.events.filter((e): e is Extract<ChatEvent, { t: 'turn' }> => e.t === 'turn' && e.state !== 'running')
    expect(ends().at(-1)?.usage).toMatchObject({ compacted: true, contextTokens: 9_000 })
    expect(t.items().some((i) => i.kind === 'notice' && i.text === 'The conversation was compacted.')).toBe(true)

    await t.driver.send({ text: 'next' })
    t.q().emit(result())
    await flush()
    expect(ends().at(-1)?.usage?.compacted).toBeUndefined()
    expect(ends().at(-1)?.usage?.contextTokens).toBe(2 + 59 + 40620 + 5890)
  })

  it("drops the context figure when the boundary doesn't say what it kept", async () => {
    const t = setup()
    await t.start
    await t.driver.send({ text: '/compact' })
    t.q().emit(init(), { type: 'system', subtype: 'compact_boundary', session_id: SID, compact_metadata: { trigger: 'manual', pre_tokens: 150_000 } }, result())
    await flush()
    const end = t.events.filter((e) => e.t === 'turn').at(-1) as Extract<ChatEvent, { t: 'turn' }>
    expect(end.usage).toMatchObject({ compacted: true })
    expect(end.usage?.contextTokens).toBeUndefined()
  })
})
