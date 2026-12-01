/**
 * The subset of Codex's app-server protocol the chat driver uses, written by
 * hand from the schema `codex app-server generate-ts` emits (as vendored by
 * T3 Code at codex-rs/app-server-protocol). Every field the driver reads is
 * treated as optional at runtime: Codex adds and renames fields between
 * releases, and a missing one must degrade, not throw.
 */

export type CodexAskForApproval = 'untrusted' | 'on-failure' | 'on-request' | 'never'
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type CodexSandboxPolicy =
  | { type: 'readOnly' }
  | { type: 'workspaceWrite'; writableRoots?: string[]; networkAccess?: boolean }
  | { type: 'dangerFullAccess' }

export interface CodexInitializeParams {
  clientInfo: { name: string; title?: string; version: string }
  capabilities?: { experimentalApi?: boolean; optOutNotificationMethods?: string[] }
}

export interface CodexThreadStartParams {
  cwd?: string
  model?: string
  approvalPolicy?: CodexAskForApproval
  sandbox?: CodexSandboxMode
  developerInstructions?: string
  /** Dotted config.toml overrides, e.g. `mcp_servers.orbital`. */
  config?: Record<string, unknown>
  threadSource?: 'user'
}

export interface CodexThreadResumeParams extends Omit<CodexThreadStartParams, 'threadSource'> {
  threadId: string
  excludeTurns?: boolean
}

export interface CodexThreadStartResponse {
  thread?: { id?: string }
  model?: string
  cwd?: string
  reasoningEffort?: string | null
}

export type CodexUserInput =
  | { type: 'text'; text: string }
  | { type: 'image'; url: string }
  | { type: 'localImage'; path: string }

export interface CodexTurnStartParams {
  threadId: string
  input: CodexUserInput[]
  cwd?: string
  model?: string
  approvalPolicy?: CodexAskForApproval
  sandboxPolicy?: CodexSandboxPolicy
  summary?: 'auto' | 'concise' | 'detailed' | 'none'
}

export interface CodexTurn {
  id?: string
  status?: 'completed' | 'interrupted' | 'failed' | 'inProgress'
  error?: CodexTurnError | null
  durationMs?: number | null
}

export interface CodexTurnError {
  message?: string
  additionalDetails?: string | null
  codexErrorInfo?: unknown
}

export type CodexItemStatus = 'inProgress' | 'completed' | 'failed' | 'declined'

export interface CodexFileUpdateChange {
  path: string
  diff: string
  kind?: { type?: 'add' | 'delete' | 'update'; move_path?: string | null }
}

export type CodexThreadItem =
  | { type: 'userMessage'; id: string }
  | { type: 'agentMessage'; id: string; text?: string }
  | { type: 'reasoning'; id: string; summary?: string[]; content?: string[] }
  | { type: 'plan'; id: string; text?: string }
  | {
      type: 'commandExecution'
      id: string
      command?: string
      cwd?: string
      status?: CodexItemStatus
      aggregatedOutput?: string | null
      exitCode?: number | null
      durationMs?: number | null
    }
  | { type: 'fileChange'; id: string; changes?: CodexFileUpdateChange[]; status?: CodexItemStatus }
  | {
      type: 'mcpToolCall'
      id: string
      server?: string
      tool?: string
      arguments?: unknown
      status?: 'inProgress' | 'completed' | 'failed'
      result?: { content?: unknown[]; structuredContent?: unknown } | null
      error?: { message?: string } | null
    }
  | {
      type: 'dynamicToolCall'
      id: string
      tool?: string
      arguments?: unknown
      status?: 'inProgress' | 'completed' | 'failed'
      success?: boolean | null
      contentItems?: unknown[] | null
    }
  | { type: 'webSearch'; id: string; query?: string }
  | { type: 'imageView'; id: string; path?: string }
  | { type: 'contextCompaction'; id: string }

export interface CodexTokenUsageBreakdown {
  inputTokens?: number
  cachedInputTokens?: number
  cacheWriteInputTokens?: number
  outputTokens?: number
  reasoningOutputTokens?: number
  totalTokens?: number
}

export interface CodexTokenUsage {
  last?: CodexTokenUsageBreakdown
  total?: CodexTokenUsageBreakdown
  modelContextWindow?: number | null
}

export interface CodexPlanStep {
  step?: string
  status?: 'pending' | 'inProgress' | 'completed'
}

/** v2 approvals: `item/commandExecution/requestApproval`. */
export interface CodexCommandApprovalParams {
  threadId?: string
  turnId?: string
  itemId?: string
  command?: string | null
  cwd?: string | null
  reason?: string | null
}

/** v2 approvals: `item/fileChange/requestApproval`. */
export interface CodexFileChangeApprovalParams {
  threadId?: string
  turnId?: string
  itemId?: string
  reason?: string | null
  grantRoot?: string | null
}

export type CodexApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'

/** v1 approvals (`execCommandApproval`, `applyPatchApproval`), still sent by some builds. */
export type CodexReviewDecision = 'approved' | 'approved_for_session' | 'denied' | 'abort'

export interface CodexLegacyExecApprovalParams {
  callId?: string
  command?: string[]
  cwd?: string
  reason?: string | null
}

export interface CodexLegacyPatchApprovalParams {
  callId?: string
  fileChanges?: Record<string, unknown>
  reason?: string | null
  grantRoot?: string | null
}
