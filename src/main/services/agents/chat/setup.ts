/**
 * Per-profile readiness check for the chat view: is Claude Code installed, how
 * is this profile billed, and does a real call go through? The chat view stays
 * off, with the reason shown, until it passes, so chat never fails halfway
 * through a first message.
 *
 * Steps (claude-integration skill §6):
 *  1. resolve the profile's `claude` and run `claude --version`  → `missing`
 *  2. `claude auth status` (identity fields dropped)              → billing / `logged_out`
 *  3. a tiny isolated call on haiku through the SDK               → `logged_out` / `rate_limited` / `timeout` / `failed`
 *
 * Signing in stays Claude Code's own: a logged-out profile is told to run
 * `claude` and `/login` in a terminal. Orbital never offers a login flow.
 *
 * Results are cached per profile in memory; `refresh` re-runs, concurrent
 * checks for the same profile share one run, and every finished check is
 * reported through onAgentSetupChanged. A check of another executable than the
 * profile's own (a repo's override, see CheckOptions.execPath) is cached apart
 * and not reported: the renderer shows the profile's status.
 */
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentSetupStatus, ChatBilling } from '@shared/chat'
import { SUPPORTED_AGENTS, findAgentConfig, type AgentConfig } from '@shared/types'
import { logger } from '../../logger'
import { getSettings } from '../../settings'
import { agentProfileDir, defaultProfileDir } from '../profiles'
import { expandUserPath } from '../user-path'
import { getApiKey } from './api-keys'
import {
  buildChildEnv,
  claudeAuthStatus,
  loadClaudeSdk,
  resolveClaudeLaunch,
  type ClaudeAuthStatus,
  type ClaudeLaunch
} from './claude-sdk'
import { hasChatDriver } from './drivers'

export type SdkQuery = (args: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

/** Everything the check touches outside this module, injectable for tests. */
export interface SetupDeps {
  findAgent(agentId: string): AgentConfig | undefined
  apiKey(agentId: string): string | null
  resolveLaunch(execPath: string | undefined): Promise<ClaudeLaunch>
  /** `claude --version` stdout. Rejects when it can't run. */
  version(launch: ClaudeLaunch, env: Record<string, string>): Promise<string>
  authStatus(launch: ClaudeLaunch, env: Record<string, string>): Promise<ClaudeAuthStatus>
  query(): Promise<SdkQuery>
  baseEnv(): NodeJS.ProcessEnv
  clientApp(): string
  /** An empty working directory for the probe call, so there is nothing to discover. */
  probeDir(): string
  /** Whether Orbital has a chat driver for the provider. */
  hasChatDriver(provider: string): boolean
  timeoutMs: number
  now(): number
}

/** A non-Claude provider's own check. See registerSetupCheck. */
export type ProviderSetupCheck = (agent: AgentConfig, opts: { deep: boolean }) => Promise<AgentSetupStatus>

export interface CheckOptions {
  /** Re-run instead of returning the cached result. */
  refresh?: boolean
  /** Include the real (billed, tiny) call. Default true; false for a cheap install + auth check. */
  deep?: boolean
  /**
   * The executable a session will actually run, when that may differ from the
   * profile's own (a repo's agentExecPath overrides it). Main passes it so its
   * gating and the CLI version it reads come from the right binary.
   */
  execPath?: string
}

const PROBE_MODEL = 'haiku'
const PROBE_PROMPT = 'Reply with the single word OK.'
const PROBE_SYSTEM = 'This is a connectivity check. You have no tools. Reply with the single word OK and nothing else.'

const INSTALL_HINT = 'Install Claude Code from claude.com/claude-code, or set its path in Settings → Agent.'
const LOGIN_HINT = 'Run `claude` and `/login` in a terminal, then check again.'

/** Strip anything shaped like a key or token before text reaches the UI or the log. */
export function redactSecrets(text: string): string {
  return text.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-…')
}

/** The last bit of stderr, on one line, for the setup message. */
function excerpt(text: string, max = 240): string {
  const flat = redactSecrets(text).replace(/\s+/g, ' ').trim()
  return flat.length > max ? `…${flat.slice(-max)}` : flat
}

/** The profile's config dir, with launch.ts's precedence: its own dir, then an env override, then the default. */
function profileConfigDir(agent: AgentConfig): string {
  if (agent.configDir) return agentProfileDir(agent)
  const envVar = SUPPORTED_AGENTS.find((a) => a.id === agent.provider)?.configDirEnvVar
  return expandUserPath((envVar && agent.env?.[envVar]) ?? '') || defaultProfileDir(agent.provider)
}

function childEnv(deps: SetupDeps, agent: AgentConfig, apiKey: string | null): Record<string, string> {
  // buildChildEnv keeps the resolved dir over a duplicate in the profile's env.
  return buildChildEnv({
    base: deps.baseEnv(),
    configDir: profileConfigDir(agent),
    profileEnv: agent.env,
    apiKey: apiKey ?? undefined,
    clientApp: deps.clientApp()
  })
}

type Failure = Pick<AgentSetupStatus, 'stage' | 'message'>

/**
 * Sort a failed probe by what the user has to do. The SDK's structured signals
 * (assistant `error`, result `api_error_status`) come first; matching stderr or
 * the error text is the fallback.
 */
export function classifyProbeFailure(
  signal: { assistantError?: string; apiStatus?: number | null; text: string },
  apiKeyLast4: string | undefined
): Failure {
  const loggedOut = (): Failure => ({
    stage: 'logged_out',
    message: apiKeyLast4
      ? `The API key ending ${apiKeyLast4} was not accepted. Check it in Settings, or remove it to use the profile's Claude login.`
      : `This profile isn't signed in to Claude Code. ${LOGIN_HINT}`
  })
  const rateLimited = (): Failure => ({
    stage: 'rate_limited',
    message: 'Claude is rate limited or overloaded right now. Wait a bit and check again.'
  })
  const failed = (lead: string): Failure => {
    const detail = excerpt(signal.text)
    return { stage: 'failed', message: detail ? `${lead}: ${detail}` : lead }
  }

  switch (signal.assistantError) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'cloud_credential_error':
      return loggedOut()
    case 'rate_limit':
    case 'overloaded':
      return rateLimited()
    case 'billing_error':
      return failed(
        apiKeyLast4 ? `The API key ending ${apiKeyLast4} has a billing problem` : 'Claude reported a billing problem'
      )
    case 'account_on_hold':
    case 'verification_required':
      return failed('Claude reported a problem with the account')
  }
  const status = signal.apiStatus ?? undefined
  if (status === 401 || status === 403) return loggedOut()
  if (status === 429 || status === 529) return rateLimited()

  const text = signal.text
  if (/\b(ENOENT|EACCES)\b|spawn .* (ENOENT|EACCES)/i.test(text)) {
    return { stage: 'missing', message: `Claude Code couldn't be started. ${INSTALL_HINT}` }
  }
  if (/invalid (x-)?api[ -]?key|\b401\b|authentication|not logged in|\/login|oauth token/i.test(text)) return loggedOut()
  if (/\b(429|529)\b|rate.?limit|usage limit|overloaded/i.test(text)) return rateLimited()
  return failed('The test call to Claude failed')
}

function billingOf(auth: ClaudeAuthStatus, apiKey: string | null): ChatBilling {
  if (apiKey) return 'api-key'
  if (auth.billing === 'subscription') return 'subscription'
  if (auth.billing === 'api') return 'api-key'
  return 'unknown'
}

function readyMessage(billing: ChatBilling, subscriptionType: string | undefined, last4: string | undefined): string {
  if (last4) return `Ready. Using the API key ending ${last4}, which takes precedence over the profile's Claude login.`
  if (billing === 'subscription') {
    return subscriptionType ? `Ready. Using your Claude subscription (${subscriptionType}).` : 'Ready. Using your Claude subscription.'
  }
  if (billing === 'api-key') return "Ready. Billed to an API key from the profile's own configuration."
  return 'Ready.'
}

/** The tiny real call: isolated (no settings, tools, MCP or saved session), short timeout. */
async function probe(
  deps: SetupDeps,
  launch: ClaudeLaunch,
  env: Record<string, string>,
  apiKeyLast4: string | undefined
): Promise<Failure | null> {
  const abortController = new AbortController()
  const stderr: string[] = []
  const options: Options = {
    pathToClaudeCodeExecutable: launch.path,
    ...(launch.kind === 'js' ? { executable: 'node' as const } : {}),
    env,
    cwd: deps.probeDir(),
    model: PROBE_MODEL,
    systemPrompt: PROBE_SYSTEM,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    extraArgs: { 'disable-slash-commands': null },
    persistSession: false,
    maxTurns: 1,
    abortController,
    stderr: (data) => {
      stderr.push(data)
    }
  }

  const run = async (): Promise<Failure | null> => {
    const query = await deps.query()
    let assistantError: string | undefined
    for await (const msg of query({ prompt: PROBE_PROMPT, options })) {
      if (msg.type === 'assistant' && msg.error) assistantError = msg.error
      if (msg.type !== 'result') continue
      if (msg.subtype === 'success' && !msg.is_error && !assistantError) return null
      const text = [
        msg.subtype === 'success' ? msg.result : msg.errors.join('\n'),
        stderr.join('')
      ]
        .filter(Boolean)
        .join('\n')
      return classifyProbeFailure({ assistantError, apiStatus: msg.subtype === 'success' ? msg.api_error_status : undefined, text }, apiKeyLast4)
    }
    // The stream ended without a result: the process died. stderr says why.
    return classifyProbeFailure({ assistantError, text: stderr.join('') || 'Claude Code exited without a result' }, apiKeyLast4)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), deps.timeoutMs)
  })
  const running = run().catch((err: unknown) =>
    classifyProbeFailure(
      { text: [err instanceof Error ? err.message : String(err), stderr.join('')].join('\n') },
      apiKeyLast4
    )
  )
  try {
    const outcome = await Promise.race([running, timeout])
    if (outcome === 'timeout') {
      abortController.abort()
      // The abandoned run rejects once aborted; it was already caught above.
      return {
        stage: 'timeout',
        message: `The test call to Claude didn't answer within ${Math.round(deps.timeoutMs / 1000)}s. Check your connection and try again.`
      }
    }
    if (outcome) logger.warn('chat setup: probe failed', { stage: outcome.stage, stderr: redactSecrets(stderr.join('')).slice(-4000) })
    return outcome
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One small call to Claude under an agent profile, isolated like the probe
 * (no tools, settings, MCP servers or saved session), for Orbital's own
 * housekeeping: naming sessions. Resolves with the reply's text; rejects on
 * a failure or after `timeoutMs`.
 */
export async function isolatedClaudeCall(
  agentId: string,
  call: { model: string; system: string; prompt: string; timeoutMs?: number }
): Promise<string> {
  const agent = deps.findAgent(agentId)
  if (!agent || agent.provider !== 'claude') throw new Error(`'${agentId}' is not a Claude profile`)
  const launch = await deps.resolveLaunch(agent.execPath)
  const env = childEnv(deps, agent, deps.apiKey(agentId))
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), call.timeoutMs ?? 60_000)
  const options: Options = {
    pathToClaudeCodeExecutable: launch.path,
    ...(launch.kind === 'js' ? { executable: 'node' as const } : {}),
    env,
    cwd: deps.probeDir(),
    model: call.model,
    systemPrompt: call.system,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    extraArgs: { 'disable-slash-commands': null },
    persistSession: false,
    maxTurns: 1,
    abortController
  }
  try {
    const query = await deps.query()
    for await (const msg of query({ prompt: call.prompt, options })) {
      if (msg.type !== 'result') continue
      if (msg.subtype === 'success' && !msg.is_error) return msg.result
      throw new Error(redactSecrets(msg.subtype === 'success' ? msg.result : msg.errors.join('\n')) || 'the call failed')
    }
    throw new Error('Claude Code exited without a result')
  } finally {
    clearTimeout(timer)
  }
}

export async function runClaudeCheck(
  deps: SetupDeps,
  agent: AgentConfig,
  deep: boolean,
  execPath: string | undefined = agent.execPath
): Promise<AgentSetupStatus> {
  const base = { agentId: agent.id, checkedAt: deps.now() }

  let launch: ClaudeLaunch
  try {
    launch = await deps.resolveLaunch(execPath)
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    return { ...base, ok: false, stage: 'missing', message: `${why} ${INSTALL_HINT}`.trim() }
  }

  // Every step runs with the env the chat will use (key included), so auth
  // status reports what a real session would see.
  const apiKey = deps.apiKey(agent.id)
  const last4 = apiKey ? apiKey.slice(-4) : undefined

  let version: string
  try {
    version = (await deps.version(launch, childEnv(deps, agent, apiKey))).trim().split(/\s+/)[0] ?? ''
  } catch (err) {
    const why = excerpt(err instanceof Error ? err.message : String(err))
    return {
      ...base,
      ok: false,
      stage: 'missing',
      message: `Found Claude Code at ${launch.path}, but \`claude --version\` failed${why ? `: ${why}` : ''}. ${INSTALL_HINT}`
    }
  }

  const auth = await deps.authStatus(launch, childEnv(deps, agent, apiKey))
  const billing = billingOf(auth, apiKey)
  const facts = {
    version: version || undefined,
    billing,
    ...(billing === 'subscription' && auth.subscriptionType ? { subscriptionType: auth.subscriptionType } : {}),
    ...(last4 ? { apiKeyLast4: last4 } : {})
  }
  if (!apiKey && !auth.loggedIn) {
    return { ...base, ...facts, ok: false, stage: 'logged_out', message: `This profile isn't signed in to Claude Code. ${LOGIN_HINT}` }
  }

  if (deep) {
    // Fresh env per call: the SDK mutates the object it is given.
    const failure = await probe(deps, launch, childEnv(deps, agent, apiKey), last4)
    if (failure) return { ...base, ...facts, ok: false, ...failure, checkedAt: deps.now() }
  }
  return { ...base, ...facts, ok: true, stage: 'ok', message: readyMessage(billing, auth.subscriptionType, last4), checkedAt: deps.now() }
}

// ---- default (Electron) deps ----

function runVersion(launch: ClaudeLaunch, env: Record<string, string>): Promise<string> {
  const [file, args] = launch.kind === 'js' ? [process.execPath, [launch.path]] : [launch.path, []]
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args, '--version'],
      { env: launch.kind === 'js' ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env, windowsHide: true, timeout: 15_000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr || err.message)))
        else resolve(String(stdout))
      }
    )
  })
}

const electronDeps: SetupDeps = {
  findAgent: (agentId) => findAgentConfig(getSettings().agents, agentId),
  apiKey: getApiKey,
  resolveLaunch: (execPath) => resolveClaudeLaunch(execPath),
  version: runVersion,
  authStatus: claudeAuthStatus,
  query: async () => (await loadClaudeSdk()).query as SdkQuery,
  baseEnv: () => process.env,
  clientApp: () => `orbital/${app.getVersion()}`,
  probeDir: () => {
    const dir = join(app.getPath('userData'), 'agent-chat', 'setup-probe')
    mkdirSync(dir, { recursive: true })
    return dir
  },
  hasChatDriver,
  timeoutMs: 45_000,
  now: () => Date.now()
}

// ---- cache, dedupe, notify ----

interface Cached {
  status: AgentSetupStatus
  deep: boolean
}

let deps: SetupDeps = electronDeps
/** Keyed by setupKey: the profile id, plus the executable when it isn't the profile's own. */
const cache = new Map<string, Cached>()
const inflight = new Map<string, Promise<AgentSetupStatus>>()
const listeners = new Set<(s: AgentSetupStatus) => void>()
const providerChecks = new Map<string, ProviderSetupCheck>()
/** Bumped by invalidate, so a run already in flight can't cache a stale answer. */
const generations = new Map<string, number>()

/**
 * Extension point for other providers' drivers (Codex app-server, ACP): a
 * provider with a registered check gets it; one with a chat driver but no
 * check is let through unchecked; one with neither is `unsupported`.
 */
export function registerSetupCheck(provider: string, check: ProviderSetupCheck): void {
  providerChecks.set(provider, check)
}

/** Swap the deps (tests); pass null to restore the Electron ones. Clears the cache. */
export function setSetupDepsForTests(next: Partial<SetupDeps> | null): void {
  deps = next ? { ...electronDeps, ...next } : electronDeps
  cache.clear()
  inflight.clear()
  providerChecks.clear()
  generations.clear()
}

/** The executable to check when it isn't the profile's own, else undefined. */
function overrideOf(agentId: string, execPath: string | undefined): string | undefined {
  return execPath && execPath !== deps.findAgent(agentId)?.execPath ? execPath : undefined
}

function setupKey(agentId: string, override: string | undefined): string {
  return override ? `${agentId}\0path\0${override}` : agentId
}

async function runCheck(agentId: string, deep: boolean, override: string | undefined): Promise<AgentSetupStatus> {
  const agent = deps.findAgent(agentId)
  if (!agent) {
    return { agentId, ok: false, stage: 'failed', message: `No agent profile '${agentId}' is configured.`, checkedAt: deps.now() }
  }
  if (agent.provider === 'claude') return runClaudeCheck(deps, agent, deep, override ?? agent.execPath)
  const check = providerChecks.get(agent.provider)
  if (check) return check(agent, { deep })
  if (deps.hasChatDriver(agent.provider)) {
    // No check of its own yet: let the chat open, and let the session report
    // whatever is wrong when it starts.
    return {
      agentId,
      ok: true,
      stage: 'ok',
      message: "Chat for this agent is experimental and isn't checked ahead of time. Any problem shows when the session starts.",
      checkedAt: deps.now()
    }
  }
  return {
    agentId,
    ok: false,
    stage: 'unsupported',
    message: 'Chat is not available for this agent yet. Use the terminal view.',
    checkedAt: deps.now()
  }
}

/**
 * The profile's setup status: the cached one unless `refresh`, else a new run.
 * A cached cheap (non-deep) result doesn't answer a deep request.
 */
export function checkAgentSetup(agentId: string, opts: CheckOptions = {}): Promise<AgentSetupStatus> {
  const deep = opts.deep ?? true
  const override = overrideOf(agentId, opts.execPath)
  const cacheKey = setupKey(agentId, override)
  const hit = cache.get(cacheKey)
  if (!opts.refresh && hit && (hit.deep || !deep)) return Promise.resolve(hit.status)
  const key = `${cacheKey}\0${deep ? 'deep' : 'cheap'}`
  const running = inflight.get(key) ?? (deep ? undefined : inflight.get(`${cacheKey}\0deep`))
  if (running) return running

  const generation = generations.get(agentId) ?? 0
  const p = runCheck(agentId, deep, override)
    .catch((err: unknown): AgentSetupStatus => {
      logger.error('chat setup: check threw', { agentId, error: redactSecrets(String(err)) })
      return {
        agentId,
        ok: false,
        stage: 'failed',
        message: `The setup check failed: ${excerpt(err instanceof Error ? err.message : String(err))}`,
        checkedAt: deps.now()
      }
    })
    .then((status) => {
      // A run that started before an invalidate (say, the key changed) answers
      // its own callers but must not become the cached truth.
      if ((generations.get(agentId) ?? 0) !== generation) return status
      cache.set(cacheKey, { status, deep })
      // The renderer shows the profile's status; another binary's is main's own business.
      if (override) return status
      for (const cb of listeners) {
        try {
          cb(status)
        } catch (err) {
          logger.warn('chat setup: listener threw', { error: String(err) })
        }
      }
      return status
    })
    .finally(() => {
      if (inflight.get(key) === p) inflight.delete(key)
    })
  inflight.set(key, p)
  return p
}

/** The cached status, for the profile's own executable or for `execPath` (see CheckOptions.execPath). */
export function cachedAgentSetup(agentId: string, execPath?: string): AgentSetupStatus | undefined {
  return cache.get(setupKey(agentId, overrideOf(agentId, execPath)))?.status
}

/** Forget a profile's results (its API key or settings changed), so the next check re-runs. */
export function invalidateAgentSetup(agentId: string): void {
  for (const key of [...cache.keys()]) if (key === agentId || key.startsWith(`${agentId}\0`)) cache.delete(key)
  generations.set(agentId, (generations.get(agentId) ?? 0) + 1)
  for (const key of [...inflight.keys()]) if (key.startsWith(`${agentId}\0`)) inflight.delete(key)
}

export function onAgentSetupChanged(cb: (s: AgentSetupStatus) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
