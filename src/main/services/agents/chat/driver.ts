/**
 * The seam between ChatSessionService and the processes that run an agent
 * conversation. One driver instance runs one tab's session. Drivers translate
 * their agent's protocol (Agent SDK messages, Codex app-server JSON-RPC, ACP)
 * into the normalized ChatEvent stream from @shared/chat; the service owns the
 * event log, sequence numbers, status and IPC.
 *
 * Rules every driver follows:
 *  - Emit items by stable id and re-emit the WHOLE item on change (upsert).
 *  - Use `delta` only for streaming assistant/thinking text, and always follow
 *    the deltas with the completed item (final: true).
 *  - Emit `{ t: 'turn', state: 'running' }` when a turn starts and exactly one
 *    terminal turn state ('done' | 'interrupted' | 'error') when it ends. A turn
 *    that was interrupted reports 'interrupted' even if the agent says success.
 *  - Emit a `request` for anything the user must answer, and `request-done`
 *    once it is answered (by respond()) or withdrawn (interrupt, stop).
 *  - Never throw from the event listener path; report failures as a turn
 *    'error' plus a notice item.
 *  - Never read, store or log credentials. Env comes in ready-made.
 */
import type {
  ChatAnswer,
  ChatCapabilities,
  ChatDriverKind,
  ChatEvent,
  ChatInput,
  EffortLevel,
  PermissionMode,
  SlashCommand,
  TurnItem
} from '@shared/chat'
import type { LoopSignal } from './loops'

/**
 * The user items a send shows: one per preamble entry, then the message
 * itself, each with its origin (left off for 'human', which is what unset
 * means). Shared so every driver records origins the same way. `lineId` is
 * the transcript entry the message will be written as, when the driver chose it.
 */
export function userItemsFor(input: ChatInput, nextId: () => string, now: number, lineId?: string): TurnItem[] {
  const items: TurnItem[] = (input.preamble ?? [])
    .filter((p) => p.text)
    .map((p) => ({ kind: 'user', id: nextId(), text: p.text, ...(p.origin !== 'human' ? { origin: p.origin } : {}), createdAt: now }))
  const origin = input.origin && input.origin !== 'human' ? { origin: input.origin } : {}
  items.push({
    kind: 'user',
    id: nextId(),
    text: input.text,
    ...(input.images?.length ? { images: input.images } : {}),
    ...origin,
    createdAt: now,
    ...(lineId ? { lineId } : {})
  })
  return items
}

/** The text the agent receives for a send: the preamble, then the message. */
export function agentTextOf(input: ChatInput): string {
  return [...(input.preamble ?? []).map((p) => p.text), input.text].filter(Boolean).join('\n\n')
}

/** An MCP server the session should have, beyond the agent's own config. */
export type ChatMcpServer =
  | { name: string; type: 'http'; url: string; headers?: Record<string, string> }
  | { name: string; type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }

export interface ChatStartOptions {
  tabId: string
  agentId: string
  cwd: string
  /** Extra directories the agent may reach (project member repos). */
  addDirs?: string[]
  /** Fresh, fully built child env (see claude-sdk.ts buildChildEnv). The driver may mutate its own copy. */
  env: Record<string, string>
  /** The executable to run (resolved from the profile / repo / PATH). */
  execPath?: string
  /** Extra CLI args from the profile. Drivers pass only those they can validate. */
  profileArgs?: string[]
  /** Continue this conversation, or start a new one under this id. */
  session?: { id: string; resume: boolean }
  /** Text appended to the agent's system prompt (Orbital's briefing + artifact guidance). */
  appendSystemPrompt?: string
  model?: string
  effort?: EffortLevel
  permissionMode?: PermissionMode
  /**
   * Tools refused without asking anyone, with the message the agent gets back:
   * a delegated child can't put AskUserQuestion or ExitPlanMode to a human.
   * Drivers whose agent has no such tools ignore it.
   */
  deniedTools?: Record<string, string>
  mcpServers?: ChatMcpServer[]
  /** The agent CLI's version, when a setup check has seen it. */
  cliVersion?: string
  /**
   * What the session shows of its scheduled prompts (`/loop`, cron jobs):
   * jobs made, cancelled and listed, and prompts it runs that nobody sent.
   * Drivers whose agent schedules nothing never call it.
   */
  onLoopSignal?: (signal: LoopSignal) => void
}

export interface AgentDriver {
  readonly kind: ChatDriverKind
  readonly capabilities: ChatCapabilities
  /** Spawn/connect. Resolves once the agent accepts input (it may still be starting its session). */
  start(opts: ChatStartOptions): Promise<void>
  /** Queue a user message. Starts a turn. */
  send(input: ChatInput): Promise<void>
  /** Stop the running turn. Resolves when the turn has ended. Safe to call when idle. */
  interrupt(): Promise<void>
  respond(requestId: string, answer: ChatAnswer): Promise<void>
  setModel?(model: string): Promise<void>
  /** Null goes back to the model's default effort. */
  setEffort?(effort: EffortLevel | null): Promise<void>
  setPermissionMode?(mode: PermissionMode): Promise<void>
  /**
   * Let the next call of `tool` with exactly `input` through without asking,
   * once: the user already allowed it on a prompt a previous run never got
   * the answer to.
   */
  preApprove?(tool: string, input: unknown): void
  commands?(): Promise<SlashCommand[]>
  /** End the session and wait for the child process to exit. Idempotent. */
  stop(): Promise<void>
  /** Subscribe to normalized events. Returns an unsubscribe. */
  on(listener: (e: ChatEvent) => void): () => void
}

/** Makes a driver for a profile's provider, or null when that provider has no chat support. */
export type DriverFactory = (provider: string) => AgentDriver | null
