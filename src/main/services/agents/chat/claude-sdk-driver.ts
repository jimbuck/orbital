/**
 * ClaudeSdkDriver: one chat tab's Claude Code session, run through the Agent
 * SDK and translated into the normalized ChatEvent stream (@shared/chat).
 *
 * One long-lived `query()` per session, fed by a streaming-input queue: every
 * `send` pushes a user message onto it, so the CLI process (and its MCP
 * servers, hooks and caches) stays up between turns, the way the terminal does.
 *
 * Mapping rules (see docs/research/claude-ui/spike-phase0.md for the shapes):
 *  - stream_event text/thinking deltas → `delta`; the completed `assistant`
 *    block → the whole item (final). Items are keyed `<message id>:<block index>`
 *    so the deltas and the completed block land on the same id.
 *  - tool_use → a `tool` item keyed by the tool_use id; its tool_result (a later
 *    `user` message) re-emits that item with the status and output.
 *  - TodoWrite and the Task* list tools → a `plan` item instead of a tool card.
 *  - `result` → the turn's end. An interrupted turn still reports success, so
 *    the driver remembers that it interrupted.
 *  - canUseTool → permission / question / plan-approval requests, answered by
 *    respond().
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative } from 'node:path'
import type {
  CanUseTool,
  HookCallbackMatcher,
  Options,
  PermissionResult,
  PermissionUpdate,
  SDKMessage,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import type {
  ChatAnswer,
  ChatCapabilities,
  ChatEvent,
  ChatImage,
  ChatInput,
  ChatRequest,
  ChatSessionInfo,
  EffortLevel,
  PermissionMode,
  SlashCommand,
  ToolEdit,
  ToolKind,
  ToolOutput,
  TurnItem,
  TurnState,
  TurnUsage
} from '@shared/chat'
import { isEffortLevel } from '@shared/chat'
import { logger } from '../../logger'
import { agentTextOf, userItemsFor, type AgentDriver, type ChatMcpServer, type ChatStartOptions } from './driver'
import type { LoopJob, LoopSignal } from './loops'
import {
  buildChatOptions,
  claudeSdkVersion,
  isSafeCliValue,
  loadClaudeSdk,
  mcpDeliveryFor,
  resolveClaudeLaunch,
  type ClaudeLaunch
} from './claude-sdk'

type ToolItem = Extract<TurnItem, { kind: 'tool' }>
type PlanEntry = Extract<TurnItem, { kind: 'plan' }>['entries'][number]
type Json = Record<string, unknown>

/** The parts of the SDK's Query the driver uses. A fake implements these in tests. */
export interface QueryHandle extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>
  setModel?(model?: string): Promise<void>
  applyFlagSettings?(settings: { effortLevel?: EffortLevel | null }): Promise<void>
  setPermissionMode?(mode: NonNullable<Options['permissionMode']>): Promise<{ mode?: string } | undefined | void>
  supportedCommands?(): Promise<{ name: string; description?: string; argumentHint?: string }[]>
  initializationResult?(): Promise<{
    commands?: { name: string; description?: string; argumentHint?: string }[]
    models?: { value: string; displayName?: string; description?: string; supportsEffort?: boolean; supportedEffortLevels?: string[] }[]
  }>
  close(): void
}

export type QueryFn = (args: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => QueryHandle

export interface ClaudeSdkDriverDeps {
  query?: QueryFn
  resolveLaunch?: (execPath: string | undefined) => Promise<ClaudeLaunch>
  newId?: () => string
  now?: () => number
  /** How long interrupt() and stop() wait for the CLI before giving up on it. */
  settleMs?: number
}

/** Longest tool output kept on an item (the full text lives in the transcript). */
export const MAX_TOOL_OUTPUT = 20_000
const STDERR_KEEP = 4_000
/** Sends remembered for telling them from loop firings (see ownPrompts). */
const OWN_PROMPTS_KEPT = 20
const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']
/**
 * What the picker offers. Skipping permissions outright is left out: auto
 * covers "stop asking me" with a classifier still in the loop, and bypass
 * would need allowDangerouslySkipPermissions on every query.
 */
const PICKER_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto']
/**
 * Orbital's own MCP tools that never prompt: showing the user something (a
 * wizard included: it writes nothing until the user completes a step), and
 * the delegation tools that only read or report. `delegate`, `stop_agent` and
 * `remove_worktree` start and stop agents or delete checkouts, so they go
 * through the session's mode like any tool.
 */
const AUTO_ALLOW_TOOLS = new Set([
  'mcp__orbital__show_artifact',
  'mcp__orbital__open_file',
  'mcp__orbital__open_wizard',
  'mcp__orbital__wizard_status',
  'mcp__orbital__report',
  'mcp__orbital__list_agents',
  'mcp__orbital__agent_status'
])
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate'])
const TASKS_PLAN_ID = 'plan:tasks'
const LOST_SESSION = /no conversation found/i
const QUERY_CLOSED = /query closed before response received/i

/** A push-driven AsyncIterable: the SDK's streaming input. */
export class InputQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = []
  private waiter: ((r: IteratorResult<T>) => void) | null = null
  private ended = false

  push(item: T): void {
    if (this.ended) return
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w({ value: item, done: false })
    } else this.items.push(item)
  }

  end(): void {
    this.ended = true
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w({ value: undefined as never, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift() as T, done: false })
        if (this.ended) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((resolve) => (this.waiter = resolve))
      },
      return: () => {
        this.end()
        return Promise.resolve({ value: undefined as never, done: true })
      }
    }
  }
}

/* ---- pure mapping helpers (exported for tests) ---------------------------- */

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export function claudeToolKind(name: string): ToolKind {
  if (name.startsWith('mcp__')) return 'mcp'
  switch (name) {
    case 'Read':
    case 'NotebookRead':
      return 'read'
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'edit'
    case 'Bash':
    case 'PowerShell':
    case 'BashOutput':
    case 'KillShell':
    case 'Monitor':
      return 'exec'
    case 'Glob':
    case 'Grep':
    case 'LS':
    case 'ToolSearch':
      return 'search'
    case 'WebFetch':
    case 'WebSearch':
      return 'fetch'
    case 'Task':
    case 'Agent':
      return 'task'
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
      return 'todo'
    default:
      return 'other'
  }
}

function oneLine(text: string, max = 120): string {
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? ''
  const t = first.trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

function shortPath(p: string, cwd: string | undefined): string {
  if (!cwd || !isAbsolute(p)) return p
  const rel = relative(cwd, p)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : p
}

/** The one-line summary a collapsed tool card shows. */
export function claudeToolTitle(name: string, input: unknown, cwd?: string): string | undefined {
  if (!isObj(input)) return undefined
  const path = str(input.file_path) ?? str(input.notebook_path)
  if (path) return shortPath(path, cwd)
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return oneLine(str(input.description) ?? str(input.command) ?? '') || undefined
    case 'Glob':
    case 'Grep': {
      const pattern = str(input.pattern)
      const where = str(input.path)
      return pattern ? (where ? `${pattern} in ${shortPath(where, cwd)}` : pattern) : undefined
    }
    case 'WebFetch':
      return str(input.url)
    case 'WebSearch':
      return str(input.query)
    case 'Task':
    case 'Agent':
      return str(input.description)
    case 'Skill':
      return str(input.skill) ?? str(input.command)
    default:
      // The card already labels an MCP call "server / tool", so the summary is
      // what the call is about, when its input names that.
      if (name.startsWith('mcp__')) return oneLine(str(input.title) ?? str(input.name) ?? '') || undefined
      return undefined
  }
}

/** The file change an Edit / MultiEdit / Write call makes. */
export function claudeToolEdit(name: string, input: unknown): ToolEdit | undefined {
  if (!isObj(input)) return undefined
  const path = str(input.file_path)
  if (!path) return undefined
  if (name === 'Edit') {
    return { path, edits: [{ old: str(input.old_string) ?? '', new: str(input.new_string) ?? '' }] }
  }
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    return {
      path,
      edits: input.edits.filter(isObj).map((e) => ({ old: str(e.old_string) ?? '', new: str(e.new_string) ?? '' }))
    }
  }
  if (name === 'Write') return { path, edits: [{ old: '', new: str(input.content) ?? '' }] }
  return undefined
}

const TODO_STATUS: Record<string, PlanEntry['status']> = {
  pending: 'pending',
  in_progress: 'active',
  completed: 'done'
}

/** TodoWrite's list as plan entries. */
export function todosToEntries(input: unknown): PlanEntry[] {
  if (!isObj(input) || !Array.isArray(input.todos)) return []
  return input.todos.filter(isObj).map((t) => ({
    text: str(t.content) ?? '',
    status: TODO_STATUS[str(t.status) ?? ''] ?? 'pending'
  }))
}

/** A tool_result's content as ToolOutput: text joined, images kept. */
export function toolResultOutput(content: unknown, isError: boolean): ToolOutput {
  const out: ToolOutput = {}
  const texts: string[] = []
  const images: ChatImage[] = []
  if (typeof content === 'string') texts.push(content)
  else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isObj(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
      else if (block.type === 'image' && isObj(block.source) && block.source.type === 'base64') {
        const data = str(block.source.data)
        if (data) images.push({ mediaType: str(block.source.media_type) ?? 'image/png', data })
      }
    }
  }
  const text = texts.join('\n')
  if (text) out.text = text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n…` : text
  if (images.length) out.images = images
  if (isError) out.isError = true
  return out
}

export interface ErrorFacts {
  /** The assistant message's `error` field, e.g. 'authentication_failed'. */
  assistantError?: string
  apiStatus?: number | null
  errors?: string[]
  stderr?: string
  /** Last four of the API key in use, when there is one. */
  apiKeyLast4?: string
}

/** Sort a failure by what the user has to do about it (the integration guide's buckets). */
export function bucketError(f: ErrorFacts): string {
  const text = [...(f.errors ?? []), f.stderr ?? ''].join('\n')
  const status = f.apiStatus ?? undefined
  const kind = f.assistantError
  if (
    kind === 'authentication_failed' ||
    kind === 'oauth_org_not_allowed' ||
    status === 401 ||
    /not logged in|please run \/login|invalid api key|authentication/i.test(text)
  ) {
    return f.apiKeyLast4
      ? `The API key ending ${f.apiKeyLast4} was not accepted. Check it in Settings → Agent.`
      : 'Claude Code is not signed in. Run `claude` and `/login` in a terminal, or set an API key in Settings → Agent.'
  }
  if (kind === 'billing_error' || kind === 'account_on_hold' || /credit balance|billing/i.test(text)) {
    return 'The account has a billing problem. Check it on the Claude Console or your plan, then retry.'
  }
  if (kind === 'rate_limit' || kind === 'overloaded' || status === 429 || status === 529 || /usage limit|rate limit|overloaded/i.test(text)) {
    return 'Rate limited or overloaded. Wait a moment, then retry.'
  }
  if (/timed? ?out|ETIMEDOUT/i.test(text)) return 'The request timed out. Retry.'
  if (kind === 'model_not_found') return 'That model is not available on this account. Pick another model.'
  const excerpt = text.trim().slice(-300)
  return excerpt ? `Claude Code failed: ${excerpt}` : 'Claude Code failed.'
}

/** The SDK's result usage as TurnUsage. */
export function resultUsage(m: Json): TurnUsage {
  const usage = isObj(m.usage) ? m.usage : {}
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const out: TurnUsage = {
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    cacheWriteTokens: num(usage.cache_creation_input_tokens),
    costUsd: num(m.total_cost_usd),
    durationMs: num(m.duration_ms)
  }
  // The last API call's input is what the context holds now.
  const iterations = Array.isArray(usage.iterations) ? usage.iterations.filter(isObj) : []
  const last = iterations.at(-1)
  if (last) {
    out.contextTokens =
      (num(last.input_tokens) ?? 0) +
      (num(last.cache_read_input_tokens) ?? 0) +
      (num(last.cache_creation_input_tokens) ?? 0) +
      (num(last.output_tokens) ?? 0)
  }
  // A turn that wrote any 1-hour cache is on it (subagents and helpers may
  // still write 5-minute entries beside the main conversation's).
  const created = isObj(usage.cache_creation) ? usage.cache_creation : {}
  if ((num(created.ephemeral_1h_input_tokens) ?? 0) > 0) out.cacheTtl = '1h'
  else if ((num(created.ephemeral_5m_input_tokens) ?? 0) > 0) out.cacheTtl = '5m'
  if (isObj(m.modelUsage)) {
    const windows = Object.values(m.modelUsage)
      .filter(isObj)
      .map((u) => num(u.contextWindow))
      .filter((n): n is number => n !== undefined)
    if (windows.length) out.contextWindow = Math.max(...windows)
  }
  for (const k of Object.keys(out) as (keyof TurnUsage)[]) if (out[k] === undefined) delete out[k]
  return out
}

const finiteNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined)

/** A scheduled job as CronList or the Stop hook's `session_crons` lists it. */
export function loopJobOf(j: Json): LoopJob | null {
  const id = str(j.id)
  const cron = str(j.schedule) ?? str(j.cron)
  const prompt = str(j.prompt)
  if (!id || !cron || prompt === undefined) return null
  const nextRunAt = finiteNum(j.next_fire_at ?? j.nextFireAt)
  const label = str(j.humanSchedule)
  return {
    id,
    cron,
    prompt,
    recurring: j.recurring !== false,
    ...(j.durable === true ? { durable: true } : {}),
    ...(label ? { label } : {}),
    ...(nextRunAt !== undefined ? { nextRunAt } : {})
  }
}

/** What a finished call of a scheduling tool says about the session's loops. */
export function loopSignalFromTool(tool: string, input: unknown, result: unknown, now: number): LoopSignal | null {
  const i = isObj(input) ? input : {}
  const r = isObj(result) ? result : {}
  switch (tool) {
    case 'CronCreate': {
      const id = str(r.id)
      const cron = str(i.cron)
      const prompt = str(i.prompt)
      if (!id || !cron || prompt === undefined) return null
      const maxAge = finiteNum(r.maxAgeMs)
      const nextRunAt = finiteNum(r.nextFireAt)
      const label = str(r.humanSchedule)
      const recurring = typeof r.recurring === 'boolean' ? r.recurring : i.recurring !== false
      return {
        t: 'created',
        id,
        cron,
        prompt,
        recurring,
        ...(r.durable === true ? { durable: true } : {}),
        ...(label ? { label } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(recurring && maxAge ? { expiresAt: now + maxAge } : {})
      }
    }
    case 'CronDelete': {
      const id = str(r.id) ?? str(i.id)
      return id ? { t: 'deleted', id } : null
    }
    case 'CronList': {
      const jobs = Array.isArray(r.jobs) ? r.jobs.filter(isObj).map(loopJobOf) : []
      return { t: 'jobs', complete: false, jobs: jobs.filter((j): j is LoopJob => !!j) }
    }
    case 'ScheduleWakeup': {
      const prompt = str(i.prompt) ?? ''
      if (i.stop === true || r.stopped === true) return { t: 'wakeup', prompt, stopped: true }
      if (!prompt) return null
      const reason = str(i.reason)
      const nextRunAt = finiteNum(r.scheduledFor)
      return {
        t: 'wakeup',
        prompt,
        ...(reason ? { reason } : {}),
        ...(typeof i.noop === 'boolean' ? { noop: i.noop } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt } : {})
      }
    }
    default:
      return null
  }
}

function toSdkMcp(servers: ChatMcpServer[] | undefined): Options['mcpServers'] {
  const out: NonNullable<Options['mcpServers']> = {}
  for (const s of servers ?? []) {
    out[s.name] =
      s.type === 'http'
        ? { type: 'http', url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
        : { type: 'stdio', command: s.command, ...(s.args ? { args: s.args } : {}), ...(s.env ? { env: s.env } : {}) }
  }
  return out
}

const isPermissionMode = (v: unknown): v is PermissionMode => PERMISSION_MODES.includes(v as PermissionMode)

/* ---- the driver ----------------------------------------------------------- */

interface PendingRequest {
  req: ChatRequest
  toolName: string
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  resolve: (r: PermissionResult) => void
}

interface StreamBlock {
  index: number
  type: string
  itemId: string
  consumed: boolean
}

export class ClaudeSdkDriver implements AgentDriver {
  readonly kind = 'claude-sdk' as const
  capabilities: ChatCapabilities = {
    streaming: true,
    images: true,
    permissions: true,
    planMode: true,
    interrupt: true,
    resume: true,
    setModel: true,
    setEffort: true,
    setPermissionMode: true,
    slashCommands: true,
    terminalView: true,
    artifacts: false,
    publish: false,
    fork: true
  }

  private readonly deps: Required<ClaudeSdkDriverDeps>
  private readonly listeners = new Set<(e: ChatEvent) => void>()
  private opts: ChatStartOptions | null = null
  private launch: ClaudeLaunch | null = null
  private query: QueryHandle | null = null
  private queue: InputQueue<SDKUserMessage> | null = null
  /** Bumped per query, so a superseded query's late messages are ignored. */
  private generation = 0
  private loop: Promise<void> | null = null
  private stopping = false
  private stopped = false
  private sessionId: string | undefined
  /** The CLI has written this session (init or a result seen), so a restart resumes it. */
  private materialized = false
  /** Inputs sent to the current query, replayed if its session turns out to be lost. */
  private sentThisQuery: SDKUserMessage[] = []
  private recoveredLostSession = false
  private turn: { id: string; interrupted: boolean; assistantError?: string } | null = null
  private turnWaiters: (() => void)[] = []
  private readonly pending = new Map<string, PendingRequest>()
  private readonly tools = new Map<string, ToolItem>()
  private readonly deniedTools = new Set<string>()
  private readonly planToolIds = new Set<string>()
  private readonly streamBlocks = new Map<string, StreamBlock[]>()
  private readonly fallbackCounter = new Map<string, number>()
  private readonly tasks = new Map<string, PlanEntry & { order: number }>()
  /** TaskCreate tool_use id → its input, until the result names the task id. */
  private readonly taskCreates = new Map<string, Json>()
  private stderr = ''
  private hasRichCommands = false
  /** The conversation was compacted since the last result: how many tokens it kept, when said. */
  private compaction: { postTokens?: number } | null = null
  /**
   * The text of recent sends, so the UserPromptSubmit hook can tell a prompt
   * Orbital sent from one the session ran by itself (a loop firing).
   */
  private ownPrompts: string[] = []

  constructor(deps: ClaudeSdkDriverDeps = {}) {
    this.deps = {
      query: deps.query ?? defaultQuery,
      resolveLaunch: deps.resolveLaunch ?? ((p) => resolveClaudeLaunch(p)),
      newId: deps.newId ?? randomUUID,
      now: deps.now ?? Date.now,
      settleMs: deps.settleMs ?? 8_000
    }
  }

  on(listener: (e: ChatEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async start(opts: ChatStartOptions): Promise<void> {
    if (this.opts) throw new Error('driver already started')
    this.opts = opts
    this.sessionId = opts.session?.id
    this.materialized = !!opts.session?.resume
    this.capabilities = { ...this.capabilities, artifacts: !!opts.mcpServers?.some((s) => s.name === 'orbital') }
    this.emit({
      t: 'session',
      info: { state: 'starting', capabilities: this.capabilities, cwd: opts.cwd, sessionId: this.sessionId, permissionModes: PICKER_MODES }
    })
    try {
      this.launch = await this.deps.resolveLaunch(opts.execPath)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.emit({ t: 'item', item: this.notice('error', message) })
      this.emit({ t: 'session', info: { state: 'error' } })
      throw err
    }
    this.openQuery()
  }

  async send(input: ChatInput): Promise<void> {
    if (!this.opts) throw new Error('driver not started')
    if (this.stopped || this.stopping) throw new Error('the chat session has ended')
    if (!this.query) this.openQuery()
    const content: Json[] = []
    const text = agentTextOf(input)
    if (text) content.push({ type: 'text', text })
    for (const img of input.images ?? []) {
      content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })
    }
    // Our own uuid: the CLI writes the message under it, which is where a
    // rewind finds it in the transcript.
    const uuid = this.deps.newId()
    const msg = {
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      uuid
    } as unknown as SDKUserMessage
    for (const item of userItemsFor(input, () => `user:${this.deps.newId()}`, this.deps.now(), uuid)) this.emit({ t: 'item', item })
    if (text.trim()) this.ownPrompts = [...this.ownPrompts, text.trim()].slice(-OWN_PROMPTS_KEPT)
    this.ensureTurn()
    this.sentThisQuery.push(msg)
    this.queue?.push(msg)
  }

  async interrupt(): Promise<void> {
    const turn = this.turn
    if (!turn || !this.query) return
    turn.interrupted = true
    this.withdrawRequests(true)
    const ended = this.waitTurnEnd()
    try {
      await this.query.interrupt()
    } catch (err) {
      // The query may finish on its own before the interrupt is answered.
      if (!QUERY_CLOSED.test(String(err))) logger.warn('chat: interrupt failed', { error: String(err) })
    }
    if (!(await this.settle(ended)) && this.turn === turn) this.endTurn('interrupted')
  }

  async respond(requestId: string, answer: ChatAnswer): Promise<void> {
    const p = this.pending.get(requestId)
    if (!p) return
    if (p.req.kind !== answer.kind) throw new Error(`answer kind ${answer.kind} does not match request ${p.req.kind}`)
    this.pending.delete(requestId)
    const result = this.toPermissionResult(p, answer)
    const toolId = p.req.kind === 'permission' ? p.req.toolUseId : undefined
    if (toolId) {
      if (result.behavior === 'deny') this.deniedTools.add(toolId)
      this.updateTool(toolId, { status: result.behavior === 'deny' ? 'denied' : 'running' })
    }
    p.resolve(result)
    this.emit({ t: 'request-done', id: requestId })
  }

  async setModel(model: string): Promise<void> {
    if (!isSafeCliValue(model)) throw new Error(`Invalid model name: ${model}`)
    if (this.opts) this.opts = { ...this.opts, model }
    await this.query?.setModel?.(model)
    this.emit({ t: 'session', info: { model } })
  }

  async setEffort(effort: EffortLevel | null): Promise<void> {
    if (effort !== null && !isEffortLevel(effort)) throw new Error(`Invalid effort level: ${String(effort)}`)
    if (this.opts) {
      const { effort: _dropped, ...rest } = this.opts
      this.opts = effort ? { ...rest, effort } : rest
    }
    // Null clears the flag-layer value, back to the model's default effort.
    await this.query?.applyFlagSettings?.({ effortLevel: effort })
    this.emit({ t: 'session', info: { effort: effort ?? undefined } })
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const before = this.opts?.permissionMode ?? 'default'
    let res: { mode?: string } | undefined | void
    try {
      res = await this.query?.setPermissionMode?.(mode)
    } catch (err) {
      // e.g. auto mode isn't available on this account or is disabled by settings.
      const why = err instanceof Error ? err.message : String(err)
      this.emit({ t: 'item', item: this.notice('warn', `Couldn't switch to ${mode}: ${why}`) })
      this.emit({ t: 'session', info: { permissionMode: before } })
      return
    }
    const now = res && isPermissionMode(res.mode) ? res.mode : mode
    if (this.opts) this.opts = { ...this.opts, permissionMode: now }
    this.emit({ t: 'session', info: { permissionMode: now } })
  }

  /** The mode changed outside setPermissionMode: show it, and keep it for a query reopened later. */
  private noteMode(mode: PermissionMode): void {
    if (this.opts) this.opts = { ...this.opts, permissionMode: mode }
    this.emit({ t: 'session', info: { permissionMode: mode } })
  }

  async commands(): Promise<SlashCommand[]> {
    const list = (await this.query?.supportedCommands?.()) ?? []
    return list.map((c) => ({ name: c.name, description: c.description || undefined, argumentHint: c.argumentHint || undefined }))
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopping = true
    this.withdrawRequests(true)
    const loop = this.loop
    this.closeQuery()
    if (loop) await this.settle(loop)
    if (this.turn) this.endTurn('interrupted')
    this.stopped = true
    this.emit({ t: 'session', info: { state: 'ended' } })
  }

  /* ---- query lifecycle ---------------------------------------------------- */

  private openQuery(): void {
    const opts = this.opts
    if (!opts || !this.launch) throw new Error('driver not started')
    const generation = ++this.generation
    const queue = new InputQueue<SDKUserMessage>()
    this.queue = queue
    this.sentThisQuery = []
    const resume = this.materialized && this.sessionId ? this.sessionId : undefined
    const options = buildChatOptions({
      launch: this.launch,
      // A fresh copy per query: the SDK mutates the env object it is given.
      env: { ...opts.env },
      cwd: opts.cwd,
      ...(resume ? { resume } : this.sessionId ? { sessionId: this.sessionId } : {}),
      appendSystemPrompt: opts.appendSystemPrompt,
      additionalDirectories: opts.addDirs,
      model: opts.model,
      effort: opts.effort,
      permissionMode: opts.permissionMode,
      canUseTool: this.canUseTool,
      mcpServers: toSdkMcp(opts.mcpServers),
      mcpServersDelivery: mcpDeliveryFor(opts.cliVersion, claudeSdkVersion()),
      stderr: (data) => {
        this.stderr = (this.stderr + data).slice(-STDERR_KEEP)
      },
      hooks: this.loopHooks(generation)
    })
    const q = this.deps.query({ prompt: queue, options })
    this.query = q
    this.loop = this.consume(q, generation)
    void this.loadInitialization(q, generation)
  }

  /**
   * The hooks that show the session's loops: UserPromptSubmit names each
   * prompt it runs (one Orbital didn't send is a loop firing), and Stop lists
   * every scheduled job after each turn. Neither changes what the session does.
   */
  private loopHooks(generation: number): Options['hooks'] | undefined {
    if (!this.opts?.onLoopSignal) return undefined
    const hook = (fn: (input: Json) => void): HookCallbackMatcher[] => [
      {
        hooks: [
          async (input) => {
            if (generation !== this.generation) return {}
            try {
              fn(input as unknown as Json)
            } catch (err) {
              logger.warn('chat: a loop hook failed', { error: String(err) })
            }
            return {}
          }
        ]
      }
    ]
    return {
      UserPromptSubmit: hook((input) => {
        const text = str(input.prompt)?.trim()
        if (!text) return
        const own = this.ownPrompts.indexOf(text)
        if (own >= 0) {
          this.ownPrompts.splice(own, 1)
          return
        }
        const source = str(input.source)
        this.loopSignal({ t: 'prompt', text, ...(source ? { source } : {}) })
      }),
      Stop: hook((input) => {
        if (!Array.isArray(input.session_crons)) return
        const jobs = input.session_crons.filter(isObj).map(loopJobOf)
        this.loopSignal({ t: 'jobs', complete: true, jobs: jobs.filter((j): j is LoopJob => !!j) })
      })
    }
  }

  private loopSignal(signal: LoopSignal): void {
    try {
      this.opts?.onLoopSignal?.(signal)
    } catch (err) {
      logger.warn('chat: the loop listener threw', { error: String(err) })
    }
  }

  private closeQuery(): void {
    this.generation++
    this.queue?.end()
    try {
      this.query?.close()
    } catch (err) {
      logger.warn('chat: closing the query failed', { error: String(err) })
    }
    this.query = null
    this.queue = null
  }

  /** Commands (with descriptions) and models, available before the first turn. */
  private async loadInitialization(q: QueryHandle, generation: number): Promise<void> {
    if (!q.initializationResult) return
    try {
      const init = await q.initializationResult()
      if (generation !== this.generation) return
      // The CLI's `init` message only comes with the first turn, so a session
      // started ahead of it would sit at "starting" with no permission mode.
      // Answering initialize means it is up.
      const info: Partial<ChatSessionInfo> = {
        state: 'ready',
        permissionMode: this.opts?.permissionMode ?? 'default',
        ...(this.opts?.model ? { model: this.opts.model } : {}),
        ...(this.opts?.effort ? { effort: this.opts.effort } : {})
      }
      if (init.commands?.length) {
        this.hasRichCommands = true
        info.commands = init.commands.map((c) => ({
          name: c.name,
          description: c.description || undefined,
          argumentHint: c.argumentHint || undefined
        }))
      }
      if (init.models?.length) {
        info.models = init.models.map((m) => {
          const efforts = m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []).filter(isEffortLevel)
          return {
            id: m.value,
            label: m.displayName || m.value,
            description: m.description || undefined,
            ...(efforts.length ? { efforts } : {})
          }
        })
      }
      if (Object.keys(info).length) this.emit({ t: 'session', info })
    } catch (err) {
      if (generation === this.generation) logger.info('chat: no initialization result', { error: String(err) })
    }
  }

  private async consume(q: QueryHandle, generation: number): Promise<void> {
    try {
      for await (const m of q) {
        if (generation !== this.generation) return
        try {
          this.handle(m)
        } catch (err) {
          logger.error('chat: mapping an SDK message failed', { type: (m as Json).type, error: String(err) })
        }
      }
      if (generation !== this.generation) return
      this.queryEnded()
    } catch (err) {
      if (generation !== this.generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (this.isLostSession(message)) return this.recoverLostSession()
      logger.error('chat: query failed', { error: message, stderr: this.stderr.slice(-500) })
      this.queryEnded(this.describeError({ errors: [message] }))
    }
  }

  /** The CLI went away on its own. The next send starts a new query that resumes the session. */
  private queryEnded(error?: string): void {
    this.query = null
    this.queue?.end()
    this.queue = null
    this.withdrawRequests(false)
    if (this.turn) {
      const message = error ?? this.describeError({})
      this.emit({ t: 'item', item: this.notice('error', message) })
      this.endTurn('error', message)
    }
    if (!this.stopping) this.emit({ t: 'session', info: { state: error ? 'error' : 'ended' } })
  }

  private isLostSession(text: string): boolean {
    return !this.recoveredLostSession && this.materialized && LOST_SESSION.test(`${text}\n${this.stderr}`)
  }

  /** Resume found nothing to resume: drop the id, start fresh, and replay what was sent. */
  private recoverLostSession(): void {
    this.recoveredLostSession = true
    const replay = this.sentThisQuery
    const lost = this.sessionId
    logger.info('chat: session to resume is gone, starting fresh', { session: lost })
    this.closeQuery()
    this.withdrawRequests(false)
    this.materialized = false
    this.sessionId = this.deps.newId()
    this.stderr = ''
    this.emit({ t: 'item', item: this.notice('info', 'The previous conversation could not be found, so this is a new one.') })
    this.emit({ t: 'session', info: { sessionId: this.sessionId } })
    this.openQuery()
    for (const msg of replay) {
      this.sentThisQuery.push(msg)
      this.queue?.push(msg)
    }
  }

  /* ---- message mapping ---------------------------------------------------- */

  private handle(m: SDKMessage): void {
    const msg = m as unknown as Json
    const parentId = str(msg.parent_tool_use_id) ?? undefined
    switch (msg.type) {
      case 'system':
        return this.handleSystem(msg)
      case 'stream_event':
        return this.handleStream(msg, parentId)
      case 'assistant':
        return this.handleAssistant(msg, parentId)
      case 'user':
        return this.handleUser(msg, parentId)
      case 'conversation_reset':
        // /clear: the CLI starts a new session (a fresh init with a new id
        // follows), so the thread starts over too.
        this.tools.clear()
        this.emit({ t: 'reset', items: [this.notice('info', 'Conversation cleared.')] })
        return
      case 'rate_limit_event': {
        const info = isObj(msg.rate_limit_info) ? msg.rate_limit_info : {}
        this.emit({
          t: 'session',
          info: {
            rateLimit: {
              status: str(info.status) ?? 'allowed',
              ...(typeof info.resetsAt === 'number' ? { resetsAt: info.resetsAt } : {}),
              ...(str(info.rateLimitType) ? { type: str(info.rateLimitType) } : {}),
              ...(typeof info.utilization === 'number' ? { utilization: info.utilization } : {})
            }
          }
        })
        return
      }
      case 'result':
        return this.handleResult(msg)
      default:
        return
    }
  }

  private handleSystem(msg: Json): void {
    switch (msg.subtype) {
      case 'init': {
        this.materialized = true
        const sessionId = str(msg.session_id)
        if (sessionId) this.sessionId = sessionId
        const tools = Array.isArray(msg.tools) ? msg.tools.filter((t): t is string => typeof t === 'string') : []
        this.capabilities = { ...this.capabilities, publish: tools.includes('Artifact') }
        const info: Partial<ChatSessionInfo> = {
          state: 'ready',
          sessionId: this.sessionId,
          capabilities: this.capabilities,
          // A model the user picked is reported as picked ('haiku'), which is
          // what the picker's options are keyed by; init names the resolved id.
          ...(this.opts?.model ? { model: this.opts.model } : str(msg.model) ? { model: str(msg.model) } : {}),
          ...(isPermissionMode(msg.permissionMode) ? { permissionMode: msg.permissionMode } : {}),
          ...(str(msg.claude_code_version) ? { version: str(msg.claude_code_version) } : {}),
          ...(str(msg.cwd) ? { cwd: str(msg.cwd) } : {})
        }
        if (!this.hasRichCommands && Array.isArray(msg.slash_commands)) {
          info.commands = msg.slash_commands.filter((c): c is string => typeof c === 'string').map((name) => ({ name }))
        }
        this.emit({ t: 'session', info })
        return
      }
      case 'status':
        if (isPermissionMode(msg.permissionMode)) this.noteMode(msg.permissionMode)
        return
      case 'compact_boundary': {
        const meta = isObj(msg.compact_metadata) ? msg.compact_metadata : {}
        const post = meta.post_tokens
        this.compaction = typeof post === 'number' && Number.isFinite(post) ? { postTokens: post } : {}
        this.emit({ t: 'item', item: this.notice('info', 'The conversation was compacted.') })
        return
      }
      default:
        return
    }
  }

  private handleStream(msg: Json, parentId: string | undefined): void {
    const event = isObj(msg.event) ? msg.event : null
    if (!event) return
    const msgId = str(msg.api_message_id) ?? this.currentMessageId(event)
    switch (event.type) {
      case 'message_start': {
        this.ensureTurn()
        return
      }
      case 'content_block_start': {
        const block = isObj(event.content_block) ? event.content_block : null
        if (!block || !msgId || typeof event.index !== 'number') return
        const type = str(block.type) ?? ''
        const itemId = type === 'tool_use' ? (str(block.id) ?? `${msgId}:${event.index}`) : `${msgId}:${event.index}`
        const list = this.streamBlocks.get(msgId) ?? []
        list.push({ index: event.index, type, itemId, consumed: false })
        this.streamBlocks.set(msgId, list)
        return
      }
      case 'content_block_delta': {
        const delta = isObj(event.delta) ? event.delta : null
        if (!delta || !msgId || typeof event.index !== 'number') return
        const block = this.streamBlocks.get(msgId)?.find((b) => b.index === event.index)
        const itemId = block?.itemId ?? `${msgId}:${event.index}`
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          this.ensureTurn()
          this.emit({ t: 'delta', itemId, kind: 'assistant', text: delta.text, ...(parentId ? { parentId } : {}) })
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          this.ensureTurn()
          this.emit({ t: 'delta', itemId, kind: 'thinking', text: delta.thinking, ...(parentId ? { parentId } : {}) })
        }
        return
      }
      default:
        return
    }
  }

  private lastMessageId: string | undefined
  private currentMessageId(event: Json): string | undefined {
    if (event.type === 'message_start' && isObj(event.message)) this.lastMessageId = str(event.message.id)
    return this.lastMessageId
  }

  /** The item id for a completed block: the one its stream events used, when there were any. */
  private blockItemId(msgId: string, type: string): string {
    const started = this.streamBlocks.get(msgId)?.find((b) => !b.consumed && b.type === type)
    if (started) {
      started.consumed = true
      return started.itemId
    }
    const n = this.fallbackCounter.get(msgId) ?? 0
    this.fallbackCounter.set(msgId, n + 1)
    return `${msgId}:b${n}`
  }

  private handleAssistant(msg: Json, parentId: string | undefined): void {
    const message = isObj(msg.message) ? msg.message : {}
    const msgId = str(message.id) ?? this.deps.newId()
    this.ensureTurn()
    if (this.turn && str(msg.error)) this.turn.assistantError = str(msg.error)
    const content = Array.isArray(message.content) ? message.content.filter(isObj) : []
    // The transcript entry this message is written as: what a fork from it cuts at.
    const lineId = str(msg.uuid)
    const base = (id: string): { id: string; parentId?: string; createdAt: number; lineId?: string } => ({
      id,
      ...(parentId ? { parentId } : {}),
      createdAt: this.deps.now(),
      ...(lineId ? { lineId } : {})
    })
    for (const block of content) {
      if (block.type === 'text') {
        const id = this.blockItemId(msgId, 'text')
        this.emit({ t: 'item', item: { ...base(id), kind: 'assistant', markdown: str(block.text) ?? '', final: true } })
      } else if (block.type === 'thinking') {
        const id = this.blockItemId(msgId, 'thinking')
        const text = str(block.thinking) ?? ''
        if (text) this.emit({ t: 'item', item: { ...base(id), kind: 'thinking', text, final: true } })
      } else if (block.type === 'tool_use') {
        const toolId = str(block.id) ?? this.blockItemId(msgId, 'tool_use')
        const s = this.streamBlocks.get(msgId)?.find((b) => b.itemId === toolId)
        if (s) s.consumed = true
        this.toolUse(toolId, str(block.name) ?? 'tool', block.input ?? {}, parentId)
      }
    }
    this.streamBlocks.delete(msgId)
    this.fallbackCounter.delete(msgId)
  }

  private toolUse(id: string, name: string, input: unknown, parentId: string | undefined): void {
    if (PLAN_TOOLS.has(name)) {
      this.planToolIds.add(id)
      if (name === 'TodoWrite') {
        this.emit({ t: 'item', item: { kind: 'plan', id, entries: todosToEntries(input), ...(parentId ? { parentId } : {}), createdAt: this.deps.now() } })
      } else if (name === 'TaskCreate' && isObj(input)) {
        this.taskCreates.set(id, input)
      } else if (name === 'TaskUpdate' && isObj(input)) {
        this.updateTask(input)
      }
      return
    }
    const item: ToolItem = {
      kind: 'tool',
      id,
      tool: name,
      toolKind: claudeToolKind(name),
      status: this.pendingForTool(id) ? 'pending' : 'running',
      input,
      ...(parentId ? { parentId } : {}),
      createdAt: this.tools.get(id)?.createdAt ?? this.deps.now()
    }
    const title = claudeToolTitle(name, input, this.opts?.cwd)
    if (title) item.title = title
    const edit = claudeToolEdit(name, input)
    if (edit) item.edit = edit
    this.tools.set(id, item)
    this.emit({ t: 'item', item })
  }

  private pendingForTool(toolId: string): boolean {
    for (const p of this.pending.values()) if (p.req.kind === 'permission' && p.req.toolUseId === toolId) return true
    return false
  }

  private updateTask(input: Json): void {
    const id = str(input.taskId)
    if (!id) return
    const status = str(input.status)
    if (status === 'deleted') this.tasks.delete(id)
    else {
      const prev = this.tasks.get(id) ?? { text: '', status: 'pending' as const, order: this.tasks.size }
      this.tasks.set(id, {
        ...prev,
        text: str(input.subject) ?? prev.text,
        status: (status && TODO_STATUS[status]) || prev.status
      })
    }
    this.emitTasks()
  }

  private emitTasks(): void {
    const entries = [...this.tasks.values()].sort((a, b) => a.order - b.order).map(({ text, status }) => ({ text, status }))
    this.emit({ t: 'item', item: { kind: 'plan', id: TASKS_PLAN_ID, entries } })
  }

  private handleUser(msg: Json, parentId: string | undefined): void {
    const message = isObj(msg.message) ? msg.message : {}
    const content = Array.isArray(message.content) ? message.content.filter(isObj) : []
    const meta = Array.isArray(msg.tool_result_meta) ? msg.tool_result_meta.filter(isObj) : []
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      const toolId = str(block.tool_use_id)
      if (!toolId) continue
      const isError = block.is_error === true
      if (this.planToolIds.has(toolId)) {
        const create = this.taskCreates.get(toolId)
        if (create && !isError) {
          this.taskCreates.delete(toolId)
          const result = isObj(msg.tool_use_result) && isObj(msg.tool_use_result.task) ? msg.tool_use_result.task : null
          const taskId = str(result?.id)
          if (taskId) {
            this.tasks.set(taskId, { text: str(create.subject) ?? '', status: 'pending', order: this.tasks.size })
            this.emitTasks()
          }
        }
        continue
      }
      const denied =
        this.deniedTools.has(toolId) || meta.some((e) => e.id === toolId && typeof e.non_execution_kind === 'string')
      const output = toolResultOutput(block.content, isError)
      const patch: Partial<ToolItem> = { status: denied ? 'denied' : isError ? 'error' : 'ok', output }
      const existing = this.tools.get(toolId)
      if (existing && !isError && !denied) {
        const signal = loopSignalFromTool(existing.tool, existing.input, msg.tool_use_result, this.deps.now())
        if (signal) this.loopSignal(signal)
      }
      if (existing?.edit && isObj(msg.tool_use_result) && msg.tool_use_result.type === 'create') {
        patch.edit = { ...existing.edit, created: true }
      }
      if (!existing) {
        // A result for a call we never saw (a resumed turn): keep it visible anyway.
        this.tools.set(toolId, {
          kind: 'tool',
          id: toolId,
          tool: 'tool',
          toolKind: 'other',
          status: 'running',
          input: {},
          ...(parentId ? { parentId } : {})
        })
      }
      this.updateTool(toolId, patch)
    }
  }

  private updateTool(id: string, patch: Partial<ToolItem>): void {
    const item = this.tools.get(id)
    if (!item) return
    const next = { ...item, ...patch } as ToolItem
    this.tools.set(id, next)
    this.emit({ t: 'item', item: next })
  }

  private handleResult(msg: Json): void {
    this.materialized = true
    const sessionId = str(msg.session_id)
    if (sessionId && sessionId !== this.sessionId) {
      this.sessionId = sessionId
      this.emit({ t: 'session', info: { sessionId } })
    }
    const errors = Array.isArray(msg.errors) ? msg.errors.filter((e): e is string => typeof e === 'string') : []
    const failed = msg.subtype !== 'success' || msg.is_error === true
    if (failed && this.isLostSession(errors.join('\n'))) return this.recoverLostSession()
    const usage = resultUsage(msg)
    // A compacting turn's last API call read the old context: what is left is
    // what the boundary said it kept (unknown otherwise, so not guessed at).
    if (this.compaction) {
      usage.compacted = true
      if (this.compaction.postTokens !== undefined) usage.contextTokens = this.compaction.postTokens
      else delete usage.contextTokens
      this.compaction = null
    }
    this.emit({ t: 'session', info: { lastTurnUsage: usage } })
    const turn = this.turn
    if (!turn) return
    if (turn.interrupted) return this.endTurn('interrupted', undefined, usage)
    if (!failed) return this.endTurn('done', undefined, usage)
    const message = this.describeError({
      assistantError: turn.assistantError,
      apiStatus: typeof msg.api_error_status === 'number' ? msg.api_error_status : undefined,
      errors: errors.length ? errors : str(msg.result) ? [str(msg.result) as string] : []
    })
    this.emit({ t: 'item', item: this.notice('error', message) })
    this.endTurn('error', message, usage)
  }

  private describeError(f: ErrorFacts): string {
    const key = this.opts?.env.ANTHROPIC_API_KEY
    return bucketError({ ...f, stderr: f.stderr ?? this.stderr, apiKeyLast4: key ? key.slice(-4) : undefined })
  }

  /* ---- turns and requests ------------------------------------------------- */

  private ensureTurn(): void {
    if (this.turn) return
    this.turn = { id: `turn:${this.deps.newId()}`, interrupted: false }
    this.emit({ t: 'turn', turnId: this.turn.id, state: 'running' })
  }

  private endTurn(state: Exclude<TurnState, 'running'>, error?: string, usage?: TurnUsage): void {
    const turn = this.turn
    if (!turn) return
    this.turn = null
    this.withdrawRequests(false)
    this.emit({ t: 'turn', turnId: turn.id, state, ...(usage ? { usage } : {}), ...(error ? { error } : {}) })
    const waiters = this.turnWaiters
    this.turnWaiters = []
    for (const w of waiters) w()
  }

  private waitTurnEnd(): Promise<void> {
    if (!this.turn) return Promise.resolve()
    return new Promise((resolve) => this.turnWaiters.push(resolve))
  }

  /** Wait for `p`, at most settleMs. True when it settled in time. */
  private async settle(p: Promise<unknown>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), this.deps.settleMs)))
    try {
      return await Promise.race([p.then(() => true, () => true), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Deny every open request (interrupt, stop, the turn ended) and tell the UI they are gone. */
  private withdrawRequests(interrupt: boolean): void {
    for (const [id, p] of this.pending) {
      this.pending.delete(id)
      p.resolve({ behavior: 'deny', message: 'The user interrupted.', ...(interrupt ? { interrupt: true } : {}) })
      this.emit({ t: 'request-done', id })
    }
  }

  /** Calls the user allowed on a prompt an earlier run never heard back on: tool + input as JSON. */
  private readonly preApproved: string[] = []

  preApprove(tool: string, input: unknown): void {
    this.preApproved.push(approvalKey(tool, input))
  }

  private readonly canUseTool: CanUseTool = (toolName, input, options) => {
    if (AUTO_ALLOW_TOOLS.has(toolName)) return Promise.resolve({ behavior: 'allow', updatedInput: input })
    const approved = this.preApproved.indexOf(approvalKey(toolName, input))
    if (approved >= 0) {
      this.preApproved.splice(approved, 1)
      return Promise.resolve({ behavior: 'allow', updatedInput: input })
    }
    // Refused for this session without asking anyone (a delegated child can't ask the human).
    const refusal = this.opts?.deniedTools?.[toolName]
    if (refusal) return Promise.resolve({ behavior: 'deny', message: refusal })
    const id = options.toolUseID || this.deps.newId()
    let req: ChatRequest
    if (toolName === 'AskUserQuestion') {
      const questions = Array.isArray(input.questions) ? input.questions.filter(isObj) : []
      req = {
        kind: 'question',
        id,
        questions: questions.map((q) => ({
          question: str(q.question) ?? '',
          ...(str(q.header) ? { header: str(q.header) } : {}),
          multiSelect: q.multiSelect === true,
          options: (Array.isArray(q.options) ? q.options.filter(isObj) : []).map((o) => ({
            label: str(o.label) ?? '',
            ...(str(o.description) ? { description: str(o.description) } : {})
          }))
        }))
      }
    } else if (toolName === 'ExitPlanMode') {
      req = { kind: 'plan', id, plan: str(input.plan) ?? '' }
    } else {
      const summary = claudeToolTitle(toolName, input, this.opts?.cwd)
      const suppress = (options as { suppressAlwaysAllowRule?: boolean }).suppressAlwaysAllowRule === true
      req = {
        kind: 'permission',
        id,
        tool: toolName,
        toolUseId: options.toolUseID,
        input,
        title: options.title ?? (summary ? `${toolName}: ${summary}` : toolName),
        ...(options.description || options.decisionReason ? { description: options.description ?? options.decisionReason } : {}),
        canAlwaysAllow: !!options.suggestions?.length && !suppress
      }
      if (options.toolUseID && this.tools.has(options.toolUseID)) this.updateTool(options.toolUseID, { status: 'pending' })
    }
    this.ensureTurn()
    return new Promise<PermissionResult>((resolve) => {
      this.pending.set(id, { req, toolName, input, suggestions: options.suggestions, resolve })
      options.signal?.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return
        resolve({ behavior: 'deny', message: 'Cancelled.' })
        this.emit({ t: 'request-done', id })
      })
      this.emit({ t: 'request', req })
    })
  }

  private toPermissionResult(p: PendingRequest, answer: ChatAnswer): PermissionResult {
    switch (answer.kind) {
      case 'question':
        return { behavior: 'allow', updatedInput: { ...p.input, answers: answer.answers } }
      case 'plan':
        if (!answer.approve) {
          return { behavior: 'deny', message: answer.feedback?.trim() || 'The user rejected the plan. Ask what to change.' }
        }
        if (answer.mode) this.noteMode(answer.mode)
        return {
          behavior: 'allow',
          updatedInput: p.input,
          ...(answer.mode ? { updatedPermissions: [{ type: 'setMode', mode: answer.mode, destination: 'session' }] } : {})
        }
      case 'dismiss':
        return { behavior: 'deny', message: 'The user dismissed this.' }
      case 'permission':
        if (answer.decision === 'deny') return { behavior: 'deny', message: answer.message?.trim() || 'The user denied this.' }
        return {
          behavior: 'allow',
          updatedInput: p.input,
          ...(answer.decision === 'allow_always' && p.suggestions?.length ? { updatedPermissions: p.suggestions } : {})
        }
    }
  }

  /* ---- plumbing ----------------------------------------------------------- */

  private notice(level: 'info' | 'warn' | 'error', text: string): TurnItem {
    return { kind: 'notice', id: `notice:${this.deps.newId()}`, level, text, createdAt: this.deps.now() }
  }

  private emit(e: ChatEvent): void {
    for (const l of this.listeners) {
      try {
        l(e)
      } catch (err) {
        logger.error('chat: event listener threw', { error: String(err) })
      }
    }
  }
}

const defaultQuery: QueryFn = (args) => {
  // The SDK is loaded lazily; until it resolves, hand back a handle that waits for it.
  const real = loadClaudeSdk().then((sdk) => sdk.query(args) as unknown as QueryHandle)
  return {
    async *[Symbol.asyncIterator]() {
      yield* await real
    },
    interrupt: async () => (await real).interrupt(),
    setModel: async (model) => (await real).setModel?.(model),
    applyFlagSettings: async (settings) => (await real).applyFlagSettings?.(settings),
    setPermissionMode: async (mode) => (await real).setPermissionMode?.(mode),
    supportedCommands: async () => (await (await real).supportedCommands?.()) ?? [],
    initializationResult: async () => {
      const q = await real
      if (!q.initializationResult) return {}
      return q.initializationResult()
    },
    close: () => void real.then((q) => q.close(), () => undefined)
  }
}

/** One call, as preApprove matches it: the tool and its input, keys sorted. */
function approvalKey(tool: string, input: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v
  return `${tool}\u0000${JSON.stringify(sorted(input))}`
}
