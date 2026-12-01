/**
 * Launching Claude Code through the Claude Agent SDK for the chat view.
 *
 * The SDK drives the user's OWN installed `claude` (never a bundled binary) over
 * stream-json, with the full Claude Code harness loaded: the `claude_code`
 * system-prompt preset and the user/project/local setting sources, so CLAUDE.md,
 * skills, hooks, MCP servers and the profile's login all apply, the same as the
 * terminal tab. Sign-in stays Claude Code's own: Orbital never reads, stores or
 * passes claude.ai credentials. See docs/research/claude-ui/PROPOSAL.md.
 *
 * Everything here runs in the main process; the renderer never sees the SDK.
 */
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join } from 'node:path'
import type { Options, SDKMessage, CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { resolveExecutable } from '../executable'

export type ClaudeSdk = typeof import('@anthropic-ai/claude-agent-sdk')

let sdkPromise: Promise<ClaudeSdk> | null = null

/**
 * The SDK is ESM-only and Orbital's main bundle is CommonJS, so it is loaded
 * with a real dynamic import (kept as `import()` by the bundler) on first use.
 */
export function loadClaudeSdk(): Promise<ClaudeSdk> {
  sdkPromise ??= import('@anthropic-ai/claude-agent-sdk')
  return sdkPromise
}

let sdkVersionCache: string | null | undefined

/**
 * The installed SDK's version, read from its package.json (which the package's
 * `exports` don't expose, so it is found beside the resolved entry point).
 * Undefined when it can't be read; only used for a log line and a drift notice.
 */
export function claudeSdkVersion(): string | undefined {
  if (sdkVersionCache === undefined) {
    try {
      const entry = require.resolve('@anthropic-ai/claude-agent-sdk')
      const pkg = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as { version?: unknown }
      sdkVersionCache = typeof pkg.version === 'string' ? pkg.version : null
    } catch {
      sdkVersionCache = null
    }
  }
  return sdkVersionCache ?? undefined
}

/** How the SDK should start Claude Code. */
export type ClaudeLaunch =
  /** A native executable the SDK spawns directly (no shell). */
  | { kind: 'exe'; path: string }
  /** A JS entry point the SDK runs with node. */
  | { kind: 'js'; path: string }

/**
 * An npm global install on Windows gives `claude.cmd`. Node will not spawn a
 * `.cmd` without a shell, and the SDK puts JSON and prompt text on argv that
 * cmd.exe would re-parse. So rather than run the shim, find what it runs: npm's
 * cmd-shim names its target as the LAST quoted `%dp0%\…` path (a JS shim names
 * `%dp0%\node.exe` first, as the interpreter). Returns null when the shim isn't
 * in that shape.
 */
export function unwrapCmdShim(shimPath: string, shimText: string): ClaudeLaunch | null {
  const matches = [...shimText.matchAll(/"%~?dp0%?\\([^"%]+\.(exe|js|cjs|mjs))"/gi)]
  const target = matches.at(-1)
  if (!target) return null
  return { kind: target[2].toLowerCase() === 'exe' ? 'exe' : 'js', path: join(dirname(shimPath), target[1]) }
}

/**
 * Resolve the profile's `claude` (an explicit path from settings, else PATH)
 * into something the SDK can spawn without a shell. Throws with actionable text.
 */
export async function resolveClaudeLaunch(
  override: string | undefined,
  readText: (path: string) => string = (p) => readFileSync(p, 'utf8')
): Promise<ClaudeLaunch> {
  const exe = await resolveExecutable(override, 'claude')
  if (exe.prefixArgs.length === 0) {
    const ext = extname(exe.file).toLowerCase()
    return { kind: ['.js', '.cjs', '.mjs'].includes(ext) ? 'js' : 'exe', path: exe.file }
  }
  const shim = exe.prefixArgs[exe.prefixArgs.length - 1]
  if (extname(shim).toLowerCase() === '.cmd' || extname(shim).toLowerCase() === '.bat') {
    const unwrapped = unwrapCmdShim(shim, readText(shim))
    if (unwrapped && isAbsolute(unwrapped.path)) return unwrapped
  }
  throw new Error(
    `Can't run Claude Code from ${shim} without a shell. Set the path to claude.exe in Settings → Agent.`
  )
}

/** Env vars that would override the profile's own Claude Code login. */
const INHERITED_AUTH_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

export interface ChildEnvSpec {
  base: NodeJS.ProcessEnv
  /** The profile's config dir, exported as CLAUDE_CONFIG_DIR. */
  configDir: string
  /** The profile's own env (Settings → Agent). Applied after the strip, so it wins. */
  profileEnv?: Record<string, string>
  /** A Console API key chosen for this profile. Takes precedence over the login. */
  apiKey?: string
  /** Orbital's terminal-control vars (ORBITAL_TERMINAL_ID, …) for this tab. */
  orbitalEnv?: Record<string, string>
  /** `orbital/<version>`, so the traffic is identifiable in Claude Code's User-Agent. */
  clientApp: string
}

/**
 * A FRESH env object for one SDK query. `Options.env` replaces the child's
 * environment rather than merging, and the SDK mutates the object, so never
 * reuse one. Auth vars inherited from Orbital's own environment are dropped so
 * the profile's login (or its chosen API key) is what Claude Code uses, and
 * Orbital's control vars are replaced with this tab's.
 */
export function buildChildEnv(spec: ChildEnvSpec): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(spec.base)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (INHERITED_AUTH_VARS.includes(upper) || upper.startsWith('ORBITAL_') || upper === 'CLAUDE_CONFIG_DIR') continue
    env[key] = value
  }
  env.CLAUDE_CONFIG_DIR = spec.configDir
  for (const [key, value] of Object.entries(spec.profileEnv ?? {})) {
    // The resolved (expanded) dir is authoritative; the profile's own entry may
    // be a raw `~/…` the CLI would read relative to its cwd.
    if (key.toUpperCase() !== 'CLAUDE_CONFIG_DIR') env[key] = value
  }
  if (spec.apiKey) env.ANTHROPIC_API_KEY = spec.apiKey
  Object.assign(env, spec.orbitalEnv ?? {})
  env.CLAUDE_AGENT_SDK_CLIENT_APP = spec.clientApp
  return env
}

/** Model and effort values become CLI flags, so only plain identifiers pass. */
export function isSafeCliValue(value: string): boolean {
  return /^[A-Za-z0-9][\w.:\-[\]]*$/.test(value)
}

/**
 * How the session's MCP servers (Orbital's, with its bearer token) reach the
 * CLI. On its command line other users of the machine can read the token, so
 * they go over stdin ('initialize') whenever the CLI is known to be at least
 * the build this SDK bundles; an older one would refuse to start that way.
 * The SDK's patch tracks that build (SDK 0.3.332 bundles CLI 2.1.332).
 */
export function mcpDeliveryFor(cliVersion: string | undefined, sdkVersion: string | undefined): 'argv' | 'initialize' {
  const parse = (v: string | undefined): number[] | null => {
    const m = v?.match(/^(\d+)\.(\d+)\.(\d+)/)
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const cli = parse(cliVersion)
  const sdk = parse(sdkVersion)
  if (!cli || !sdk) return 'argv'
  const [major, minor, patch] = cli
  if (major !== 2 || minor !== 1) return major > 2 || (major === 2 && minor > 1) ? 'initialize' : 'argv'
  return patch >= sdk[2] ? 'initialize' : 'argv'
}

export interface ChatSessionSpec {
  launch: ClaudeLaunch
  env: Record<string, string>
  cwd: string
  /** Start a new session under this id (Orbital mints it, as for the terminal). */
  sessionId?: string
  /** Or continue an existing one. */
  resume?: string
  /** Orbital's per-tab briefing, appended to Claude Code's own system prompt. */
  appendSystemPrompt?: string
  additionalDirectories?: string[]
  model?: string
  permissionMode?: Options['permissionMode']
  canUseTool?: CanUseTool
  /** Extra MCP servers for this session (Orbital's own), beside the profile's configured ones. */
  mcpServers?: Options['mcpServers']
  /** See mcpDeliveryFor. Always set, so the choice is ours rather than the SDK default. */
  mcpServersDelivery?: Options['mcpServersDelivery']
  abortController?: AbortController
  stderr?: (data: string) => void
}

/** SDK options for a chat session running the full Claude Code harness. */
export function buildChatOptions(spec: ChatSessionSpec): Options {
  if (spec.sessionId && spec.resume) throw new Error('Pass sessionId or resume, not both')
  if (spec.model && !isSafeCliValue(spec.model)) throw new Error(`Invalid model name: ${spec.model}`)
  return {
    pathToClaudeCodeExecutable: spec.launch.path,
    ...(spec.launch.kind === 'js' ? { executable: 'node' as const } : {}),
    env: spec.env,
    cwd: spec.cwd,
    systemPrompt: { type: 'preset', preset: 'claude_code', ...(spec.appendSystemPrompt ? { append: spec.appendSystemPrompt } : {}) },
    settingSources: ['user', 'project', 'local'],
    includePartialMessages: true,
    persistSession: true,
    permissionMode: spec.permissionMode ?? 'default',
    ...(spec.sessionId ? { sessionId: spec.sessionId } : {}),
    ...(spec.resume ? { resume: spec.resume } : {}),
    ...(spec.additionalDirectories?.length ? { additionalDirectories: spec.additionalDirectories } : {}),
    ...(spec.model ? { model: spec.model } : {}),
    ...(spec.canUseTool ? { canUseTool: spec.canUseTool } : {}),
    ...(spec.mcpServers && Object.keys(spec.mcpServers).length ? { mcpServers: spec.mcpServers } : {}),
    mcpServersDelivery: spec.mcpServersDelivery ?? 'argv',
    ...(spec.abortController ? { abortController: spec.abortController } : {}),
    ...(spec.stderr ? { stderr: spec.stderr } : {})
  }
}

export interface ClaudeAuthStatus {
  loggedIn: boolean
  /** `subscription` for a claude.ai login; cost figures are then API-price estimates. */
  billing: 'subscription' | 'api' | 'unknown'
  authMethod?: string
  subscriptionType?: string
}

/**
 * Parse `claude auth status` (JSON by default). Only the fields Orbital needs are
 * kept: identity fields (email, org) are deliberately dropped.
 */
export function parseAuthStatus(stdout: string): ClaudeAuthStatus {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(stdout)
  } catch {
    return { loggedIn: false, billing: 'unknown' }
  }
  const authMethod = typeof raw.authMethod === 'string' ? raw.authMethod : undefined
  return {
    loggedIn: raw.loggedIn === true,
    billing: authMethod === undefined ? 'unknown' : authMethod === 'claude.ai' ? 'subscription' : 'api',
    authMethod,
    subscriptionType: typeof raw.subscriptionType === 'string' ? raw.subscriptionType : undefined
  }
}

/** Run `claude auth status` for a profile. A JS entry point runs under node. */
export function claudeAuthStatus(launch: ClaudeLaunch, env: Record<string, string>): Promise<ClaudeAuthStatus> {
  const [file, args] = launch.kind === 'js' ? [process.execPath, [launch.path]] : [launch.path, []]
  return new Promise((resolve) => {
    execFile(
      file,
      [...args, 'auth', 'status', '--json'],
      { env: launch.kind === 'js' ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env, windowsHide: true, timeout: 15_000 },
      (_err, stdout) => resolve(parseAuthStatus(stdout ?? ''))
    )
  })
}

export type { SDKMessage }
