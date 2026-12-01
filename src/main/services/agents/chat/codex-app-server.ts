/**
 * Chat driver for OpenAI Codex over `codex app-server` (JSON-RPC over stdio,
 * one process per tab). The same protocol drives Codex's own IDE extension;
 * T3 Code and Orca both use it. Protocol notes: docs/research/claude-ui/
 * multi-agent-protocols.md §2, types in codex-protocol.ts.
 *
 * Model: a thread holds turns, a turn holds items. Items arrive as
 * `item/started` → deltas → `item/completed` (authoritative); approvals are
 * server→client requests we hold open until the user answers.
 *
 * Threads persist to Codex's rollout store under CODEX_HOME, the same store
 * the TUI reads, so `codex resume <threadId>` reopens a chat thread in a
 * terminal and `thread/resume` picks a terminal session back up.
 */
import type {
  ChatAnswer,
  ChatCapabilities,
  ChatEvent,
  ChatInput,
  PermissionMode,
  PermissionRequest,
  ToolEdit,
  TurnItem,
  TurnUsage
} from '@shared/chat'
import type { AgentDriver, ChatMcpServer, ChatStartOptions } from './driver'
import type {
  CodexApprovalDecision,
  CodexAskForApproval,
  CodexCommandApprovalParams,
  CodexFileChangeApprovalParams,
  CodexFileUpdateChange,
  CodexLegacyExecApprovalParams,
  CodexLegacyPatchApprovalParams,
  CodexPlanStep,
  CodexReviewDecision,
  CodexSandboxMode,
  CodexSandboxPolicy,
  CodexThreadItem,
  CodexThreadStartParams,
  CodexThreadStartResponse,
  CodexTokenUsage,
  CodexTurn,
  CodexTurnStartParams,
  CodexUserInput
} from './codex-protocol'
import {
  JsonRpcPeer,
  RPC_METHOD_NOT_FOUND,
  RpcError,
  StderrTail,
  defaultSpawn,
  resolveCliLaunch,
  waitForExit,
  type ChildProcessLike,
  type CliLaunch,
  type RpcId,
  type SpawnFn
} from './jsonrpc'

export interface CodexDriverDeps {
  spawn?: SpawnFn
  /** Turn the profile's exec path into a spawnable command (default: PATH + shim unwrapping). */
  resolveLaunch?: (execPath: string | undefined) => Promise<CliLaunch>
  /** Orbital's version, sent as clientInfo. */
  clientVersion?: string
  /** Bound for initialize / thread open. */
  requestTimeoutMs?: number
  /** How long interrupt() waits for Codex to end the turn before declaring it over. */
  interruptTimeoutMs?: number
  /** How long stop() waits for the process to exit before killing it. */
  stopTimeoutMs?: number
}

export const CODEX_CAPABILITIES: ChatCapabilities = {
  streaming: true,
  images: true,
  permissions: true,
  // Codex has an experimental plan collaboration mode, but no approval round-trip we can map yet.
  planMode: false,
  interrupt: true,
  resume: true,
  setModel: true,
  setPermissionMode: true,
  slashCommands: false,
  terminalView: true,
  artifacts: true,
  publish: false
}

interface CodexPolicy {
  approvalPolicy: CodexAskForApproval
  sandbox: CodexSandboxMode
  sandboxPolicy: CodexSandboxPolicy
}

/**
 * Orbital's permission modes in Codex terms (T3 Code's mapping). Default asks
 * before any write or untrusted command; acceptEdits lets the sandbox write the
 * workspace and asks only to escalate; bypass runs everything.
 */
export function codexPolicyFor(mode: PermissionMode | undefined, addDirs: string[] = []): CodexPolicy {
  switch (mode) {
    case 'acceptEdits':
      return {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        sandboxPolicy: { type: 'workspaceWrite', ...(addDirs.length ? { writableRoots: addDirs } : {}) }
      }
    case 'bypassPermissions':
      return { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
    default:
      return { approvalPolicy: 'untrusted', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' } }
  }
}

/**
 * MCP servers become per-thread `mcp_servers.<name>` config overrides, which
 * thread/start applies on top of the user's config.toml. Codex splits override
 * keys on dots, so a dotted name can't be expressed and is skipped.
 */
export function codexMcpConfig(servers: ChatMcpServer[] | undefined): {
  config: Record<string, unknown>
  skipped: string[]
} {
  const config: Record<string, unknown> = {}
  const skipped: string[] = []
  for (const server of servers ?? []) {
    if (!server.name || /[.\s"]/.test(server.name)) {
      skipped.push(server.name)
      continue
    }
    config[`mcp_servers.${server.name}`] =
      server.type === 'http'
        ? { url: server.url, ...(server.headers && Object.keys(server.headers).length ? { http_headers: server.headers } : {}) }
        : {
            command: server.command,
            args: server.args ?? [],
            ...(server.env && Object.keys(server.env).length ? { env: server.env } : {})
          }
  }
  return { config, skipped }
}

/** Only `-c key=value` config overrides pass from the profile; anything else could change the protocol. */
export function codexProfileArgs(args: string[] | undefined): string[] {
  const out: string[] = []
  const list = args ?? []
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    if ((a === '-c' || a === '--config') && i + 1 < list.length && /^[\w.-]+=/.test(list[i + 1])) {
      out.push('-c', list[++i])
    } else if (/^--config=[\w.-]+=/.test(a)) {
      out.push('-c', a.slice('--config='.length))
    }
  }
  return out
}

/**
 * A Codex file change as old/new replacements. Adds and deletes carry the raw
 * file content; updates carry unified-diff hunks (no file header), possibly
 * followed by a "Moved to:" marker.
 */
export function codexChangeToEdit(change: CodexFileUpdateChange): ToolEdit {
  const type = change.kind?.type
  if (type === 'add') return { path: change.path, edits: [{ old: '', new: change.diff }], created: true }
  if (type === 'delete') return { path: change.path, edits: [{ old: change.diff, new: '' }] }
  const moved = /\n+Moved to: (.+)\s*$/.exec(change.diff)
  const body = moved ? change.diff.slice(0, moved.index) : change.diff
  const edits: { old: string; new: string }[] = []
  let oldLines: string[] | null = null
  let newLines: string[] = []
  const flush = (): void => {
    if (oldLines) edits.push({ old: oldLines.join('\n'), new: newLines.join('\n') })
    oldLines = null
    newLines = []
  }
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      flush()
      oldLines = []
      continue
    }
    if (!oldLines) continue
    if (line.startsWith('\\')) continue
    const tag = line[0]
    const text = line.slice(1)
    if (tag === '-') oldLines.push(text)
    else if (tag === '+') newLines.push(text)
    else if (tag === ' ' || line === '') {
      oldLines.push(text)
      newLines.push(text)
    }
  }
  flush()
  // A trailing blank context line is the diff's final newline, not content.
  for (const e of edits) {
    if (e.old.endsWith('\n') && e.new.endsWith('\n')) {
      e.old = e.old.slice(0, -1)
      e.new = e.new.slice(0, -1)
    }
  }
  return { path: change.kind?.move_path || moved?.[1]?.trim() || change.path, edits }
}

type ToolItem = Extract<TurnItem, { kind: 'tool' }>

interface PendingRequest {
  rpcId: RpcId
  settle: (answer: ChatAnswer | null) => void
}

interface TurnState {
  turnId: string
  codexTurnId: string | null
  interrupted: boolean
  ended: boolean
  usage?: TurnUsage
  error?: string
  done: Promise<void>
  resolveDone: () => void
}

let instanceSeq = 0

export class CodexAppServerDriver implements AgentDriver {
  readonly kind = 'codex-app-server' as const
  readonly capabilities: ChatCapabilities = { ...CODEX_CAPABILITIES }

  private readonly listeners = new Set<(e: ChatEvent) => void>()
  private readonly spawnFn: SpawnFn
  private readonly resolveLaunch: (execPath: string | undefined) => Promise<CliLaunch>
  private child: ChildProcessLike | null = null
  private peer: JsonRpcPeer | null = null
  private readonly stderr = new StderrTail()
  private opts: ChatStartOptions | null = null
  private threadId: string | null = null
  private model: string | undefined
  private permissionMode: PermissionMode = 'default'
  private turn: TurnState | null = null
  private turnSeq = 0
  private userSeq = 0
  private noticeSeq = 0
  private readonly idPrefix = `codex${++instanceSeq}`
  /** Streaming text per assistant/thinking item id, until item/completed. */
  private readonly streams = new Map<string, { kind: 'assistant' | 'thinking'; text: string; source?: string }>()
  private readonly tools = new Map<string, ToolItem>()
  private readonly fileChanges = new Map<string, CodexFileUpdateChange[]>()
  private readonly pending = new Map<string, PendingRequest>()
  private stopping: Promise<void> | null = null
  private exited = false

  constructor(private readonly deps: CodexDriverDeps = {}) {
    this.spawnFn = deps.spawn ?? defaultSpawn
    this.resolveLaunch = deps.resolveLaunch ?? ((execPath) => resolveCliLaunch(execPath, 'codex'))
  }

  on(listener: (e: ChatEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async start(opts: ChatStartOptions): Promise<void> {
    if (this.child) throw new Error('Codex session already started')
    this.opts = opts
    this.model = opts.model
    this.permissionMode = opts.permissionMode ?? 'default'
    this.emit({
      t: 'session',
      info: {
        driver: this.kind,
        capabilities: this.capabilities,
        state: 'starting',
        cwd: opts.cwd,
        permissionMode: this.permissionMode,
        // Codex has no classifier mode; its full-access sandbox is the "don't ask" option.
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions'],
        ...(opts.model ? { model: opts.model } : {})
      }
    })
    try {
      const launch = await this.resolveLaunch(opts.execPath)
      const args = [...launch.prefixArgs, 'app-server', ...codexProfileArgs(opts.profileArgs)]
      const child = this.spawnFn(launch.file, args, { cwd: opts.cwd, env: { ...opts.env, ...launch.env } })
      this.child = child
      const peer = new JsonRpcPeer({
        includeVersion: false,
        write: (line) => {
          child.stdin?.write(line)
        },
        onNotification: (method, params) => this.onNotification(method, params),
        onRequest: (method, params, id) => this.onRequest(method, params, id)
      })
      this.peer = peer
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => peer.feed(chunk))
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => this.stderr.push(chunk))
      child.stdin?.on('error', () => {})
      child.on('error', (err) => this.onExit(null, err))
      child.on('exit', (code) => this.onExit(code, null))

      const timeout = this.deps.requestTimeoutMs ?? 60_000
      const init = await peer.request<{ userAgent?: string }>(
        'initialize',
        {
          clientInfo: { name: 'orbital', title: 'Orbital', version: this.deps.clientVersion ?? '0.0.0' },
          capabilities: { experimentalApi: true }
        },
        timeout
      )
      peer.notify('initialized')
      const version = /\/(\d+\.\d+\.\d+\S*)/.exec(init?.userAgent ?? '')?.[1]

      const { config, skipped } = codexMcpConfig(opts.mcpServers)
      if (skipped.length) {
        const names = skipped.join(', ')
        this.notice('warn', `Skipped MCP servers Codex can't name (dots or spaces): ${names}.`)
      }
      const policy = codexPolicyFor(this.permissionMode, opts.addDirs)
      const base: CodexThreadStartParams = {
        cwd: opts.cwd,
        approvalPolicy: policy.approvalPolicy,
        sandbox: policy.sandbox,
        ...(this.model ? { model: this.model } : {}),
        ...(opts.appendSystemPrompt ? { developerInstructions: opts.appendSystemPrompt } : {}),
        ...(Object.keys(config).length ? { config } : {})
      }
      let opened: CodexThreadStartResponse
      if (opts.session?.resume) {
        try {
          opened = await peer.request('thread/resume', { ...base, threadId: opts.session.id, excludeTurns: true }, timeout)
        } catch (err) {
          if (!(err instanceof RpcError) || !/no rollout found|not found/i.test(err.message)) throw err
          this.notice('warn', "Couldn't find the earlier Codex conversation, so this is a new one.")
          opened = await peer.request('thread/start', { ...base, threadSource: 'user' }, timeout)
        }
      } else {
        opened = await peer.request('thread/start', { ...base, threadSource: 'user' }, timeout)
      }
      const threadId = opened?.thread?.id
      if (!threadId) throw new Error('codex app-server did not name the thread it opened')
      this.threadId = threadId
      if (opened.model) this.model = opened.model
      this.emit({
        t: 'session',
        info: {
          state: 'ready',
          sessionId: threadId,
          ...(this.model ? { model: this.model } : {}),
          ...(version ? { version } : {})
        }
      })
    } catch (err) {
      const message = this.describeFailure(err)
      this.notice('error', message)
      this.emit({ t: 'session', info: { state: 'error' } })
      await this.teardown()
      throw new Error(message)
    }
  }

  async send(input: ChatInput): Promise<void> {
    const peer = this.peer
    if (!peer || !this.threadId || this.exited) throw new Error('Codex session is not running')
    if (this.turn) throw new Error('A turn is already running')
    const turn = this.beginTurn()
    this.emit({
      t: 'item',
      item: {
        id: `${this.idPrefix}-user-${++this.userSeq}`,
        kind: 'user',
        text: input.text,
        ...(input.images?.length ? { images: input.images } : {}),
        createdAt: Date.now()
      }
    })
    this.emit({ t: 'turn', turnId: turn.turnId, state: 'running' })
    const content: CodexUserInput[] = []
    if (input.text) content.push({ type: 'text', text: input.text })
    for (const image of input.images ?? []) content.push({ type: 'image', url: `data:${image.mediaType};base64,${image.data}` })
    const policy = codexPolicyFor(this.permissionMode, this.opts?.addDirs)
    const params: CodexTurnStartParams = {
      threadId: this.threadId,
      input: content,
      cwd: this.opts?.cwd,
      approvalPolicy: policy.approvalPolicy,
      sandboxPolicy: policy.sandboxPolicy,
      summary: 'auto',
      ...(this.model ? { model: this.model } : {})
    }
    try {
      const res = await peer.request<{ turn?: CodexTurn }>('turn/start', params)
      const id = res?.turn?.id
      if (id && !turn.codexTurnId) turn.codexTurnId = id
      if (turn.interrupted && !turn.ended) this.requestInterrupt(turn)
    } catch (err) {
      const message = this.describeFailure(err)
      this.notice('error', message)
      this.finishTurn(turn, 'error', message)
    }
  }

  async interrupt(): Promise<void> {
    const turn = this.turn
    if (!turn || turn.ended) return
    turn.interrupted = true
    this.withdrawRequests()
    this.requestInterrupt(turn)
    const timeout = this.deps.interruptTimeoutMs ?? 10_000
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([turn.done, new Promise<void>((r) => (timer = setTimeout(r, timeout)))])
    clearTimeout(timer)
    this.finishTurn(turn, 'interrupted')
  }

  async respond(requestId: string, answer: ChatAnswer): Promise<void> {
    const entry = this.pending.get(requestId)
    if (!entry) return
    this.pending.delete(requestId)
    entry.settle(answer)
    this.emit({ t: 'request-done', id: requestId })
  }

  async setModel(model: string): Promise<void> {
    // turn/start carries the model, so the change applies from the next turn.
    this.model = model
    this.emit({ t: 'session', info: { model } })
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (mode === 'plan') throw new Error("Codex chat doesn't support plan mode")
    // turn/start carries the policy, so the change applies from the next turn.
    this.permissionMode = mode
    this.emit({ t: 'session', info: { permissionMode: mode } })
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      const turn = this.turn
      if (turn && !turn.ended) {
        turn.interrupted = true
        this.withdrawRequests()
        this.finishTurn(turn, 'interrupted')
      }
      await this.teardown()
      this.emit({ t: 'session', info: { state: 'ended' } })
    })()
    return this.stopping
  }

  // ---- internals -----------------------------------------------------------

  private emit(e: ChatEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(e)
      } catch {}
    }
  }

  private notice(level: 'info' | 'warn' | 'error', text: string): void {
    const id = `${this.idPrefix}-notice-${++this.noticeSeq}`
    this.emit({ t: 'item', item: { id, kind: 'notice', level, text, createdAt: Date.now() } })
  }

  private describeFailure(err: unknown): string {
    const base = err instanceof Error ? err.message : String(err)
    const tail = this.stderr.value
    return tail && !base.includes(tail) ? `${base}\n${tail.split('\n').slice(-8).join('\n')}` : base
  }

  private async teardown(): Promise<void> {
    const child = this.child
    this.peer?.close(new Error('Codex session stopped'))
    if (!child || this.exited) return
    try {
      child.stdin?.end()
    } catch {}
    try {
      child.kill()
    } catch {}
    await waitForExit(child, this.deps.stopTimeoutMs ?? 5_000)
  }

  private beginTurn(): TurnState {
    let resolveDone!: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    const turn: TurnState = {
      turnId: `${this.idPrefix}-turn-${++this.turnSeq}`,
      codexTurnId: null,
      interrupted: false,
      ended: false,
      done,
      resolveDone
    }
    this.turn = turn
    return turn
  }

  private requestInterrupt(turn: TurnState): void {
    if (!turn.codexTurnId || !this.threadId || !this.peer) return
    this.peer.request('turn/interrupt', { threadId: this.threadId, turnId: turn.codexTurnId }).catch(() => {})
  }

  private finishTurn(turn: TurnState, state: 'done' | 'interrupted' | 'error', error?: string): void {
    if (turn.ended) return
    turn.ended = true
    // Close any text still streaming so the UI never keeps a half-open block.
    for (const [id, s] of this.streams) {
      this.emitText(id, s.kind, s.text)
    }
    this.streams.clear()
    this.withdrawRequests()
    const final = turn.interrupted ? 'interrupted' : state
    const err = final === 'error' ? (error ?? turn.error) : undefined
    this.emit({
      t: 'turn',
      turnId: turn.turnId,
      state: final,
      ...(turn.usage ? { usage: turn.usage } : {}),
      ...(err ? { error: err } : {})
    })
    if (turn.usage) this.emit({ t: 'session', info: { lastTurnUsage: turn.usage } })
    if (this.turn === turn) this.turn = null
    turn.resolveDone()
  }

  private withdrawRequests(): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      entry.settle(null)
      this.emit({ t: 'request-done', id })
    }
  }

  private onExit(code: number | null, err: Error | null): void {
    if (this.exited) return
    this.exited = true
    const reason = err?.message ?? `codex app-server exited${code !== null ? ` with code ${code}` : ''}`
    this.peer?.close(new Error(reason))
    if (this.stopping) return
    const message = this.describeFailure(new Error(reason))
    const turn = this.turn
    if (turn && !turn.ended) {
      this.notice('error', message)
      this.finishTurn(turn, 'error', message)
    } else {
      this.withdrawRequests()
    }
    if (this.threadId) this.emit({ t: 'session', info: { state: code === 0 ? 'ended' : 'error' } })
  }

  private currentTurnFor(codexTurnId: unknown): TurnState | null {
    const turn = this.turn
    if (!turn || turn.ended) return null
    if (typeof codexTurnId === 'string' && turn.codexTurnId && turn.codexTurnId !== codexTurnId) return null
    return turn
  }

  private onNotification(method: string, raw: unknown): void {
    const p = (raw ?? {}) as Record<string, any>
    switch (method) {
      case 'turn/started': {
        const turn = this.currentTurnFor(undefined)
        if (turn && !turn.codexTurnId && typeof p.turn?.id === 'string') {
          turn.codexTurnId = p.turn.id
          if (turn.interrupted) this.requestInterrupt(turn)
        }
        return
      }
      case 'turn/completed': {
        const t = (p.turn ?? {}) as CodexTurn
        const turn = this.currentTurnFor(t.id)
        if (!turn) return
        if (typeof t.durationMs === 'number') turn.usage = { ...turn.usage, durationMs: t.durationMs }
        if (t.status === 'failed') {
          const message = t.error?.message || turn.error || 'Codex turn failed'
          this.finishTurn(turn, 'error', message)
        } else {
          this.finishTurn(turn, t.status === 'interrupted' ? 'interrupted' : 'done')
        }
        return
      }
      case 'item/started':
      case 'item/completed':
        if (p.item && typeof p.item.id === 'string') this.onItem(p.item as CodexThreadItem, method === 'item/completed')
        return
      case 'item/agentMessage/delta':
        this.onDelta(p.itemId, 'assistant', p.delta, 'message')
        return
      case 'item/reasoning/summaryTextDelta':
        this.onDelta(p.itemId, 'thinking', p.delta, 'summary')
        return
      case 'item/reasoning/textDelta':
        this.onDelta(p.itemId, 'thinking', p.delta, 'text')
        return
      case 'item/reasoning/summaryPartAdded': {
        const s = typeof p.itemId === 'string' ? this.streams.get(p.itemId) : undefined
        if (s && s.text && s.source === 'summary') this.onDelta(p.itemId, 'thinking', '\n\n', 'summary')
        return
      }
      case 'item/commandExecution/outputDelta': {
        const tool = typeof p.itemId === 'string' ? this.tools.get(p.itemId) : undefined
        if (!tool || typeof p.delta !== 'string') return
        const next: ToolItem = { ...tool, output: { ...tool.output, text: (tool.output?.text ?? '') + p.delta } }
        this.tools.set(tool.id, next)
        this.emit({ t: 'item', item: next })
        return
      }
      case 'turn/plan/updated': {
        const turn = this.currentTurnFor(p.turnId)
        if (!turn || !Array.isArray(p.plan)) return
        this.emit({
          t: 'item',
          item: {
            id: `${turn.turnId}-plan`,
            kind: 'plan',
            entries: (p.plan as CodexPlanStep[]).map((s) => ({
              text: String(s.step ?? ''),
              status: s.status === 'completed' ? 'done' : s.status === 'inProgress' ? 'active' : 'pending'
            }))
          }
        })
        return
      }
      case 'thread/tokenUsage/updated': {
        const turn = this.currentTurnFor(p.turnId)
        if (turn) turn.usage = { ...turn.usage, ...codexUsage(p.tokenUsage as CodexTokenUsage) }
        return
      }
      case 'error': {
        const message = String(p.error?.message ?? 'Codex reported an error')
        if (p.willRetry) {
          this.notice('warn', `${message} (retrying)`)
          return
        }
        const turn = this.currentTurnFor(p.turnId)
        if (turn) turn.error = message
        this.notice('error', message)
        return
      }
      case 'serverRequest/resolved': {
        for (const [id, entry] of this.pending) {
          if (String(entry.rpcId) === String(p.requestId)) {
            this.pending.delete(id)
            entry.settle(null)
            this.emit({ t: 'request-done', id })
          }
        }
        return
      }
      case 'model/rerouted':
        if (typeof p.toModel === 'string') this.emit({ t: 'session', info: { model: p.toModel } })
        return
      default:
        return
    }
  }

  private onDelta(itemId: unknown, kind: 'assistant' | 'thinking', delta: unknown, source: string): void {
    if (typeof itemId !== 'string' || typeof delta !== 'string' || !delta) return
    const s = this.streams.get(itemId) ?? { kind, text: '' }
    // Reasoning can stream both a summary and raw text; show whichever starts first.
    s.source ??= source
    if (s.source !== source) return
    s.text += delta
    this.streams.set(itemId, s)
    this.emit({ t: 'delta', itemId, kind, text: delta })
  }

  private emitText(id: string, kind: 'assistant' | 'thinking', text: string): void {
    this.emit({
      t: 'item',
      item: kind === 'assistant' ? { id, kind, markdown: text, final: true } : { id, kind, text, final: true }
    })
  }

  private onItem(item: CodexThreadItem, completed: boolean): void {
    switch (item.type) {
      case 'userMessage':
        // We emit the user's message ourselves when it's sent.
        return
      case 'agentMessage': {
        if (!completed) return
        const text = item.text ?? this.streams.get(item.id)?.text ?? ''
        this.streams.delete(item.id)
        this.emitText(item.id, 'assistant', text)
        return
      }
      case 'reasoning': {
        if (!completed) return
        const streamed = this.streams.get(item.id)?.text
        this.streams.delete(item.id)
        const text = (item.summary ?? []).join('\n\n') || streamed || (item.content ?? []).join('\n\n')
        if (text) this.emitText(item.id, 'thinking', text)
        return
      }
      case 'plan': {
        if (!completed) return
        this.streams.delete(item.id)
        if (item.text) this.emitText(item.id, 'assistant', item.text)
        return
      }
      case 'commandExecution': {
        const prev = this.tools.get(item.id)
        const output = item.aggregatedOutput ?? prev?.output?.text
        let status = toolStatus(item.status, completed)
        if (status === 'ok' && typeof item.exitCode === 'number' && item.exitCode !== 0) status = 'error'
        this.upsertTool({
          id: item.id,
          kind: 'tool',
          tool: 'shell',
          toolKind: 'exec',
          status,
          title: item.command,
          input: { command: item.command, cwd: item.cwd },
          ...(output ? { output: { text: output, ...(status === 'error' ? { isError: true } : {}) } } : {})
        })
        return
      }
      case 'fileChange': {
        const changes = item.changes ?? []
        this.fileChanges.set(item.id, changes)
        const status = toolStatus(item.status, completed)
        changes.forEach((change, i) => {
          const edit = codexChangeToEdit(change)
          this.upsertTool({
            id: i === 0 ? item.id : `${item.id}:${i}`,
            kind: 'tool',
            tool: 'apply_patch',
            toolKind: 'edit',
            status,
            title: edit.path,
            input: { path: change.path, kind: change.kind?.type ?? 'update', diff: change.diff },
            edit
          })
        })
        return
      }
      case 'mcpToolCall': {
        const status = toolStatus(item.status, completed)
        const text = item.error?.message ?? mcpResultText(item.result?.content)
        this.upsertTool({
          id: item.id,
          kind: 'tool',
          tool: `mcp__${item.server ?? 'mcp'}__${item.tool ?? 'tool'}`,
          toolKind: 'mcp',
          status,
          title: `${item.server ?? 'mcp'}: ${item.tool ?? ''}`,
          input: item.arguments ?? {},
          ...(text ? { output: { text, ...(status === 'error' ? { isError: true } : {}) } } : {})
        })
        return
      }
      case 'dynamicToolCall': {
        let status = toolStatus(item.status, completed)
        if (status === 'ok' && item.success === false) status = 'error'
        const text = mcpResultText(item.contentItems ?? undefined)
        this.upsertTool({
          id: item.id,
          kind: 'tool',
          tool: item.tool ?? 'tool',
          toolKind: 'other',
          status,
          title: item.tool,
          input: item.arguments ?? {},
          ...(text ? { output: { text } } : {})
        })
        return
      }
      case 'webSearch':
        this.upsertTool({
          id: item.id,
          kind: 'tool',
          tool: 'web_search',
          toolKind: 'search',
          status: completed ? 'ok' : 'running',
          title: item.query,
          input: { query: item.query }
        })
        return
      case 'imageView':
        this.upsertTool({
          id: item.id,
          kind: 'tool',
          tool: 'view_image',
          toolKind: 'read',
          status: completed ? 'ok' : 'running',
          title: item.path,
          input: { path: item.path }
        })
        return
      case 'contextCompaction':
        if (completed) this.notice('info', 'Codex compacted the conversation to fit the context window.')
        return
      default:
        return
    }
  }

  private upsertTool(item: ToolItem): void {
    const prev = this.tools.get(item.id)
    const next: ToolItem = { ...prev, ...item, createdAt: prev?.createdAt ?? Date.now() }
    this.tools.set(item.id, next)
    this.emit({ t: 'item', item: next })
  }

  private onRequest(method: string, raw: unknown, rpcId: RpcId): Promise<unknown> {
    const p = (raw ?? {}) as Record<string, any>
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const a = p as CodexCommandApprovalParams
        const command = a.command ?? (a.itemId ? (this.tools.get(a.itemId)?.input as any)?.command : undefined)
        return this.ask(
          rpcId,
          {
            tool: 'shell',
            toolUseId: a.itemId,
            input: { command, cwd: a.cwd },
            title: command ? `Run: ${command}` : 'Run a command',
            description: a.reason ?? undefined,
            canAlwaysAllow: true
          },
          (answer) => ({ decision: v2Decision(answer) })
        )
      }
      case 'item/fileChange/requestApproval': {
        const a = p as CodexFileChangeApprovalParams
        const changes = (a.itemId && this.fileChanges.get(a.itemId)) || []
        return this.ask(
          rpcId,
          {
            tool: 'apply_patch',
            toolUseId: a.itemId,
            input: { changes, ...(a.grantRoot ? { grantRoot: a.grantRoot } : {}) },
            title: changes.length === 1 ? `Edit ${changes[0].path}` : `Edit ${changes.length || 'some'} files`,
            description: a.reason ?? undefined,
            canAlwaysAllow: true
          },
          (answer) => ({ decision: v2Decision(answer) })
        )
      }
      case 'execCommandApproval': {
        const a = p as CodexLegacyExecApprovalParams
        const command = (a.command ?? []).join(' ')
        return this.ask(
          rpcId,
          {
            tool: 'shell',
            toolUseId: a.callId,
            input: { command, cwd: a.cwd },
            title: `Run: ${command}`,
            description: a.reason ?? undefined,
            canAlwaysAllow: true
          },
          (answer) => ({ decision: v1Decision(answer) })
        )
      }
      case 'applyPatchApproval': {
        const a = p as CodexLegacyPatchApprovalParams
        const files = Object.keys(a.fileChanges ?? {})
        return this.ask(
          rpcId,
          {
            tool: 'apply_patch',
            toolUseId: a.callId,
            input: { fileChanges: a.fileChanges ?? {} },
            title: files.length === 1 ? `Edit ${files[0]}` : `Edit ${files.length} files`,
            description: a.reason ?? undefined,
            canAlwaysAllow: true
          },
          (answer) => ({ decision: v1Decision(answer) })
        )
      }
      default:
        // Questions, elicitations and network grants have no card yet; Codex treats the error as a refusal.
        return Promise.reject(new RpcError(RPC_METHOD_NOT_FOUND, `Orbital doesn't handle ${method}`))
    }
  }

  private ask(
    rpcId: RpcId,
    req: Omit<PermissionRequest, 'kind' | 'id'>,
    reply: (answer: ChatAnswer | null) => unknown
  ): Promise<unknown> {
    const id = `${this.idPrefix}-approval-${rpcId}`
    return new Promise((resolve) => {
      this.pending.set(id, { rpcId, settle: (answer) => resolve(reply(answer)) })
      this.emit({ t: 'request', req: { kind: 'permission', id, ...req } })
    })
  }
}

function toolStatus(status: string | undefined, completed: boolean): ToolItem['status'] {
  switch (status) {
    case 'completed':
      return 'ok'
    case 'failed':
      return 'error'
    case 'declined':
      return 'denied'
    case 'inProgress':
      return 'running'
    default:
      return completed ? 'ok' : 'running'
  }
}

/** A withdrawn request (null) cancels: Codex then stops the turn's pending action. */
function v2Decision(answer: ChatAnswer | null): CodexApprovalDecision {
  if (!answer || answer.kind !== 'permission') return 'cancel'
  return answer.decision === 'allow' ? 'accept' : answer.decision === 'allow_always' ? 'acceptForSession' : 'decline'
}

function v1Decision(answer: ChatAnswer | null): CodexReviewDecision {
  if (!answer || answer.kind !== 'permission') return 'abort'
  return answer.decision === 'allow' ? 'approved' : answer.decision === 'allow_always' ? 'approved_for_session' : 'denied'
}

function codexUsage(u: CodexTokenUsage | undefined): TurnUsage {
  const last = u?.last ?? {}
  const out: TurnUsage = {}
  if (typeof last.inputTokens === 'number') out.inputTokens = last.inputTokens
  if (typeof last.outputTokens === 'number') out.outputTokens = last.outputTokens
  if (typeof last.cachedInputTokens === 'number') out.cacheReadTokens = last.cachedInputTokens
  if (typeof last.cacheWriteInputTokens === 'number') out.cacheWriteTokens = last.cacheWriteInputTokens
  if (typeof last.totalTokens === 'number') out.contextTokens = last.totalTokens
  if (typeof u?.modelContextWindow === 'number') out.contextWindow = u.modelContextWindow
  return out
}

function mcpResultText(content: unknown[] | undefined): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts = content
    .map((c) => (c && typeof c === 'object' && typeof (c as any).text === 'string' ? (c as any).text : null))
    .filter((t): t is string => t !== null)
  return parts.length ? parts.join('\n') : undefined
}

