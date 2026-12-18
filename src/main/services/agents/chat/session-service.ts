/**
 * ChatSessionService: one per agent tab in the chat view. It owns what the
 * renderer sees of the conversation, and nothing about any particular agent:
 *
 *  - the driver's lifecycle: started lazily (the first snapshot, i.e. the tab
 *    being shown, or the first send), with a fresh env per start;
 *  - the append-only, sequence-numbered event log, persisted per tab so a
 *    restart shows the same conversation, and compacted when it grows;
 *  - the folded snapshot (items upserted, deltas folded, open requests, turn)
 *    that a renderer loads before applying envelopes with a greater seq;
 *  - the tab's status, from the driver's events (hooks are ignored for chat tabs);
 *  - one send at a time, each tagged with its origin, and the turn hooks that
 *    delegation (auto-report, delivering agent updates) hangs off;
 *  - artifact publishing (watching for the claude.ai link in the reply).
 *
 * The view toggle (chat ⇄ terminal on one session) lives here too, as
 * switchAgentView: one owner per session at any time.
 */
import type {
  AgentView,
  ChatAnswer,
  ChatEvent,
  ChatLoop,
  ChatOrigin,
  ChatEventEnvelope,
  ChatInput,
  ChatRequest,
  PermissionRequest,
  QuestionRequest,
  ChatSessionInfo,
  ChatSnapshot,
  ChatViewSwitch,
  EffortLevel,
  PermissionMode,
  TurnItem,
  TurnState
} from '@shared/chat'
import type { AgentPermissionDefault, IdleCompactSettings, TerminalStatus } from '@shared/types'
import { logger } from '../../logger'
import { isSafeCliValue } from './claude-sdk'
import type { AgentDriver, ChatStartOptions } from './driver'
import type { ChatEventStore, StoredChatEvent } from './event-log'
import { LOOP_STOP_PREFIX, LoopTracker, type LoopSignal } from './loops'
import { typedMessages } from './session-titles'

type ArtifactItem = Extract<TurnItem, { kind: 'artifact' }>

/* ---- folding -------------------------------------------------------------- */

export interface FoldState {
  session: ChatSessionInfo
  turn: { turnId: string; state: TurnState } | null
  /** How the last turn ended, until the next starts: its footer survives a reload. */
  ended: NonNullable<ChatSnapshot['turn']> | null
  items: TurnItem[]
  /** item id → index in items */
  index: Map<string, number>
  requests: ChatRequest[]
}

export function emptyFold(session: ChatSessionInfo): FoldState {
  return { session, turn: null, ended: null, items: [], index: new Map(), requests: [] }
}

function upsert(state: FoldState, item: TurnItem): void {
  const at = state.index.get(item.id)
  if (at === undefined) {
    state.index.set(item.id, state.items.length)
    state.items.push(item)
  } else {
    // Keep the original position and creation time: an upsert is the same item, later.
    const prev = state.items[at]
    state.items[at] = prev.createdAt && !item.createdAt ? { ...item, createdAt: prev.createdAt } : item
  }
}

/** Apply one event to the folded state (mutates it). */
export function foldEvent(state: FoldState, event: ChatEvent): void {
  switch (event.t) {
    case 'session':
      state.session = { ...state.session, ...event.info }
      return
    case 'turn':
      state.turn = event.state === 'running' ? { turnId: event.turnId, state: 'running' } : null
      state.ended =
        event.state === 'running'
          ? null
          : { turnId: event.turnId, state: event.state, ...(event.usage ? { usage: event.usage } : {}), ...(event.error ? { error: event.error } : {}) }
      if (event.usage) state.session = { ...state.session, lastTurnUsage: event.usage }
      return
    case 'item':
      upsert(state, event.item)
      return
    case 'delta': {
      const at = state.index.get(event.itemId)
      const prev = at === undefined ? undefined : state.items[at]
      if (event.kind === 'assistant') {
        const markdown = (prev?.kind === 'assistant' ? prev.markdown : '') + event.text
        upsert(state, {
          ...(prev?.kind === 'assistant' ? prev : { id: event.itemId, ...(event.parentId ? { parentId: event.parentId } : {}) }),
          kind: 'assistant',
          markdown,
          final: false
        } as TurnItem)
      } else {
        const text = (prev?.kind === 'thinking' ? prev.text : '') + event.text
        upsert(state, {
          ...(prev?.kind === 'thinking' ? prev : { id: event.itemId, ...(event.parentId ? { parentId: event.parentId } : {}) }),
          kind: 'thinking',
          text,
          final: false
        } as TurnItem)
      }
      return
    }
    case 'request':
      state.requests = [...state.requests.filter((r) => r.id !== event.req.id), event.req]
      return
    case 'request-done':
      state.requests = state.requests.filter((r) => r.id !== event.id)
      return
    case 'reset':
      state.ended = null
      state.items = []
      state.index = new Map()
      for (const item of event.items ?? []) upsert(state, item)
      return
  }
}

/** The status a chat tab shows for its folded state. */
export function chatStatusOf(state: Pick<FoldState, 'turn' | 'requests'>, lastTurn?: TurnState): TerminalStatus {
  if (state.requests.length) return 'needs_attention'
  if (state.turn) return 'working'
  return lastTurn === 'error' ? 'error' : 'idle'
}

const CLAUDE_AI_URL = /https:\/\/claude\.ai\/[^\s)>\]"'`]+/

/** How many stored rows a tab's log may grow to before it is compacted to a snapshot. */
export const COMPACT_AFTER = 2_000

/**
 * How long a conversation on the 1-hour prompt cache sits idle before it is
 * compacted: five minutes short of the hour, so the compaction still reads a
 * warm cache. The cache's hour runs from the turn's last request, which is
 * within moments of the turn ending.
 */
export const IDLE_COMPACT_AFTER_MS = 55 * 60_000

const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

/** What Orbital sends to have the agent stop a loop (Claude Code has no outside way to). */
export function loopStopPrompt(loop: ChatLoop): string {
  const what = `“${clip(loop.prompt, 200)}”`
  return loop.kind === 'dynamic'
    ? `${LOOP_STOP_PREFIX} the self-paced loop ${what}. End it now with ScheduleWakeup (stop: true), then reply in one short sentence.`
    : `${LOOP_STOP_PREFIX} the scheduled job ${loop.id} (${loop.label}: ${what}). Cancel it now with CronDelete (id "${loop.id}"), then reply in one short sentence.`
}

/** What Orbital sends to compact an idle conversation. */
export const IDLE_COMPACT_PROMPT =
  '/compact Keep the task in progress, decisions made and why, open questions, and the files touched.'

/* ---- the service ---------------------------------------------------------- */

export interface PreparedStart {
  opts: ChatStartOptions
  /** Undo what preparing set up (the MCP attachment), when the driver stops. */
  release?: () => void
  /** Session facts known before the driver says anything (how it bills). */
  info?: Partial<ChatSessionInfo>
  /** The mode a conversation that has never picked one starts in (the workspace's default). */
  defaultPermissionMode?: PermissionMode
}

/** How a turn ended, for whoever acts on turn ends (delegation's auto-report and delivery). */
export interface TurnEnd {
  state: Exclude<TurnState, 'running'>
  /** The origin of the send that started the turn. */
  origin: ChatOrigin
  error?: string
  /** The turn's last top-level assistant message (not a subagent's), if it wrote one. */
  lastMessage?: string
}

/** A send built at the moment its place in the queue comes up, and told when it went out. */
export interface QueuedSend {
  input: ChatInput
  sent(): void
}

export interface ChatServiceDeps {
  store: ChatEventStore
  broadcast(env: ChatEventEnvelope): void
  createDriver(provider: string): AgentDriver | null
  /** Resolve the tab's session and build a fresh start (env, session, MCP). Called on every start. */
  prepareStart(tabId: string, service: ChatSessionService): Promise<PreparedStart>
  reportStatus(tabId: string, status: TerminalStatus): void
  /** The driver named (or minted) the session id: persist it on the tab. */
  recordSession(tabId: string, sessionId: string): void
  /**
   * Whether this tab's session may run here now. False while the tab shows the
   * terminal: the PTY owns the session then, and the two must never both hold it.
   */
  canRun?(tabId: string): boolean
  /** The SDK version, to compare with the agent CLI's at session start. */
  sdkVersion?: () => string | undefined
  /**
   * A turn started, by a send of this origin. `unsolicited`: no send started
   * it (the agent went on by itself, say when a background task finished);
   * its origin then reads as `human` only because nothing else claimed it.
   */
  turnStarted?(tabId: string, origin: ChatOrigin, opts?: { unsolicited?: boolean }): void
  /** A turn the driver ran has ended. Called after the end is folded in, so the session reads idle. */
  turnEnded?(tabId: string, end: TurnEnd): void
  /**
   * Agent updates waiting for this tab, taken when the human sends so they go
   * along with the message (as a preamble). `sent` marks them delivered.
   */
  pendingUpdates?(tabId: string): { text: string; sent(): void } | null
  /**
   * The driver opened a request (a permission prompt, a question): the tab
   * now waits on someone. Delegation wakes a child's parent with it.
   */
  requestOpened?(tabId: string, req: ChatRequest): void
  /**
   * The human's queued messages are gone (sent, or taken back) while the
   * session is idle: Orbital's own sends, which waited behind them, may go.
   */
  queueCleared?(tabId: string): void
  /**
   * Idle compaction's settings (see scheduleIdleCompact), read when a turn
   * ends and again when the timer fires. Unset: never compact while idle.
   */
  idleCompact?(): IdleCompactSettings
  /** A message the human typed joined the conversation; `typed` is every one so far, in order. Names the tab. */
  humanPrompted?(tabId: string, typed: string[]): void
}

export interface ChatTabInfo {
  tabId: string
  agentId: string
  provider: string
  /** The tab already has a conversation (a stored session id). */
  hasSession: boolean
}

/** Compare `0.3.332` with `2.1.332`: the SDK's patch tracks the CLI build it was made for. */
export function versionGap(sdk: string | undefined, cli: string | undefined): number | null {
  const patch = (v: string | undefined): number | null => {
    const m = v?.match(/^(\d+)\.(\d+)\.(\d+)/)
    return m ? Number(m[3]) : null
  }
  const a = patch(sdk)
  const b = patch(cli)
  return a === null || b === null ? null : b - a
}

/** The CLI being this many builds ahead of (or any behind) the SDK earns a notice. */
const VERSION_GAP_WARN = 40

export class ChatSessionService {
  readonly tabId: string
  private readonly deps: ChatServiceDeps
  private readonly info: ChatTabInfo
  private seq = 0
  private state: FoldState
  private storedRows = 0
  private driver: AgentDriver | null = null
  private unsubscribe: (() => void) | null = null
  private release: (() => void) | undefined
  private starting: Promise<void> | null = null
  private lastTurn: TurnState | undefined
  private lastStatus: TerminalStatus | null = null
  private pendingPublish: string | null = null
  private versionChecked = false
  private disposed = false
  /** A snapshot already tried starting the session (once until the next stop, so a failure isn't retried on every render). */
  private autoStarted = false
  /**
   * The send queue's tail. Every send waits for the one before it, so two
   * can't both pass the "no turn running" check while the session is still
   * starting (whoever they come from: the human, delivery, a steer).
   */
  private sends: Promise<unknown> = Promise.resolve()
  /** The origin of the send in flight, claimed by the turn it starts. */
  private nextOrigin: ChatOrigin | null = null
  private turnOrigin: ChatOrigin = 'human'
  /** The running turn was started by no send of ours (see ChatServiceDeps.turnStarted). */
  private turnUnsolicited = false
  /** stop() is under way: Orbital's own sends must not start the session again behind it. */
  private stopping = false
  /** The stored log ended mid-turn: the app quit (or crashed) while this tab's turn ran. */
  private cutOff = false
  /**
   * The human has messages queued in the renderer for when the turn ends.
   * The renderer sends them as it sees the turn end, after Orbital's own
   * delivery has already run, so delivery waits on them rather than winning
   * the race: the human's message goes first and the updates ride along.
   */
  private humanQueued = false
  /** The prompt cache's lifetime, as the last turn that wrote one said (a turn of pure cache reads says nothing). */
  private cacheTtl: '5m' | '1h' | undefined
  /** Pending idle compaction (see scheduleIdleCompact). */
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  /** The session's scheduled prompts (see ./loops), rebuilt from the log on load. */
  private loopTracker = new LoopTracker()
  /** When the running turn started. */
  private turnStartedAt: number | undefined
  /** Loops the human asked to stop, waiting for the session to be free to ask the agent. */
  private readonly loopStopsWaiting = new Set<string>()
  /** Loops whose stop request has gone to the agent, checked when that turn ends. */
  private readonly loopStopsSent = new Set<string>()

  constructor(info: ChatTabInfo, deps: ChatServiceDeps) {
    this.tabId = info.tabId
    this.info = info
    this.deps = deps
    const probe = deps.createDriver(info.provider)
    this.state = emptyFold({
      tabId: info.tabId,
      agentId: info.agentId,
      provider: info.provider,
      driver: probe?.kind ?? 'claude-sdk',
      capabilities: probe?.capabilities ?? {
        streaming: false,
        images: false,
        permissions: false,
        planMode: false,
        interrupt: false,
        resume: false,
        setModel: false,
        setPermissionMode: false,
        slashCommands: false,
        terminalView: true,
        artifacts: false,
        publish: false
      },
      state: 'idle'
    })
    this.load()
  }

  /** Rebuild the folded state from the stored log, and close what the last run left open. */
  private load(): void {
    const rows = this.deps.store.load(this.tabId)
    this.storedRows = rows.length
    for (const row of rows) {
      foldEvent(this.state, row.event)
      if (row.event.t === 'turn' && row.event.state !== 'running') this.lastTurn = row.event.state
      this.seq = Math.max(this.seq, row.seq)
    }
    // Nothing is running after a restart: a turn left open was cut off, and
    // its requests can no longer be answered the way they were asked. They
    // are still worth answering, though: each stays, marked stale, and its
    // answer goes to the resumed session as a message (see respond). "Always
    // allow" goes: the rule it would have added went with the old run.
    if (this.state.turn) {
      this.cutOff = true
      this.append({ t: 'turn', turnId: this.state.turn.turnId, state: 'interrupted' })
    }
    for (const req of this.state.requests) {
      if (req.stale) continue
      const stale: ChatRequest = req.kind === 'permission' ? { ...req, stale: true, canAlwaysAllow: false } : { ...req, stale: true }
      this.append({ t: 'request', req: stale })
    }
    if (this.state.session.state !== 'idle') this.append({ t: 'session', info: { state: 'idle' } })
    // The process the session-only loops lived in is gone with the last run.
    this.loopTracker = new LoopTracker(this.state.session.loops ?? [])
    if (this.loopTracker.sessionEnded()) this.publishLoops()
  }

  /**
   * Whether this tab's last turn was cut off by the app going away, rather
   * than stopped by someone. Only the first service made for a tab in a run
   * can see it (loading closes the turn in the log), so it is asked once.
   */
  interruptedByRestart(): boolean {
    return this.cutOff
  }

  snapshot(): ChatSnapshot {
    // Showing the tab starts its session (no turn is sent, so it costs
    // nothing), so the composer's commands, the model picker and the
    // permission mode are there before the first send. A brand-new tab needs
    // this most: its empty state points the user at `/` commands.
    if (!this.driver && !this.starting && !this.autoStarted && this.mayRun()) {
      this.autoStarted = true
      void this.ensureStarted().catch(() => undefined)
    }
    return {
      tabId: this.tabId,
      seq: this.seq,
      session: this.state.session,
      turn: this.state.turn ?? this.state.ended,
      items: [...this.state.items],
      requests: [...this.state.requests]
    }
  }

  /** A turn is running or a request is waiting on the human. */
  busy(): boolean {
    return !!this.state.turn || this.state.requests.length > 0
  }

  get running(): boolean {
    return !!this.driver
  }

  item(id: string): TurnItem | undefined {
    const at = this.state.index.get(id)
    return at === undefined ? undefined : this.state.items[at]
  }

  send(input: ChatInput): Promise<void> {
    return this.enqueue(() => this.sendNow(input))
  }

  /**
   * Orbital's own send (agent updates): built when its place in the queue
   * comes up, and dropped rather than refused when the session is busy or
   * can't run then. Resolves whether it went; the caller tries again when the
   * running turn ends.
   */
  sendWhenIdle(build: () => QueuedSend | null): Promise<boolean> {
    return this.enqueue(async () => {
      if (this.disposed || this.stopping || this.humanQueued || this.busy() || !this.mayRun()) return false
      const next = build()
      if (!next) return false
      await this.sendNow(next.input)
      next.sent()
      return true
    })
  }

  /**
   * Whether the human has messages queued for when the turn ends (the
   * renderer says so whenever that changes). While they do, Orbital's own
   * sends wait. The renderer reports the queue emptying after it has sent
   * the message that emptied it, so that send is already in line here.
   */
  setHumanQueued(queued: boolean): void {
    const cleared = this.humanQueued && !queued
    this.humanQueued = queued
    if (cleared && !this.busy() && this.loopStopsWaiting.size) void this.flushLoopStops()
    if (cleared && !this.busy()) {
      try {
        this.deps.queueCleared?.(this.tabId)
      } catch (err) {
        logger.error('chat: the queue hook threw', { tab: this.tabId, error: String(err) })
      }
    }
  }

  /** Requests open on the human (or, for a delegated child, on its parent). */
  openRequests(): ChatRequest[] {
    return [...this.state.requests]
  }

  /** The agent's provider id (claude, codex, ...). */
  get provider(): string {
    return this.info.provider
  }

  /** The permission mode the session is in, as last reported or picked. */
  permissionMode(): PermissionMode | undefined {
    return this.state.session.permissionMode
  }

  /** The last `n` items of the conversation, without starting anything. */
  recentItems(n: number): TurnItem[] {
    return this.state.items.slice(-n)
  }

  /** Every item of the conversation, without starting anything. */
  items(): TurnItem[] {
    return [...this.state.items]
  }

  /**
   * Take the conversation back to an earlier point. In line with the sends,
   * and only while nothing runs: the driver is stopped (so its agent lets go
   * of the session), then `cut` moves the tab onto the shortened session and
   * says which items stay. The next send starts the driver again on it.
   */
  rewind(cut: () => Promise<TurnItem[]>): Promise<void> {
    return this.enqueue(async () => {
      if (this.busy()) throw new Error('Stop the running turn first.')
      await this.stop()
      const keep = await cut()
      this.append({ t: 'reset', items: keep })
    })
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.sends.then(fn, fn)
    this.sends = run.catch(() => undefined)
    return run
  }

  private async sendNow(input: ChatInput): Promise<void> {
    const text = input.text?.trim() ?? ''
    if (!text && !input.images?.length) return
    // One turn at a time: not every agent can take a message mid-turn, and the
    // turn model here pairs each send with exactly one turn.
    if (this.state.turn) throw new Error('A turn is already running. Wait for it to finish, or stop it.')
    await this.ensureStarted()
    const origin = input.origin ?? 'human'
    let out: ChatInput = { ...input, text }
    // Updates waiting for this tab go with the human's message, each still its own item.
    const pending = origin === 'human' ? (this.deps.pendingUpdates?.(this.tabId) ?? null) : null
    if (pending) out = { ...out, preamble: [...(out.preamble ?? []), { origin: 'agent-update', text: pending.text }] }
    this.nextOrigin = origin
    await this.driver?.send(out)
    pending?.sent()
  }

  async interrupt(): Promise<void> {
    await this.driver?.interrupt()
  }

  async respond(requestId: string, answer: ChatAnswer): Promise<void> {
    const open = this.state.requests.find((r) => r.id === requestId)
    if (open?.stale) return this.respondStale(open, answer)
    if (!this.driver) {
      // No driver to answer it (the app restarted): just drop it.
      if (this.state.requests.some((r) => r.id === requestId)) this.append({ t: 'request-done', id: requestId })
      return
    }
    await this.driver.respond(requestId, answer)
  }

  /**
   * Answer a request its run never heard back on (see load). The answer goes
   * to the resumed session as a message. An approved plan first switches to
   * the mode picked; an allowed call is let through once when the agent makes
   * it again, so it isn't asked about twice.
   */
  private async respondStale(req: ChatRequest, answer: ChatAnswer): Promise<void> {
    if (answer.kind !== 'dismiss' && answer.kind !== req.kind) throw new Error(`answer kind ${answer.kind} does not match request ${req.kind}`)
    this.append({ t: 'request-done', id: req.id })
    if (answer.kind === 'dismiss') return
    if (req.kind === 'question' && answer.kind === 'question') {
      const text = staleAnswerText(req, answer.answers)
      if (text) await this.send({ text })
    } else if (req.kind === 'plan' && answer.kind === 'plan') {
      if (answer.approve && answer.mode) {
        await this.setPermissionMode(answer.mode).catch((err: unknown) => {
          logger.warn('chat: could not switch mode for a stale plan approval', { tab: this.tabId, error: String(err) })
        })
      }
      await this.send({ text: stalePlanText(answer.approve, answer.feedback) })
    } else if (req.kind === 'permission' && answer.kind === 'permission') {
      const allow = answer.decision !== 'deny'
      if (allow) {
        await this.ensureStarted()
        this.driver?.preApprove?.(req.tool, req.input)
      }
      await this.send({ text: stalePermissionText(req, allow, answer.message) })
    }
  }

  async setModel(model: string): Promise<void> {
    await this.ensureStarted()
    if (!this.driver?.setModel) throw new Error('This agent cannot switch models.')
    await this.driver.setModel(model)
  }

  async setEffort(effort: EffortLevel | null): Promise<void> {
    await this.ensureStarted()
    if (!this.driver?.setEffort) throw new Error('This agent has no effort setting.')
    await this.driver.setEffort(effort)
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.ensureStarted()
    if (!this.driver?.setPermissionMode) throw new Error('This agent has no permission modes.')
    await this.driver.setPermissionMode(mode)
  }

  /** Ask the session to publish an artifact through Claude Code's own tooling. */
  async publishArtifact(artifactId: string, instruction: (item: ArtifactItem) => string): Promise<void> {
    const item = this.item(artifactId)
    if (!item || item.kind !== 'artifact') throw new Error('No such artifact in this conversation.')
    if (!this.state.session.capabilities.publish) throw new Error('This session cannot publish artifacts.')
    if (this.busy()) throw new Error('Wait for the current turn to finish.')
    this.pendingPublish = artifactId
    try {
      await this.send({ text: instruction(item) })
    } catch (err) {
      this.pendingPublish = null
      throw err
    }
  }

  /**
   * Replace the conversation shown with history rebuilt from the transcript.
   * Artifacts live only in this log (the transcript has the tool call, not
   * what Orbital showed for it), so the ones already here are carried over.
   */
  reset(items: TurnItem[]): void {
    this.append({ t: 'reset', items: keepArtifacts(this.state.items, items) })
  }

  /** Show something inline, outside any turn (a setup failure, a resumed session). */
  notice(level: 'info' | 'warn' | 'error', text: string): void {
    this.append({ t: 'item', item: { kind: 'notice', id: `notice:${Date.now()}:${this.seq}`, level, text, createdAt: Date.now() } })
  }

  /** Add an item that came from outside the driver (an artifact from the Orbital MCP server). */
  addItem(item: TurnItem): void {
    this.append({ t: 'item', item })
  }

  /** End the session and wait for its process to exit. The log stays. */
  async stop(): Promise<void> {
    this.stopping = true
    try {
      await this.stopNow()
    } finally {
      this.stopping = false
    }
  }

  private async stopNow(): Promise<void> {
    this.cancelIdleCompact()
    this.loopStopsWaiting.clear()
    this.loopStopsSent.clear()
    const starting = this.starting
    if (starting) await starting.catch(() => undefined)
    const driver = this.driver
    this.driver = null
    if (driver) {
      try {
        await driver.stop()
      } catch (err) {
        logger.warn('chat: stopping the driver failed', { tab: this.tabId, error: String(err) })
      }
    }
    this.unsubscribe?.()
    this.unsubscribe = null
    this.release?.()
    this.release = undefined
    this.versionChecked = false
    // Showing the tab again (back from the terminal view) starts it again.
    this.autoStarted = false
    if (this.state.turn) this.append({ t: 'turn', turnId: this.state.turn.turnId, state: 'interrupted' })
    for (const req of this.state.requests) this.append({ t: 'request-done', id: req.id })
    if (this.state.session.state !== 'idle') this.append({ t: 'session', info: { state: 'idle' } })
    // Session-only loops lived in the process that just ended.
    if (driver && this.loopTracker.sessionEnded()) this.publishLoops()
  }

  /** Stop, and forget the log (the tab is closing). */
  async dispose(): Promise<void> {
    // First, so the stop's closing events aren't written for a tab that is gone.
    this.disposed = true
    await this.stop()
    this.deps.store.clear(this.tabId)
  }

  private mayRun(): boolean {
    return this.deps.canRun?.(this.tabId) ?? true
  }

  private ensureStarted(): Promise<void> {
    if (this.driver) return Promise.resolve()
    if (this.starting) return this.starting
    if (this.disposed) return Promise.reject(new Error('This tab is closed.'))
    if (!this.mayRun()) return Promise.reject(new Error('This tab is showing the terminal. Switch it to chat first.'))
    this.starting = this.start().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async start(): Promise<void> {
    const driver = this.deps.createDriver(this.info.provider)
    if (!driver) {
      const message = 'This agent has no chat support yet. Switch the tab to the terminal view.'
      this.notice('error', message)
      throw new Error(message)
    }
    this.unsubscribe = driver.on((e) => this.onDriverEvent(e))
    try {
      const prepared = await this.deps.prepareStart(this.tabId, this)
      this.release = prepared.release
      this.append({ t: 'session', info: { ...prepared.info, driver: driver.kind, capabilities: driver.capabilities } })
      await driver.start({
        ...withSessionChoices(prepared.opts, this.state.session, prepared.defaultPermissionMode),
        onLoopSignal: (signal) => this.onLoopSignal(signal)
      })
      this.driver = driver
      if (prepared.opts.session?.id) this.info.hasSession = true
    } catch (err) {
      this.unsubscribe?.()
      this.unsubscribe = null
      this.release?.()
      this.release = undefined
      void driver.stop().catch(() => undefined)
      const message = err instanceof Error ? err.message : String(err)
      logger.error('chat: could not start the session', { tab: this.tabId, error: message })
      if (!this.state.items.some((i) => i.kind === 'notice' && i.text === message)) this.notice('error', message)
      this.append({ t: 'session', info: { state: 'error' } })
      throw err
    }
  }

  private onDriverEvent(e: ChatEvent): void {
    if (e.t === 'session') {
      if (e.info.sessionId) {
        this.info.hasSession = true
        this.deps.recordSession(this.tabId, e.info.sessionId)
      }
      if (e.info.version && !this.versionChecked) this.checkVersion(e.info.version)
    }
    if (e.t === 'turn' && e.state === 'running' && !this.state.turn) {
      this.turnUnsolicited = this.nextOrigin === null
      this.turnOrigin = this.nextOrigin ?? 'human'
      this.nextOrigin = null
    }
    this.append(e)
    if (this.pendingPublish) this.watchPublish(e)
    if (e.t === 'turn') {
      if (e.state === 'running') {
        this.cancelIdleCompact()
        this.turnStartedAt = Date.now()
      } else {
        this.scheduleIdleCompact(e)
        this.loopTurnEnded(e)
      }
      this.turnHook(e)
    }
    if (e.t === 'request') {
      try {
        this.deps.requestOpened?.(this.tabId, e.req)
      } catch (err) {
        logger.error('chat: the request hook threw', { tab: this.tabId, error: String(err) })
      }
    }
  }

  /**
   * After a turn ends, arm idle compaction if this conversation would be
   * costly to come back to. On the 1-hour prompt cache, a message sent after
   * the hour writes the whole context back into the cache at twice the input
   * price. Compacting just before the hour reads the context at the cache's
   * tenth of it and leaves a short summary to cache instead. Only a
   * conversation past the threshold is worth that (the summary loses detail,
   * and costs something if nobody comes back), and never right after a
   * compaction, whose figures describe what was there before it.
   */
  private scheduleIdleCompact(e: Extract<ChatEvent, { t: 'turn' }>): void {
    this.cancelIdleCompact()
    const usage = e.usage
    if (usage?.cacheTtl) this.cacheTtl = usage.cacheTtl
    if (this.disposed || e.state === 'error' || this.turnOrigin === 'idle-compact' || usage?.compacted) return
    if (this.cacheTtl !== '1h' || !this.state.session.capabilities.slashCommands) return
    const tokens = usage?.contextTokens
    const settings = this.idleCompactSettings()
    if (!settings?.enabled || tokens === undefined || tokens < settings.minTokens) return
    this.idleTimer = setTimeout(() => this.fireIdleCompact(tokens), IDLE_COMPACT_AFTER_MS)
    this.idleTimer.unref?.()
  }

  private cancelIdleCompact(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  /**
   * Compact now, if nothing has changed the case for it: the settings still
   * allow it (read again, they may have changed in the hour), the session is
   * still up, and nothing is running, waiting on someone or queued (see
   * sendWhenIdle). Whatever stops it here, the next turn's end re-arms it.
   */
  private fireIdleCompact(tokens: number): void {
    this.idleTimer = null
    const settings = this.idleCompactSettings()
    if (!settings?.enabled || tokens < settings.minTokens || !this.driver) return
    const k = Math.round(tokens / 1000)
    void this.sendWhenIdle(() => ({
      input: { text: IDLE_COMPACT_PROMPT, origin: 'idle-compact' },
      sent: () =>
        this.notice(
          'info',
          `Compacting while idle: this ${k}k-token conversation's prompt cache expires in a few minutes. Compacting now, while the cache is still warm, means your next message doesn't re-cache all of it. Turn this off in Settings → Agents.`
        )
    }))
      .then((went) => {
        if (went) logger.info('chat: compacting an idle conversation', { tab: this.tabId, tokens })
      })
      .catch((err: unknown) => logger.warn('chat: idle compaction failed', { tab: this.tabId, error: String(err) }))
  }

  private idleCompactSettings(): IdleCompactSettings | undefined {
    try {
      return this.deps.idleCompact?.()
    } catch (err) {
      logger.warn('chat: could not read the idle compaction settings', { tab: this.tabId, error: String(err) })
      return undefined
    }
  }

  /* ---- loops -------------------------------------------------------------- */

  /** The session's scheduled prompts, as last known. */
  loops(): ChatLoop[] {
    return this.loopTracker.list()
  }

  /**
   * Stop a loop. Claude Code offers no way to cancel a job from outside, so
   * the agent is asked to (CronDelete, or ScheduleWakeup's stop), in a turn
   * of its own as soon as the session is free. The loop reads `stopping`
   * until the session confirms it gone, or the asking turn ends without it.
   */
  async stopLoop(id: string): Promise<void> {
    const loop = this.loopTracker.get(id)
    if (!loop || loop.state === 'ended') return
    if (this.loopTracker.setStopping(id, true)) this.publishLoops()
    this.loopStopsWaiting.add(id)
    await this.flushLoopStops()
  }

  /** Ask the agent to stop each loop waiting on it, if the session is free. */
  private async flushLoopStops(): Promise<void> {
    for (const id of [...this.loopStopsWaiting]) {
      const loop = this.loopTracker.get(id)
      if (!loop || loop.state !== 'stopping') {
        this.loopStopsWaiting.delete(id)
        continue
      }
      const went = await this.sendWhenIdle(() => ({
        input: { text: loopStopPrompt(loop), origin: 'loop-control' },
        sent: () => {
          this.loopStopsWaiting.delete(id)
          this.loopStopsSent.add(id)
          this.notice('info', `Asked Claude to stop the loop “${clip(loop.prompt, 80)}”.`)
        }
      })).catch((err: unknown) => {
        logger.warn('chat: could not ask to stop a loop', { tab: this.tabId, loop: id, error: String(err) })
        return false
      })
      // One turn at a time: the rest go when this one ends.
      if (went) return
      if (this.busy() || this.humanQueued) return
    }
  }

  private onLoopSignal(signal: LoopSignal): void {
    if (this.disposed) return
    const { changed, fired } = this.loopTracker.apply(signal, this.state.turn ? this.turnStartedAt : undefined)
    if (fired) {
      // The prompt never comes back through the stream: show what woke the session.
      this.append({
        t: 'item',
        item: { kind: 'user', id: `loop:${Date.now()}:${this.seq}`, text: fired.prompt, origin: 'loop', loopId: fired.id, createdAt: Date.now() }
      })
      if (!this.state.turn && this.nextOrigin === null) this.nextOrigin = 'loop'
    }
    if (changed) this.publishLoops()
  }

  /** A turn ended: close the loop run it was, settle stop requests, and send the next. */
  private loopTurnEnded(e: Extract<ChatEvent, { t: 'turn' }>): void {
    if (e.state === 'running') return
    let changed = this.loopTracker.turnEnded({
      state: e.state,
      summary: this.lastAssistantMessage(),
      ...(e.usage?.costUsd !== undefined ? { costUsd: e.usage.costUsd } : {})
    })
    if (this.turnOrigin === 'loop-control') {
      for (const id of this.loopStopsSent) {
        if (this.loopTracker.get(id)?.state !== 'stopping') continue
        // The session still lists it: the agent didn't (or couldn't) cancel it.
        changed = this.loopTracker.setStopping(id, false) || changed
        this.notice('warn', 'The loop is still scheduled: Claude did not cancel it. Try Stop again, or ask Claude in the chat.')
      }
      this.loopStopsSent.clear()
    }
    if (changed) this.publishLoops()
    if (this.loopStopsWaiting.size) void this.flushLoopStops()
  }

  private publishLoops(): void {
    this.append({ t: 'session', info: { loops: this.loopTracker.list() } })
  }

  /** Tell the turn hooks. They must never break the driver's event path. */
  private turnHook(e: Extract<ChatEvent, { t: 'turn' }>): void {
    try {
      if (e.state === 'running') {
        this.deps.turnStarted?.(this.tabId, this.turnOrigin, this.turnUnsolicited ? { unsolicited: true } : undefined)
        return
      }
      const lastMessage = this.lastAssistantMessage()
      this.deps.turnEnded?.(this.tabId, {
        state: e.state,
        origin: this.turnOrigin,
        ...(e.error ? { error: e.error } : {}),
        ...(lastMessage ? { lastMessage } : {})
      })
    } catch (err) {
      logger.error('chat: a turn hook threw', { tab: this.tabId, error: String(err) })
    }
  }

  /** The last top-level assistant message since the last user item. */
  private lastAssistantMessage(): string | undefined {
    for (let i = this.state.items.length - 1; i >= 0; i--) {
      const item = this.state.items[i]
      if (item.kind === 'user') return undefined
      if (item.kind === 'assistant' && !item.parentId && item.markdown.trim()) return item.markdown.trim()
    }
    return undefined
  }

  private checkVersion(cliVersion: string): void {
    this.versionChecked = true
    const sdk = this.deps.sdkVersion?.()
    logger.info('chat: session started', { tab: this.tabId, provider: this.info.provider, sdk, cli: cliVersion })
    const gap = versionGap(sdk, cliVersion)
    if (gap !== null && (gap > VERSION_GAP_WARN || gap < 0)) {
      this.notice(
        'warn',
        `The installed agent CLI (${cliVersion}) is ${gap > 0 ? 'much newer' : 'older'} than the version Orbital's chat was built against (SDK ${sdk}). If the chat misbehaves, use the terminal view.`
      )
    }
  }

  /** Pick the claude.ai link out of the publish turn's tool result or reply. */
  private watchPublish(e: ChatEvent): void {
    const artifactId = this.pendingPublish
    if (!artifactId) return
    let text: string | undefined
    if (e.t === 'item' && e.item.kind === 'tool' && e.item.output?.text) text = e.item.output.text
    else if (e.t === 'item' && e.item.kind === 'assistant' && e.item.final) text = e.item.markdown
    else if (e.t === 'turn' && e.state !== 'running') {
      this.pendingPublish = null
      return
    }
    const url = text?.match(CLAUDE_AI_URL)?.[0]
    if (!url) return
    this.pendingPublish = null
    const item = this.item(artifactId)
    if (item?.kind === 'artifact') this.append({ t: 'item', item: { ...item, publishedUrl: url } })
  }

  private append(event: ChatEvent): void {
    this.seq += 1
    const seq = this.seq
    foldEvent(this.state, event)
    if (event.t === 'turn' && event.state !== 'running') this.lastTurn = event.state
    if (event.t !== 'delta' && !this.disposed) {
      try {
        this.deps.store.append(this.tabId, seq, event)
        this.storedRows += 1
        if (this.storedRows > COMPACT_AFTER) this.compact()
      } catch (err) {
        logger.error('chat: could not store an event', { tab: this.tabId, error: String(err) })
      }
    }
    this.deps.broadcast({ tabId: this.tabId, seq, event })
    this.updateStatus(event)
    if (event.t === 'item' && event.item.kind === 'user' && (!event.item.origin || event.item.origin === 'human')) {
      this.deps.humanPrompted?.(this.tabId, typedMessages(this.state.items))
    }
  }

  /** Collapse the stored log into the state it folds to, at the current seq. */
  private compact(): void {
    const { tabId: _tab, ...info } = this.state.session
    const events: ChatEvent[] = [{ t: 'session', info }, { t: 'reset', items: this.state.items }]
    if (this.state.turn) events.push({ t: 'turn', turnId: this.state.turn.turnId, state: 'running' })
    else if (this.state.ended) events.push({ t: 'turn', ...this.state.ended })
    for (const req of this.state.requests) events.push({ t: 'request', req })
    // Distinct seqs ending at the current one, so a reload resumes numbering from here.
    const rows: StoredChatEvent[] = events.map((event, i) => ({ seq: this.seq - (events.length - 1 - i), event }))
    this.deps.store.replace(this.tabId, rows)
    this.storedRows = rows.length
  }

  private updateStatus(event: ChatEvent): void {
    if (event.t !== 'turn' && event.t !== 'request' && event.t !== 'request-done') return
    const status = chatStatusOf(this.state, this.lastTurn)
    if (status === this.lastStatus) return
    this.lastStatus = status
    this.deps.reportStatus(this.tabId, status)
  }
}

/**
 * The model, effort and permission mode this conversation was last on (picked in the
 * header, or reported by the agent), so a restarted driver (app restart, a
 * trip through the terminal view) carries on with them rather than the
 * defaults, while the header still shows them. What the start already sets wins;
 * `fallbackMode` (the workspace's default) applies only when neither sets one.
 */
export function withSessionChoices(
  opts: ChatStartOptions,
  session: ChatSessionInfo,
  fallbackMode?: PermissionMode
): ChatStartOptions {
  // Only a model the user could have picked: when nothing was picked, the
  // saved model is the id the CLI resolved, and carrying that would pin the
  // tab to it instead of following the profile's default.
  const picked = session.model && session.models?.some((m) => m.id === session.model) ? session.model : undefined
  const model = opts.model ?? (picked && isSafeCliValue(picked) ? picked : undefined)
  const permissionMode = opts.permissionMode ?? session.permissionMode ?? fallbackMode
  const effort = opts.effort ?? session.effort
  return { ...opts, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode } : {}) }
}

/**
 * `rebuilt` with the artifact items of `prev` put back: each goes after the
 * tool call before it in the same turn (a tool item's id is its tool-use id in
 * both lists; other items' ids differ), else by time, else at the end.
 */
export function keepArtifacts(prev: readonly TurnItem[], rebuilt: TurnItem[]): TurnItem[] {
  if (!prev.some((i) => i.kind === 'artifact')) return rebuilt
  const out = rebuilt.filter((i) => i.kind !== 'artifact' || !prev.some((p) => p.id === i.id))
  prev.forEach((item, at) => {
    if (item.kind !== 'artifact') return
    let anchor = -1
    for (let i = at - 1; i >= 0 && prev[i].kind !== 'user'; i--) {
      if (prev[i].kind !== 'tool') continue
      const id = prev[i].id
      anchor = out.findIndex((o) => o.id === id)
      // After any artifacts already put back behind the same call.
      while (anchor !== -1 && out[anchor + 1]?.kind === 'artifact') anchor++
      break
    }
    if (anchor === -1 && item.createdAt !== undefined) {
      const when = item.createdAt
      out.forEach((o, i) => {
        if (o.createdAt !== undefined && o.createdAt <= when) anchor = i
      })
      if (anchor === -1 && out.some((o) => o.createdAt !== undefined)) anchor = -2
    }
    if (anchor === -2) out.unshift(item)
    else if (anchor === -1) out.push(item)
    else out.splice(anchor + 1, 0, item)
  })
  return out
}

/* ---- the view toggle ------------------------------------------------------ */

export interface ViewSwitchDeps {
  view(tabId: string): AgentView | undefined
  setView(tabId: string, view: AgentView): void
  /** The tab's chat session if one exists (never creates one). */
  existingSession(tabId: string): ChatSessionService | undefined
  session(tabId: string): ChatSessionService
  /** Whether this tab can be shown as a chat at all. */
  canChat(tabId: string): { ok: true } | { ok: false; message: string }
  /** The PTY's agent is mid-turn or waiting on the human (from its hook status). */
  ptyBusy(tabId: string): boolean
  /** Kill the tab's PTY and resolve once the process has exited. */
  killPty(tabId: string): Promise<void>
  /** Start the tab's PTY (it resumes the tab's session). */
  startPty(tabId: string): void
  /** Best-effort history from the agent's transcript, or null when there is none. */
  loadHistory(tabId: string): Promise<TurnItem[] | null>
  reportStatus(tabId: string, status: TerminalStatus): void
}

const switching = new Map<string, Promise<unknown>>()

/**
 * Flip an agent tab between chat and terminal on the same session. The SDK
 * process and the PTY never both hold the session: the current owner is
 * stopped, and confirmed gone, before the other starts. Calls for one tab run
 * one at a time.
 */
export function switchAgentView(
  tabId: string,
  view: AgentView,
  force: boolean,
  deps: ViewSwitchDeps
): Promise<ChatViewSwitch> {
  const prev = switching.get(tabId) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(() => doSwitch(tabId, view, force, deps))
  switching.set(tabId, next)
  void next.finally(() => {
    if (switching.get(tabId) === next) switching.delete(tabId)
  })
  return next
}

async function doSwitch(tabId: string, view: AgentView, force: boolean, deps: ViewSwitchDeps): Promise<ChatViewSwitch> {
  const current = deps.view(tabId) ?? 'terminal'
  if (current === view) return { ok: true }
  if (view === 'terminal') {
    const session = deps.existingSession(tabId)
    if (session?.busy() && !force) return { ok: false, reason: 'busy' }
    if (session) {
      if (session.busy()) await session.interrupt()
      await session.stop()
    }
    deps.setView(tabId, 'terminal')
    deps.reportStatus(tabId, 'idle')
    deps.startPty(tabId)
    return { ok: true }
  }
  const can = deps.canChat(tabId)
  if (!can.ok) return { ok: false, reason: 'unsupported', message: can.message }
  if (deps.ptyBusy(tabId) && !force) return { ok: false, reason: 'busy' }
  await deps.killPty(tabId)
  deps.setView(tabId, 'chat')
  deps.reportStatus(tabId, 'idle')
  // Turns taken in the terminal show up in the chat: rebuild from the transcript.
  const items = await deps.loadHistory(tabId).catch((err: unknown) => {
    logger.warn('chat: could not rebuild history', { tab: tabId, error: String(err) })
    return null
  })
  if (items) deps.session(tabId).reset(items)
  return { ok: true }
}

/**
 * The workspace's default mode, as this agent has it. Codex has neither plan nor
 * auto, so those fall to the nearest mode that asks no less. Other agents name
 * their own modes, and are left to start in theirs.
 */
export function startModeFor(provider: string, mode: AgentPermissionDefault): PermissionMode | undefined {
  if (provider === 'claude') return mode
  if (provider === 'codex') return mode === 'auto' || mode === 'acceptEdits' ? 'acceptEdits' : 'default'
  return undefined
}

/**
 * The message that answers a question its run never got to hear back on.
 * Null when nothing was answered (the question was dismissed).
 */
export function staleAnswerText(req: QuestionRequest, answers: Record<string, string>): string | null {
  const lines = req.questions
    .map((q) => ({ q: q.question, a: answers[q.question]?.trim() ?? '' }))
    .filter((x) => x.a)
    .map((x) => `- ${x.q}\n  → ${x.a}`)
  if (!lines.length) return null
  return `My answer to the question you asked before the session was interrupted:\n\n${lines.join('\n')}`
}

/** The message that approves or turns down a plan proposed before the session was interrupted. */
export function stalePlanText(approve: boolean, feedback?: string): string {
  if (approve) return 'I approve the plan you proposed before the session was interrupted. Go ahead and carry it out.'
  const why = feedback?.trim()
  return `I'm not approving the plan you proposed before the session was interrupted. Keep planning${why ? `:\n\n${why}` : '.'}`
}

/** The message that allows or denies a call the agent asked about before the session was interrupted. */
export function stalePermissionText(req: PermissionRequest, allow: boolean, message?: string): string {
  const what = req.title?.trim() || req.tool
  if (allow) return `Before the session was interrupted you asked to use ${what}. I allow it: go ahead and run it again.`
  const why = message?.trim()
  return `Before the session was interrupted you asked to use ${what}. I denied it${why ? `:\n\n${why}` : '. Do something else instead.'}`
}
