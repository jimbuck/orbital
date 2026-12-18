/**
 * The chat view's shared model: what main streams to the renderer for an
 * agent tab shown as a conversation instead of a terminal. Every driver
 * (Claude Agent SDK, Codex app-server, ACP) normalizes into these types, and
 * the UI reads only these, plus `capabilities` — never the agent's name.
 *
 * Design (docs/research/claude-ui/PROPOSAL.md):
 *  - Items are UPSERTED whole by id (T3 Code's approach). `delta` events are
 *    the only fine-grained ones, and only for streaming text/thinking; the
 *    item they belong to always follows in full once the block completes.
 *  - Main keeps an append-only, sequence-numbered event log per tab. The
 *    renderer (and later a remote client) loads a `ChatSnapshot` and then
 *    applies every `ChatEventEnvelope` with `seq > snapshot.seq`.
 *
 * Types only: imported by main, preload and renderer.
 */

/** Which view an agent tab shows. Persisted on TabConfig.view. */
export type AgentView = 'chat' | 'terminal'

/** Which driver runs a chat session. */
export type ChatDriverKind = 'claude-sdk' | 'codex-app-server' | 'acp'

/** What a driver can do. The UI shows or hides controls from this alone. */
export interface ChatCapabilities {
  streaming: boolean
  /** Accepts images in user input. */
  images: boolean
  /** Asks the UI before running tools (PermissionRequest). */
  permissions: boolean
  planMode: boolean
  interrupt: boolean
  resume: boolean
  setModel: boolean
  /** The reasoning effort can be changed mid-session (per model: ChatModelOption.efforts). */
  setEffort?: boolean
  setPermissionMode: boolean
  slashCommands: boolean
  /** The same session can be reopened in a terminal (the per-tab toggle). */
  terminalView: boolean
  /** The injected Orbital MCP server (show_artifact, open_file) is available. */
  artifacts: boolean
  /** "Publish to claude.ai" can be offered for artifacts. */
  publish: boolean
  /**
   * The conversation can be cut at a message: forked into a new tab from a
   * response, or a stopped message taken back (Edit, Delete).
   */
  fork?: boolean
}

/**
 * 'auto' is Claude Code's classifier mode: a model approves or denies each
 * tool call and only asks the user when it can't decide.
 */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

/** How the session's calls are billed, from `claude auth status` / the key setting. */
export type ChatBilling = 'subscription' | 'api-key' | 'unknown'

export interface ChatImage {
  /** e.g. image/png */
  mediaType: string
  /** base64, no data: prefix */
  data: string
  name?: string
}

export interface SlashCommand {
  name: string
  description?: string
  argumentHint?: string
}

/** How hard the model thinks before it answers (Claude Code's /effort). */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)
}

export interface ChatModelOption {
  id: string
  label: string
  description?: string
  /** The effort levels this model takes. Unset or empty: it has no effort setting. */
  efforts?: EffortLevel[]
}

/** Subscription usage window, from Claude's rate_limit_event. */
export interface RateLimitInfo {
  /** e.g. 'allowed' | 'allowed_warning' | 'rejected' */
  status: string
  /** epoch seconds */
  resetsAt?: number
  /** e.g. 'five_hour' | 'seven_day' */
  type?: string
  /** 0..1 when the driver knows it */
  utilization?: number
}

export interface TurnUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** At API prices. On a subscription this is an estimate only — label it so. */
  costUsd?: number
  durationMs?: number
  /** Tokens in the context window after the turn, when known. */
  contextTokens?: number
  contextWindow?: number
  /** How long the prompt cache the turn wrote lives, when the turn wrote one. */
  cacheTtl?: '5m' | '1h'
  /** The turn compacted the conversation (contextTokens is then what's left). */
  compacted?: boolean
}

/** The session-level facts the header, composer and pickers show. */
export interface ChatSessionInfo {
  tabId: string
  agentId: string
  /** Provider id (claude | codex | ...). */
  provider: string
  driver: ChatDriverKind
  capabilities: ChatCapabilities
  state: 'idle' | 'starting' | 'ready' | 'ended' | 'error'
  /** The agent's conversation id (Claude: the session uuid). */
  sessionId?: string
  model?: string
  models?: ChatModelOption[]
  /** The effort the user picked. Unset: the model's default. */
  effort?: EffortLevel
  permissionMode?: PermissionMode
  /** The modes the picker offers, in order. Unset: every mode the UI knows. */
  permissionModes?: PermissionMode[]
  commands?: SlashCommand[]
  billing?: ChatBilling
  /** Last four chars of the API key in use, when billing is 'api-key'. */
  apiKeyLast4?: string
  /** Agent CLI version, e.g. "2.1.332". */
  version?: string
  cwd?: string
  rateLimit?: RateLimitInfo
  lastTurnUsage?: TurnUsage
  /** Scheduled prompts that wake this session: `/loop`s and scheduled jobs (see ChatLoop). */
  loops?: ChatLoop[]
}

/** One time a loop woke the session, and how that turn went. */
export interface ChatLoopRun {
  startedAt: number
  /** Unset while the run's turn is still going. */
  endedAt?: number
  state?: Exclude<TurnState, 'running'>
  /** The run's last reply, cut short. */
  summary?: string
  /** A self-paced run's own account of the delay it chose next. */
  reason?: string
  /** A self-paced run said nothing changed. */
  noop?: boolean
  costUsd?: number
}

/**
 * A prompt scheduled to wake the session: a `/loop` on an interval or a cron
 * job (`cron`), or a self-paced `/loop` that picks its own next delay each
 * run (`dynamic`). Built from the agent's scheduling tool calls and the job
 * list the session reports after each turn.
 */
export interface ChatLoop {
  /** The scheduler's job id; a self-paced loop is keyed by its prompt. */
  id: string
  kind: 'cron' | 'dynamic'
  /** What runs each time (a self-paced loop's `/loop` input, without the `/loop`). */
  prompt: string
  /** The cron expression, for a cron job. */
  cron?: string
  /** How it reads: "Every minute", "Self-paced". */
  label: string
  /** False for a job that runs once and is gone. */
  recurring: boolean
  /** Saved to disk, so it outlives the session (a session-only job dies with it). */
  durable?: boolean
  createdAt: number
  /** When it next runs, when known. */
  nextRunAt?: number
  /** When a recurring job expires on its own. */
  expiresAt?: number
  state: 'active' | 'stopping' | 'ended'
  /** Why it ended. */
  endedReason?: 'stopped' | 'finished' | 'session-ended' | 'expired'
  endedAt?: number
  /** Most recent first, at most a handful. */
  runs: ChatLoopRun[]
  /** How many times it has run in all. */
  runCount: number
}

export type ToolKind = 'read' | 'edit' | 'exec' | 'search' | 'fetch' | 'mcp' | 'task' | 'todo' | 'other'

export interface ToolOutput {
  text?: string
  images?: ChatImage[]
  isError?: boolean
}

/** A file change a tool made (Edit / MultiEdit / Write / apply_patch). The renderer builds a FileDiff from it. */
export interface ToolEdit {
  /** Absolute or cwd-relative path, as the agent gave it. */
  path: string
  /** Each replacement. For a Write/create, one entry with old '' and new = the whole file. */
  edits: { old: string; new: string }[]
  created?: boolean
}

export interface ArtifactSource {
  /** The HTML to render in the sandboxed frame (always set for html artifacts). */
  html?: string
  /** The local file the artifact was read from, if any (worktree-relative or absolute). */
  file?: string
  /** A URL artifact (opened in a browser tab, never framed). */
  url?: string
  /** A markdown artifact, rendered like an assistant message. */
  markdown?: string
}

interface ItemBase {
  id: string
  /** The tool_use id of the Task/subagent this item ran under, if any. The UI nests it there. */
  parentId?: string
  /** epoch ms */
  createdAt?: number
  /** The agent transcript entry this item came from (Claude: the line's uuid), where known. What a fork or rewind cuts at. */
  lineId?: string
}

export type TurnItem =
  /** `origin` unset reads as 'human' (every item from before it existed). */
  | (ItemBase & {
      kind: 'user'
      text: string
      images?: ChatImage[]
      origin?: ChatOrigin
      /** The loop that sent it (origin 'loop'). */
      loopId?: string
    })
  | (ItemBase & { kind: 'assistant'; markdown: string; final: boolean })
  | (ItemBase & { kind: 'thinking'; text: string; final: boolean })
  | (ItemBase & {
      kind: 'tool'
      tool: string
      toolKind: ToolKind
      status: 'pending' | 'running' | 'ok' | 'error' | 'denied'
      /** One-line summary for the collapsed card, e.g. "src/main/index.ts" or "npm test". */
      title?: string
      input: unknown
      output?: ToolOutput
      edit?: ToolEdit
    })
  | (ItemBase & { kind: 'plan'; entries: { text: string; status: 'pending' | 'active' | 'done' }[] })
  | (ItemBase & {
      kind: 'artifact'
      title: string
      source: ArtifactSource
      /** claude.ai link once published. */
      publishedUrl?: string
    })
  /** Something the user should see inline (a resumed session, an error, a hook block). */
  | (ItemBase & { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string })

export type TurnItemKind = TurnItem['kind']

/**
 * `stale`: asked by a run that has since ended (the app or the tab closed
 * while it waited). The call it was about is gone with that run, so the answer
 * goes to the resumed session as a message, and `{ kind: 'dismiss' }` drops it.
 */
interface MaybeStale {
  stale?: boolean
}

export interface PermissionRequest extends MaybeStale {
  kind: 'permission'
  id: string
  tool: string
  toolUseId?: string
  input: unknown
  /** e.g. "Claude wants to run: npm test" */
  title?: string
  description?: string
  /** Offer an "always allow" button (the driver knows a rule it can add). */
  canAlwaysAllow?: boolean
}

export interface QuestionRequest extends MaybeStale {
  kind: 'question'
  id: string
  questions: {
    question: string
    header?: string
    multiSelect?: boolean
    options: { label: string; description?: string }[]
  }[]
}

export interface PlanApprovalRequest extends MaybeStale {
  kind: 'plan'
  id: string
  /** The proposed plan, markdown. */
  plan: string
}

export type ChatRequest = PermissionRequest | QuestionRequest | PlanApprovalRequest

export type ChatAnswer =
  | { kind: 'permission'; decision: 'allow' | 'allow_always' | 'deny'; message?: string }
  /** question text → chosen label(s) (comma-joined for multiSelect) or free text */
  | { kind: 'question'; answers: Record<string, string> }
  | { kind: 'plan'; approve: boolean; mode?: PermissionMode; feedback?: string }
  /** Drop a stale request without answering it (see MaybeStale). */
  | { kind: 'dismiss' }

export type TurnState = 'running' | 'done' | 'interrupted' | 'error'

export type ChatEvent =
  /** Session facts changed (merge into ChatSessionInfo). */
  | { t: 'session'; info: Partial<Omit<ChatSessionInfo, 'tabId'>> }
  | { t: 'turn'; turnId: string; state: TurnState; usage?: TurnUsage; error?: string }
  /** Upsert by item.id. */
  | { t: 'item'; item: TurnItem }
  /** Append streaming text to an assistant/thinking item (create it empty if unseen). */
  | { t: 'delta'; itemId: string; kind: 'assistant' | 'thinking'; text: string; parentId?: string }
  | { t: 'request'; req: ChatRequest }
  /** A request was answered or withdrawn. */
  | { t: 'request-done'; id: string }
  /** Drop every item (a /clear, or history rebuilt from the transcript). */
  | { t: 'reset'; items?: TurnItem[] }

/**
 * A conversation a worktree can pick up again: an agent tab Orbital closed
 * (with its chat as it stood), or a Claude session in the worktree's folder
 * that no tab holds (started in a terminal, or closed before Orbital kept them).
 */
export interface ResumableSession {
  /** `closed:<id>` or `claude:<agentId>:<sessionId>`; what resumeSession takes. */
  key: string
  source: 'closed' | 'claude'
  title: string
  /** When it was closed, or (Claude) last written; ms since the epoch. */
  at: number
  /** The agent profile it runs under, and its provider. */
  agentId: string
  agentName: string
  provider: string
  /** Messages the user sent (closed chats). */
  messages?: number
  /** Transcript size in bytes (Claude sessions). */
  size?: number
  /** Git branch at its last turn (Claude sessions), when it says. */
  branch?: string
}

export interface ChatEventEnvelope {
  tabId: string
  seq: number
  event: ChatEvent
}

export interface ChatSnapshot {
  tabId: string
  /** Apply envelopes with seq greater than this. */
  seq: number
  session: ChatSessionInfo
  /** The running turn, or how the last one ended (with its usage) until the next starts. */
  turn: { turnId: string; state: TurnState; usage?: TurnUsage; error?: string } | null
  items: TurnItem[]
  requests: ChatRequest[]
}

/**
 * Who a user message really came from: the human at the composer, Orbital
 * starting a delegated child on its brief, a parent steering a child, or
 * Orbital delivering reports from an agent's children, Orbital compacting an
 * idle conversation before its prompt cache expires, a scheduled loop waking
 * the session, or Orbital asking the agent to stop a loop. Lets the chat draw
 * agent traffic as its own item, and auto-report tell a turn the human typed
 * from one its parent asked for.
 */
/**
 * Who a user message came from. 'wizard-context' is where a wizard stands,
 * which Orbital sends ahead of each message typed in the wizard's own chat.
 */
export type ChatOrigin = 'human' | 'delegation-brief' | 'steer' | 'agent-update' | 'idle-compact' | 'loop' | 'loop-control' | 'wizard-context'

/**
 * Where a file reference in a reply points: a file in one of Orbital's
 * checkouts (opened in a file tab there), or a file outside all of them.
 */
export type ChatPathTarget = { worktreeId: string; path: string } | { external: string }

export interface ChatInput {
  text: string
  images?: ChatImage[]
  /** Unset means 'human'. */
  origin?: ChatOrigin
  /**
   * Sent ahead of `text` in the same message, each shown as a user item of
   * its own: the agent updates that were waiting when the human sent. One
   * message keeps it one turn on every driver (Codex and ACP refuse a second
   * send mid-turn).
   */
  preamble?: { origin: ChatOrigin; text: string }[]
}

/** Result of asking to flip a tab between chat and terminal. */
export type ChatViewSwitch =
  | { ok: true }
  /** A turn is running or a request is pending; call again with force to interrupt and switch. */
  | { ok: false; reason: 'busy' }
  /** This agent has no chat driver, or its setup check failed. */
  | { ok: false; reason: 'unsupported'; message: string }

/** Per-profile readiness for the chat view (claude --version, auth status, a tiny call). */
export interface AgentSetupStatus {
  agentId: string
  ok: boolean
  /** What the user must do: install / log in (or fix the key) / wait / look at the error. */
  stage: 'ok' | 'missing' | 'logged_out' | 'rate_limited' | 'timeout' | 'failed' | 'unsupported'
  message: string
  version?: string
  billing?: ChatBilling
  /** e.g. 'max' | 'pro' — from auth status, when on a subscription. */
  subscriptionType?: string
  apiKeyLast4?: string
  /** epoch ms */
  checkedAt: number
}

/** What the renderer may know about a profile's stored API key. Never the key. */
export interface ApiKeyStatus {
  set: boolean
  last4?: string
  /** safeStorage is unavailable on this machine, so keys can't be stored. */
  unavailable?: boolean
}
