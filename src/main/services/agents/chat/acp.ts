/**
 * Chat driver for any agent that speaks the Agent Client Protocol (ACP):
 * JSON-RPC 2.0 over the agent's stdio, the agent as our child process. One
 * code path covers Gemini CLI, Copilot CLI, Cursor, OpenCode, Goose, Qwen,
 * Kiro and the rest of the registry. Protocol notes and the event mapping:
 * docs/research/claude-ui/multi-agent-protocols.md §1 and §5.
 *
 * We advertise fs read/write (served from Node fs, confined to the session's
 * folders) and no terminal, so agents run shell commands themselves and report
 * them as tool calls. Sign-in stays the agent's own: if a session needs auth we
 * say so and the user logs in from a terminal tab.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type {
  ChatAnswer,
  ChatCapabilities,
  ChatEvent,
  ChatInput,
  ChatModelOption,
  PermissionMode,
  SlashCommand,
  ToolEdit,
  ToolKind,
  TurnItem,
  TurnUsage
} from '@shared/chat'
import type { AgentDriver, ChatMcpServer, ChatStartOptions } from './driver'
import {
  JsonRpcPeer,
  RPC_INVALID_PARAMS,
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

/** How to launch an ACP agent: its CLI and the args that put it in ACP mode. */
export interface AcpAgentCommand {
  command: string
  args?: string[]
  /** Shown in messages ("Gemini needs you to sign in"). Defaults to the command. */
  label?: string
}

/**
 * Launch commands for agents with native ACP, from each vendor's docs and
 * Orca's launch registry (src/main/acp/launch/acp-launch-registry.ts).
 * Keyed by the provider id a profile would use.
 */
export const ACP_AGENT_COMMANDS: Record<string, AcpAgentCommand> = {
  gemini: { command: 'gemini', args: ['--acp'], label: 'Gemini CLI' },
  copilot: { command: 'copilot', args: ['--acp'], label: 'Copilot CLI' },
  cursor: { command: 'cursor-agent', args: ['acp'], label: 'Cursor' },
  opencode: { command: 'opencode', args: ['acp'], label: 'OpenCode' },
  goose: { command: 'goose', args: ['acp'], label: 'Goose' },
  qwen: { command: 'qwen', args: ['--acp'], label: 'Qwen Code' },
  kiro: { command: 'kiro-cli', args: ['acp'], label: 'Kiro' },
  kimi: { command: 'kimi', args: ['acp'], label: 'Kimi CLI' },
  auggie: { command: 'auggie', args: ['--acp'], label: 'Auggie' },
  cline: { command: 'cline', args: ['--acp'], label: 'Cline' },
  droid: { command: 'droid', args: ['exec', '--output-format', 'acp'], label: 'Droid' },
  antigravity: { command: 'agy', args: ['acp'], label: 'Antigravity' }
}

export interface AcpDriverDeps {
  spawn?: SpawnFn
  /** Turn an exec path (or the command name) into a spawnable command. */
  resolveLaunch?: (execPath: string | undefined, command: string) => Promise<CliLaunch>
  clientVersion?: string
  requestTimeoutMs?: number
  interruptTimeoutMs?: number
  stopTimeoutMs?: number
  fs?: {
    readFile: (path: string) => Promise<string>
    writeFile: (path: string, content: string) => Promise<void>
    mkdir: (path: string) => Promise<void>
  }
}

const ACP_PROTOCOL_VERSION = 1
/** ACP's "authentication required" error code. */
const ACP_AUTH_REQUIRED = -32000

const BASE_CAPABILITIES: ChatCapabilities = {
  streaming: true,
  images: false,
  permissions: true,
  planMode: false,
  interrupt: true,
  resume: false,
  setModel: false,
  setPermissionMode: false,
  slashCommands: true,
  // Each agent resumes from its own CLI flags, if at all; a generic driver can't promise it.
  terminalView: false,
  // Every ACP agent must accept stdio MCP servers in session/new.
  artifacts: true,
  publish: false
}

/** Mode ids agents use for each Orbital permission mode (claude-agent-acp, Cursor, Gemini, Copilot...). */
const MODE_ALIASES: Record<PermissionMode, string[]> = {
  default: ['default', 'agent', 'code', 'build', 'normal'],
  acceptEdits: ['acceptedits', 'accept_edits', 'accept-edits', 'autoedit', 'auto_edit', 'auto-edit'],
  plan: ['plan', 'planning', 'architect'],
  auto: ['auto'],
  bypassPermissions: ['bypasspermissions', 'bypass_permissions', 'bypass', 'yolo', 'full-access', 'full_access', 'fullaccess']
}

interface AcpMode {
  id: string
  name?: string
}

export function acpModeFor(mode: PermissionMode, modes: AcpMode[]): string | undefined {
  const aliases = MODE_ALIASES[mode]
  return (
    modes.find((m) => aliases.includes(m.id.toLowerCase()))?.id ??
    modes.find((m) => m.name && aliases.includes(m.name.toLowerCase().replace(/\s+/g, '-')))?.id
  )
}

export function permissionModeForAcp(modeId: string, modes: AcpMode[]): PermissionMode | undefined {
  for (const mode of Object.keys(MODE_ALIASES) as PermissionMode[]) {
    if (acpModeFor(mode, modes) === modeId) return mode
  }
  return undefined
}

/** ACP's MCP server shape: env and headers as name/value lists. HTTP only when the agent says so. */
export function acpMcpServers(
  servers: ChatMcpServer[] | undefined,
  http: boolean
): { servers: unknown[]; skipped: string[] } {
  const out: unknown[] = []
  const skipped: string[] = []
  const pairs = (r: Record<string, string> | undefined): { name: string; value: string }[] =>
    Object.entries(r ?? {}).map(([name, value]) => ({ name, value }))
  for (const s of servers ?? []) {
    if (s.type === 'http') {
      if (!http) {
        skipped.push(s.name)
        continue
      }
      out.push({ type: 'http', name: s.name, url: s.url, headers: pairs(s.headers) })
    } else {
      out.push({ name: s.name, command: s.command, args: s.args ?? [], env: pairs(s.env) })
    }
  }
  return { servers: out, skipped }
}

export function acpToolKind(kind: string | null | undefined, hasDiff: boolean): ToolKind {
  switch (kind) {
    case 'read':
      return 'read'
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit'
    case 'search':
      return 'search'
    case 'execute':
      return 'exec'
    case 'fetch':
      return 'fetch'
    default:
      return hasDiff ? 'edit' : 'other'
  }
}

type ToolItem = Extract<TurnItem, { kind: 'tool' }>

interface AcpToolCallFields {
  toolCallId: string
  title?: string | null
  name?: string | null
  kind?: string | null
  status?: string | null
  content?: AcpToolContent[] | null
  rawInput?: unknown
  rawOutput?: unknown
}

type AcpToolContent =
  | { type: 'content'; content?: { type?: string; text?: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }
  | { type: 'terminal'; terminalId: string }

interface PermissionOption {
  optionId: string
  name?: string
  kind?: string
}

interface TurnState {
  turnId: string
  interrupted: boolean
  ended: boolean
  usage?: TurnUsage
  done: Promise<void>
  resolveDone: () => void
}

interface OpenBlock {
  id: string
  kind: 'assistant' | 'thinking' | 'user'
  text: string
  messageId?: string
}

let instanceSeq = 0

export class AcpDriver implements AgentDriver {
  readonly kind = 'acp' as const
  readonly capabilities: ChatCapabilities = { ...BASE_CAPABILITIES }

  private readonly listeners = new Set<(e: ChatEvent) => void>()
  private readonly spawnFn: SpawnFn
  private readonly resolveLaunch: (execPath: string | undefined, command: string) => Promise<CliLaunch>
  private readonly fs: NonNullable<AcpDriverDeps['fs']>
  private readonly label: string
  private child: ChildProcessLike | null = null
  private peer: JsonRpcPeer | null = null
  private readonly stderr = new StderrTail()
  private opts: ChatStartOptions | null = null
  private roots: string[] = []
  private sessionId: string | null = null
  private modes: AcpMode[] = []
  private currentModeId: string | undefined
  private hasModels = false
  private slashCommands: SlashCommand[] = []
  private turn: TurnState | null = null
  private open: OpenBlock | null = null
  private contextUsage: TurnUsage = {}
  private readonly tools = new Map<string, ToolItem>()
  /** The agent's own tool kind per call, since updates may omit it. */
  private readonly toolKinds = new Map<string, string>()
  /** True while session/load replays history: user chunks then become items. */
  private loading = false
  private readonly pending = new Map<string, { rpcId: RpcId; settle: (answer: ChatAnswer | null) => void }>()
  private readonly idPrefix = `acp${++instanceSeq}`
  private seq = 0
  private stopping: Promise<void> | null = null
  private exited = false

  constructor(
    private readonly agent: AcpAgentCommand,
    private readonly deps: AcpDriverDeps = {}
  ) {
    this.spawnFn = deps.spawn ?? defaultSpawn
    this.resolveLaunch = deps.resolveLaunch ?? ((execPath, command) => resolveCliLaunch(execPath, command))
    this.fs = deps.fs ?? {
      readFile: (p) => readFile(p, 'utf8'),
      writeFile: (p, c) => writeFile(p, c, 'utf8'),
      mkdir: async (p) => {
        await mkdir(p, { recursive: true })
      }
    }
    this.label = agent.label ?? agent.command
  }

  on(listener: (e: ChatEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async start(opts: ChatStartOptions): Promise<void> {
    if (this.child) throw new Error('ACP session already started')
    this.opts = opts
    this.roots = [opts.cwd, ...(opts.addDirs ?? [])].map((p) => resolve(p))
    this.emit({
      t: 'session',
      info: { driver: this.kind, capabilities: this.capabilities, state: 'starting', cwd: opts.cwd }
    })
    try {
      const launch = await this.resolveLaunch(opts.execPath, this.agent.command)
      const args = [...launch.prefixArgs, ...(this.agent.args ?? [])]
      const child = this.spawnFn(launch.file, args, { cwd: opts.cwd, env: { ...opts.env, ...launch.env } })
      this.child = child
      const peer = new JsonRpcPeer({
        includeVersion: true,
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
      const init = await peer.request<Record<string, any>>(
        'initialize',
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
          clientInfo: { name: 'orbital', title: 'Orbital', version: this.deps.clientVersion ?? '0.0.0' }
        },
        timeout
      )
      const caps = (init?.agentCapabilities ?? {}) as Record<string, any>
      const canLoad = caps.loadSession === true
      const canResume = caps.sessionCapabilities?.resume != null
      this.capabilities.images = caps.promptCapabilities?.image === true
      this.capabilities.resume = canLoad || canResume

      const mcp = acpMcpServers(opts.mcpServers, caps.mcpCapabilities?.http === true)
      if (mcp.skipped.length) {
        const names = mcp.skipped.join(', ')
        this.notice('warn', `${this.label} can't use HTTP MCP servers, so it won't have: ${names}.`)
      }
      const base = {
        cwd: opts.cwd,
        mcpServers: mcp.servers,
        ...(opts.addDirs?.length && caps.sessionCapabilities?.additionalDirectories != null
          ? { additionalDirectories: opts.addDirs }
          : {})
      }

      let session: Record<string, any> | undefined
      const authMethods = Array.isArray(init?.authMethods) ? (init.authMethods as { name?: string }[]) : []
      const withAuthHint = async <T>(p: Promise<T>): Promise<T> => {
        try {
          return await p
        } catch (err) {
          if (err instanceof RpcError && err.code === ACP_AUTH_REQUIRED) {
            const methods = authMethods.map((m) => m.name).filter(Boolean).join(', ')
            throw new Error(
              `${this.label} needs you to sign in. Open it in a terminal tab and log in${methods ? ` (${methods})` : ''}, then try again.`
            )
          }
          throw err
        }
      }
      if (opts.session?.resume && (canLoad || canResume)) {
        try {
          if (canLoad) {
            // The agent replays the conversation as session/update notifications before it answers.
            this.loading = true
            session = await withAuthHint(peer.request('session/load', { ...base, sessionId: opts.session.id }, timeout))
          } else {
            session = await withAuthHint(peer.request('session/resume', { ...base, sessionId: opts.session.id }, timeout))
          }
          this.sessionId = opts.session.id
        } catch (err) {
          if (err instanceof Error && /sign in/.test(err.message)) throw err
          this.notice('warn', `Couldn't reopen the earlier ${this.label} conversation, so this is a new one.`)
        } finally {
          this.closeBlock()
          this.loading = false
        }
      } else if (opts.session?.resume) {
        this.notice('warn', `${this.label} can't reopen earlier conversations, so this is a new one.`)
      }
      if (!this.sessionId) {
        session = await withAuthHint(peer.request('session/new', base, timeout))
        if (typeof session?.sessionId !== 'string') throw new Error(`${this.label} did not return a session id`)
        this.sessionId = session.sessionId
      }

      const modes = session?.modes
      this.modes = Array.isArray(modes?.availableModes) ? modes.availableModes : []
      this.currentModeId = typeof modes?.currentModeId === 'string' ? modes.currentModeId : undefined
      this.capabilities.setPermissionMode = this.modes.length > 0
      this.capabilities.planMode = acpModeFor('plan', this.modes) !== undefined
      const models = session?.models
      const modelList: ChatModelOption[] = Array.isArray(models?.availableModels)
        ? models.availableModels.map((m: any) => ({
            id: String(m.modelId),
            label: String(m.name ?? m.modelId),
            ...(m.description ? { description: String(m.description) } : {})
          }))
        : []
      this.hasModels = modelList.length > 0
      this.capabilities.setModel = this.hasModels
      const model = typeof models?.currentModelId === 'string' ? models.currentModelId : undefined

      const agentInfo = init?.agentInfo as { version?: string } | undefined
      const current = this.currentModeId ? permissionModeForAcp(this.currentModeId, this.modes) : undefined
      this.emit({
        t: 'session',
        info: {
          state: 'ready',
          sessionId: this.sessionId!,
          capabilities: { ...this.capabilities },
          ...(current ? { permissionMode: current } : {}),
          permissionModes: (['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const).filter(
            (m) => acpModeFor(m, this.modes) !== undefined
          ),
          ...(modelList.length ? { models: modelList } : {}),
          ...(model ? { model } : {}),
          ...(agentInfo?.version ? { version: String(agentInfo.version) } : {})
        }
      })

      if (opts.permissionMode && opts.permissionMode !== current && this.modes.length) {
        await this.setPermissionMode(opts.permissionMode).catch((err: Error) =>
          this.notice('warn', `Couldn't switch ${this.label} to ${opts.permissionMode}: ${err.message}`)
        )
      }
      if (opts.model && opts.model !== model && this.hasModels) {
        await this.setModel(opts.model).catch((err: Error) =>
          this.notice('warn', `Couldn't switch ${this.label} to ${opts.model}: ${err.message}`)
        )
      }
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
    const sessionId = this.sessionId
    if (!peer || !sessionId || this.exited) throw new Error(`${this.label} session is not running`)
    if (this.turn) throw new Error('A turn is already running')
    const turn = this.beginTurn()
    this.emit({
      t: 'item',
      item: {
        id: this.nextId('user'),
        kind: 'user',
        text: input.text,
        ...(input.images?.length ? { images: input.images } : {}),
        createdAt: Date.now()
      }
    })
    this.emit({ t: 'turn', turnId: turn.turnId, state: 'running' })
    const prompt: unknown[] = []
    if (input.text) prompt.push({ type: 'text', text: input.text })
    if (input.images?.length) {
      if (this.capabilities.images) {
        for (const image of input.images) prompt.push({ type: 'image', mimeType: image.mediaType, data: image.data })
      } else {
        this.notice('warn', `${this.label} doesn't accept images, so they weren't sent.`)
      }
    }
    // session/prompt answers only when the turn ends, so don't hold send() on it.
    peer.request<Record<string, any>>('session/prompt', { sessionId, prompt }).then(
      (res) => this.onPromptDone(turn, res),
      (err: unknown) => {
        if (turn.ended) return
        const message = this.describeFailure(err)
        if (!turn.interrupted) this.notice('error', message)
        this.finishTurn(turn, 'error', message)
      }
    )
  }

  async interrupt(): Promise<void> {
    const turn = this.turn
    if (!turn || turn.ended) return
    turn.interrupted = true
    // The spec requires every pending permission request to be answered `cancelled` after session/cancel.
    this.peer?.notify('session/cancel', { sessionId: this.sessionId })
    this.withdrawRequests()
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

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const modeId = acpModeFor(mode, this.modes)
    if (!modeId) throw new Error(`${this.label} has no mode for ${mode}`)
    if (!this.peer || !this.sessionId) throw new Error(`${this.label} session is not running`)
    await this.peer.request('session/set_mode', { sessionId: this.sessionId, modeId })
    this.currentModeId = modeId
    this.emit({ t: 'session', info: { permissionMode: mode } })
  }

  async setModel(model: string): Promise<void> {
    if (!this.hasModels) throw new Error(`${this.label} doesn't offer a model choice`)
    if (!this.peer || !this.sessionId) throw new Error(`${this.label} session is not running`)
    await this.peer.request('session/set_model', { sessionId: this.sessionId, modelId: model })
    this.emit({ t: 'session', info: { model } })
  }

  async commands(): Promise<SlashCommand[]> {
    return this.slashCommands
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      const turn = this.turn
      if (turn && !turn.ended) {
        turn.interrupted = true
        this.peer?.notify('session/cancel', { sessionId: this.sessionId })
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

  private nextId(kind: string): string {
    return `${this.idPrefix}-${kind}-${++this.seq}`
  }

  private notice(level: 'info' | 'warn' | 'error', text: string): void {
    this.emit({ t: 'item', item: { id: this.nextId('notice'), kind: 'notice', level, text, createdAt: Date.now() } })
  }

  private describeFailure(err: unknown): string {
    const base = err instanceof Error ? err.message : String(err)
    const tail = this.stderr.value
    return tail && !base.includes(tail) ? `${base}\n${tail.split('\n').slice(-8).join('\n')}` : base
  }

  private async teardown(): Promise<void> {
    const child = this.child
    this.peer?.close(new Error(`${this.label} session stopped`))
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
    const turn: TurnState = { turnId: this.nextId('turn'), interrupted: false, ended: false, done, resolveDone }
    this.turn = turn
    return turn
  }

  private onPromptDone(turn: TurnState, res: Record<string, any> | undefined): void {
    if (turn.ended) return
    const stop = String(res?.stopReason ?? 'end_turn')
    const u = res?.usage as Record<string, unknown> | undefined
    if (u) {
      const usage: TurnUsage = { ...turn.usage }
      if (typeof u.inputTokens === 'number') usage.inputTokens = u.inputTokens
      if (typeof u.outputTokens === 'number') usage.outputTokens = u.outputTokens
      if (typeof u.cachedReadTokens === 'number') usage.cacheReadTokens = u.cachedReadTokens
      if (typeof u.cachedWriteTokens === 'number') usage.cacheWriteTokens = u.cachedWriteTokens
      turn.usage = usage
    }
    if (stop === 'refusal') this.notice('warn', `${this.label} declined to continue.`)
    if (stop === 'max_tokens') this.notice('warn', `${this.label} hit its output limit.`)
    if (stop === 'max_turn_requests') this.notice('warn', `${this.label} hit its step limit for one turn.`)
    this.finishTurn(turn, stop === 'cancelled' ? 'interrupted' : 'done')
  }

  private finishTurn(turn: TurnState, state: 'done' | 'interrupted' | 'error', error?: string): void {
    if (turn.ended) return
    turn.ended = true
    this.closeBlock()
    this.withdrawRequests()
    const final = turn.interrupted ? 'interrupted' : state
    const usage = { ...this.contextUsage, ...turn.usage }
    const hasUsage = Object.keys(usage).length > 0
    this.emit({
      t: 'turn',
      turnId: turn.turnId,
      state: final,
      ...(hasUsage ? { usage } : {}),
      ...(final === 'error' && error ? { error } : {})
    })
    if (hasUsage) this.emit({ t: 'session', info: { lastTurnUsage: usage } })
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
    const reason = err?.message ?? `${this.label} exited${code !== null ? ` with code ${code}` : ''}`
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
    if (this.sessionId) this.emit({ t: 'session', info: { state: code === 0 ? 'ended' : 'error' } })
  }

  /** Finish the text block that's streaming, emitting it whole. */
  private closeBlock(): void {
    const b = this.open
    if (!b) return
    this.open = null
    const item: TurnItem =
      b.kind === 'assistant'
        ? { id: b.id, kind: 'assistant', markdown: b.text, final: true }
        : b.kind === 'thinking'
          ? { id: b.id, kind: 'thinking', text: b.text, final: true }
          : { id: b.id, kind: 'user', text: b.text }
    this.emit({ t: 'item', item })
  }

  private onChunk(kind: OpenBlock['kind'], update: Record<string, any>): void {
    const content = update.content as Record<string, any> | undefined
    let text = ''
    if (content?.type === 'text' && typeof content.text === 'string') text = content.text
    else if (content?.type === 'resource_link' && typeof content.uri === 'string') {
      text = `[${content.name ?? content.uri}](${content.uri})`
    }
    if (!text) return
    const messageId = typeof update.messageId === 'string' ? update.messageId : undefined
    const open = this.open
    const continues = open && open.kind === kind && open.messageId === messageId
    if (!continues) {
      this.closeBlock()
      this.open = { id: messageId ? `${this.idPrefix}-${kind}-${messageId}` : this.nextId(kind), kind, text: '', messageId }
    }
    const block = this.open!
    block.text += text
    if (kind !== 'user') this.emit({ t: 'delta', itemId: block.id, kind, text })
  }

  private onNotification(method: string, raw: unknown): void {
    if (method !== 'session/update') return
    const p = (raw ?? {}) as Record<string, any>
    if (this.sessionId && p.sessionId && p.sessionId !== this.sessionId) return
    const update = (p.update ?? {}) as Record<string, any>
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.onChunk('assistant', update)
      case 'agent_thought_chunk':
        return this.onChunk('thinking', update)
      case 'user_message_chunk':
        // Only a session/load replay echoes user messages; live turns show ours.
        if (this.loading) this.onChunk('user', update)
        return
      case 'tool_call':
      case 'tool_call_update':
        this.closeBlock()
        if (typeof update.toolCallId === 'string') this.applyToolCall(update as AcpToolCallFields)
        return
      case 'plan': {
        this.closeBlock()
        if (!Array.isArray(update.entries)) return
        this.emit({
          t: 'item',
          item: {
            id: this.turn ? `${this.turn.turnId}-plan` : `${this.idPrefix}-plan`,
            kind: 'plan',
            entries: update.entries.map((e: Record<string, unknown>) => ({
              text: String(e.content ?? ''),
              status: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'active' : 'pending'
            }))
          }
        })
        return
      }
      case 'available_commands_update':
        if (!Array.isArray(update.availableCommands)) return
        this.slashCommands = update.availableCommands.map((c: Record<string, any>) => ({
          name: String(c.name),
          ...(c.description ? { description: String(c.description) } : {}),
          ...(c.input?.hint ? { argumentHint: String(c.input.hint) } : {})
        }))
        this.emit({ t: 'session', info: { commands: this.slashCommands } })
        return
      case 'current_mode_update': {
        if (typeof update.currentModeId !== 'string') return
        this.currentModeId = update.currentModeId
        const mode = permissionModeForAcp(update.currentModeId, this.modes)
        if (mode) this.emit({ t: 'session', info: { permissionMode: mode } })
        return
      }
      case 'usage_update': {
        const usage: TurnUsage = {}
        if (typeof update.used === 'number') usage.contextTokens = update.used
        if (typeof update.size === 'number') usage.contextWindow = update.size
        if (update.cost && update.cost.currency === 'USD' && typeof update.cost.amount === 'number') {
          usage.costUsd = update.cost.amount
        }
        this.contextUsage = { ...this.contextUsage, ...usage }
        return
      }
      default:
        return
    }
  }

  private applyToolCall(u: AcpToolCallFields): ToolItem {
    const prev = this.tools.get(u.toolCallId)
    let output = prev?.output
    let edit = prev?.edit
    if (Array.isArray(u.content)) {
      const texts: string[] = []
      edit = undefined
      for (const c of u.content) {
        if (c.type === 'diff' && !edit) edit = diffToEdit(c)
        else if (c.type === 'content' && typeof c.content?.text === 'string') texts.push(c.content.text)
      }
      output = texts.length ? { text: texts.join('\n') } : undefined
    }
    if (u.rawOutput !== undefined && !output?.text) {
      const text = typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput, null, 2)
      if (text) output = { text }
    }
    const status = u.status ? acpToolStatus(u.status) : (prev?.status ?? 'pending')
    if (output && status === 'error') output = { ...output, isError: true }
    const rawKind = u.kind ?? this.toolKinds.get(u.toolCallId)
    if (rawKind) this.toolKinds.set(u.toolCallId, rawKind)
    const item: ToolItem = {
      id: u.toolCallId,
      kind: 'tool',
      tool: u.name ?? prev?.tool ?? rawKind ?? 'tool',
      toolKind: acpToolKind(rawKind, !!edit),
      status,
      title: u.title ?? prev?.title,
      input: u.rawInput !== undefined ? u.rawInput : (prev?.input ?? {}),
      ...(output ? { output } : {}),
      ...(edit ? { edit } : {}),
      createdAt: prev?.createdAt ?? Date.now()
    }
    this.tools.set(item.id, item)
    this.emit({ t: 'item', item })
    return item
  }

  private onRequest(method: string, raw: unknown, rpcId: RpcId): Promise<unknown> {
    const p = (raw ?? {}) as Record<string, any>
    switch (method) {
      case 'session/request_permission':
        return this.askPermission(p, rpcId)
      case 'fs/read_text_file':
        return this.readTextFile(p)
      case 'fs/write_text_file':
        return this.writeTextFile(p)
      default:
        return Promise.reject(new RpcError(RPC_METHOD_NOT_FOUND, `Orbital doesn't handle ${method}`))
    }
  }

  private askPermission(p: Record<string, any>, rpcId: RpcId): Promise<unknown> {
    const options = (Array.isArray(p.options) ? p.options : []) as PermissionOption[]
    const call = p.toolCall as AcpToolCallFields | undefined
    this.closeBlock()
    const tool = call?.toolCallId ? this.applyToolCall(call) : undefined
    const id = `${this.idPrefix}-permission-${rpcId}`
    const pick = (...kinds: string[]): string | undefined => {
      for (const kind of kinds) {
        const hit = options.find((o) => o.kind === kind)
        if (hit) return hit.optionId
      }
      return undefined
    }
    return new Promise((resolvePromise) => {
      this.pending.set(id, {
        rpcId,
        settle: (answer) => {
          let optionId: string | undefined
          if (answer?.kind === 'permission') {
            optionId =
              answer.decision === 'allow'
                ? pick('allow_once', 'allow_always')
                : answer.decision === 'allow_always'
                  ? pick('allow_always', 'allow_once')
                  : pick('reject_once', 'reject_always')
          }
          resolvePromise({ outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } })
        }
      })
      this.emit({
        t: 'request',
        req: {
          kind: 'permission',
          id,
          tool: tool?.tool ?? 'tool',
          ...(call?.toolCallId ? { toolUseId: call.toolCallId } : {}),
          input: tool?.input ?? {},
          ...(tool?.title ? { title: tool.title } : {}),
          canAlwaysAllow: options.some((o) => o.kind === 'allow_always')
        }
      })
    })
  }

  /** Agents may only touch files inside the session's folders. */
  private confine(path: unknown): string {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new RpcError(RPC_INVALID_PARAMS, 'path must be absolute')
    const target = resolve(path)
    const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s)
    const inside = this.roots.some((root) => {
      const rel = relative(fold(root), fold(target))
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
    if (!inside) throw new RpcError(RPC_INVALID_PARAMS, `${path} is outside the session's folders`)
    return target
  }

  private async readTextFile(p: Record<string, any>): Promise<unknown> {
    const path = this.confine(p.path)
    let content: string
    try {
      content = await this.fs.readFile(path)
    } catch (err) {
      throw new RpcError(-32002, err instanceof Error ? err.message : String(err))
    }
    const line = typeof p.line === 'number' && p.line > 0 ? p.line : undefined
    const limit = typeof p.limit === 'number' && p.limit >= 0 ? p.limit : undefined
    if (line !== undefined || limit !== undefined) {
      const lines = content.split('\n')
      const from = (line ?? 1) - 1
      content = lines.slice(from, limit !== undefined ? from + limit : undefined).join('\n')
    }
    return { content }
  }

  private async writeTextFile(p: Record<string, any>): Promise<unknown> {
    const path = this.confine(p.path)
    if (typeof p.content !== 'string') throw new RpcError(RPC_INVALID_PARAMS, 'content must be a string')
    await this.fs.mkdir(dirname(path))
    await this.fs.writeFile(path, p.content)
    return {}
  }
}

function acpToolStatus(status: string): ToolItem['status'] {
  switch (status) {
    case 'in_progress':
      return 'running'
    case 'completed':
      return 'ok'
    case 'failed':
      return 'error'
    default:
      return 'pending'
  }
}

function diffToEdit(d: { path: string; oldText?: string | null; newText: string }): ToolEdit {
  const created = d.oldText === null || d.oldText === undefined
  return { path: d.path, edits: [{ old: d.oldText ?? '', new: d.newText }], ...(created ? { created: true } : {}) }
}
