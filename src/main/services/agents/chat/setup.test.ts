import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'

vi.mock('electron', () => ({ app: { getPath: () => '', getVersion: () => '9.9.9' }, safeStorage: {} }))
vi.mock('../../settings', () => ({ getSettings: () => ({ agents: [] }) }))
vi.mock('../../logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import type { AgentConfig } from '@shared/types'
import type { ClaudeAuthStatus } from './claude-sdk'
import {
  cachedAgentSetup,
  checkAgentSetup,
  classifyProbeFailure,
  invalidateAgentSetup,
  onAgentSetupChanged,
  registerSetupCheck,
  setSetupDepsForTests,
  type SdkQuery,
  type SetupDeps
} from './setup'

const KEY = 'sk-ant-api03-' + 'k'.repeat(80) + 'ab12'
const SUB: ClaudeAuthStatus = { loggedIn: true, billing: 'subscription', authMethod: 'claude.ai', subscriptionType: 'max' }

const result = (over: Record<string, unknown> = {}): SDKMessage =>
  ({ type: 'result', subtype: 'success', is_error: false, result: 'OK', ...over }) as unknown as SDKMessage

/** A query() that yields the given messages, recording the options it was called with. */
function fakeQuery(messages: SDKMessage[] | (() => AsyncIterable<SDKMessage>)) {
  const calls: Options[] = []
  const query: SdkQuery = ({ options }) => {
    calls.push(options as Options)
    if (typeof messages === 'function') return messages()
    return (async function* () {
      yield* messages
    })()
  }
  return { query, calls }
}

let agents: AgentConfig[]
let deps: Partial<SetupDeps> & { calls: Options[] }

function setup(over: Partial<SetupDeps> = {}, messages: SDKMessage[] = [result()]): void {
  const q = fakeQuery(messages)
  deps = {
    calls: q.calls,
    findAgent: (id) => agents.find((a) => a.id === id),
    apiKey: () => null,
    resolveLaunch: vi.fn(async () => ({ kind: 'exe' as const, path: 'C:\\bin\\claude.exe' })),
    version: vi.fn(async () => '2.1.332 (Claude Code)\n'),
    authStatus: vi.fn(async () => SUB),
    query: async () => q.query,
    baseEnv: () => ({ PATH: 'x', ANTHROPIC_API_KEY: 'inherited' }),
    clientApp: () => 'orbital/test',
    probeDir: () => 'C:\\probe',
    timeoutMs: 1000,
    now: () => 1234,
    ...over
  }
  setSetupDepsForTests(deps)
}

beforeEach(() => {
  agents = [
    { id: 'claude', name: 'Claude', provider: 'claude', configDir: 'C:\\profiles\\.claude-personal' },
    { id: 'codex', name: 'Codex', provider: 'codex' }
  ]
})
afterEach(() => setSetupDepsForTests(null))

describe('checkAgentSetup', () => {
  it('passes on a subscription login, with an isolated haiku probe', async () => {
    setup()
    const s = await checkAgentSetup('claude')
    expect(s).toMatchObject({
      agentId: 'claude',
      ok: true,
      stage: 'ok',
      version: '2.1.332',
      billing: 'subscription',
      subscriptionType: 'max',
      checkedAt: 1234
    })
    expect(s.message).toMatch(/subscription \(max\)/)
    const opts = deps.calls[0]
    expect(opts).toMatchObject({
      model: 'haiku',
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      cwd: 'C:\\probe',
      pathToClaudeCodeExecutable: 'C:\\bin\\claude.exe'
    })
    expect(opts.abortController).toBeInstanceOf(AbortController)
    expect(opts.env).toMatchObject({ CLAUDE_CONFIG_DIR: 'C:\\profiles\\.claude-personal', CLAUDE_AGENT_SDK_CLIENT_APP: 'orbital/test' })
    // Orbital's own inherited key never reaches the child.
    expect(opts.env?.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('runs node for a JS entry point', async () => {
    setup({ resolveLaunch: async () => ({ kind: 'js', path: 'C:\\npm\\cli.js' }) })
    await checkAgentSetup('claude')
    expect(deps.calls[0].executable).toBe('node')
  })

  it('is missing when claude cannot be found', async () => {
    setup({ resolveLaunch: async () => Promise.reject(new Error("'claude' was not found on your PATH.")) })
    const s = await checkAgentSetup('claude')
    expect(s).toMatchObject({ ok: false, stage: 'missing' })
    expect(s.message).toMatch(/not found on your PATH.*claude\.com\/claude-code/)
    expect(deps.calls).toHaveLength(0)
  })

  it('is missing when claude --version fails', async () => {
    setup({ version: async () => Promise.reject(new Error('boom')) })
    expect(await checkAgentSetup('claude')).toMatchObject({ stage: 'missing' })
  })

  it('is logged_out with the /login hint when there is no login and no key, without a probe', async () => {
    setup({ authStatus: async () => ({ loggedIn: false, billing: 'unknown' }) })
    const s = await checkAgentSetup('claude')
    expect(s).toMatchObject({ ok: false, stage: 'logged_out' })
    expect(s.message).toContain('Run `claude` and `/login` in a terminal')
    expect(deps.calls).toHaveLength(0)
  })

  it('uses a stored API key, says it takes precedence, and passes it to the child', async () => {
    setup({ apiKey: () => KEY, authStatus: async () => ({ loggedIn: false, billing: 'unknown' }) })
    const s = await checkAgentSetup('claude')
    expect(s).toMatchObject({ ok: true, billing: 'api-key', apiKeyLast4: 'ab12' })
    expect(s.subscriptionType).toBeUndefined()
    expect(s.message).toMatch(/ending ab12.*takes precedence/)
    expect(deps.calls[0].env?.ANTHROPIC_API_KEY).toBe(KEY)
    expect(JSON.stringify(s)).not.toContain(KEY)
  })

  it('names the key when the probe is rejected for auth', async () => {
    setup({ apiKey: () => KEY }, [
      { type: 'assistant', error: 'authentication_failed', message: { content: [] } } as unknown as SDKMessage,
      result({ is_error: true, result: 'Invalid API key', api_error_status: 401 })
    ])
    const s = await checkAgentSetup('claude')
    expect(s).toMatchObject({ ok: false, stage: 'logged_out' })
    expect(s.message).toContain('The API key ending ab12 was not accepted')
    expect(s.message).not.toContain('/login')
  })

  it('is rate_limited from api_error_status', async () => {
    setup({}, [result({ is_error: true, result: 'API Error', api_error_status: 429 })])
    expect(await checkAgentSetup('claude')).toMatchObject({ stage: 'rate_limited' })
  })

  it('is failed with a redacted stderr excerpt when the process dies', async () => {
    setup({
      query: async () =>
        (({ options }) => {
          options?.stderr?.('fatal: something broke with sk-ant-api03-secretsecret\n')
          return (async function* () {
            yield* []
            throw new Error('Claude Code process exited with code 1')
          })()
        }) as SdkQuery
    })
    const s = await checkAgentSetup('claude')
    expect(s.stage).toBe('failed')
    expect(s.message).toContain('something broke')
    expect(s.message).not.toContain('secretsecret')
  })

  it('times out, aborting the probe', async () => {
    let signal: AbortSignal | undefined
    setup({
      timeoutMs: 20,
      query: async () =>
        (({ options }) => {
          signal = options?.abortController?.signal
          return (async function* () {
            await new Promise((_r, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))
            yield* []
          })()
        }) as SdkQuery
    })
    const s = await checkAgentSetup('claude')
    expect(s.stage).toBe('timeout')
    expect(signal?.aborted).toBe(true)
  })

  it('skips the probe for a cheap check', async () => {
    setup()
    const s = await checkAgentSetup('claude', { deep: false })
    expect(s.ok).toBe(true)
    expect(deps.calls).toHaveLength(0)
  })

  it('lets a provider with a chat driver through unchecked, a registered check wins, and one without a driver is unsupported', async () => {
    setup()
    agents.push({ id: 'other', name: 'Other', provider: 'nochat' } as unknown as AgentConfig)
    const codex = await checkAgentSetup('codex')
    expect(codex).toMatchObject({ stage: 'ok', ok: true })
    expect(codex.message).toMatch(/isn't checked ahead of time/)
    expect(await checkAgentSetup('other')).toMatchObject({ stage: 'unsupported', ok: false })
    registerSetupCheck('codex', async (agent) => ({ agentId: agent.id, ok: false, stage: 'logged_out', message: 'sign in', checkedAt: 1 }))
    expect(await checkAgentSetup('codex', { refresh: true })).toMatchObject({ stage: 'logged_out' })
  })

  it('fails clearly for an unknown profile', async () => {
    setup()
    expect(await checkAgentSetup('nope')).toMatchObject({ stage: 'failed', ok: false })
  })
})

describe('cache, dedupe and notify', () => {
  it('caches, refreshes, dedupes concurrent checks and notifies', async () => {
    setup()
    const seen: string[] = []
    const off = onAgentSetupChanged((s) => seen.push(s.stage))
    const [a, b] = await Promise.all([checkAgentSetup('claude'), checkAgentSetup('claude')])
    expect(a).toBe(b)
    expect(deps.version).toHaveBeenCalledTimes(1)
    expect(cachedAgentSetup('claude')).toBe(a)

    await checkAgentSetup('claude')
    expect(deps.version).toHaveBeenCalledTimes(1)
    await checkAgentSetup('claude', { refresh: true })
    expect(deps.version).toHaveBeenCalledTimes(2)
    expect(seen).toEqual(['ok', 'ok'])
    off()
    await checkAgentSetup('claude', { refresh: true })
    expect(seen).toHaveLength(2)
  })

  it('a cheap cached result does not answer a deep request, but a deep one answers a cheap one', async () => {
    setup()
    await checkAgentSetup('claude', { deep: false })
    expect(deps.calls).toHaveLength(0)
    await checkAgentSetup('claude')
    expect(deps.calls).toHaveLength(1)
    await checkAgentSetup('claude', { deep: false })
    expect(deps.version).toHaveBeenCalledTimes(2)
  })

  it("checks a repo's executable apart from the profile's, without reporting it", async () => {
    agents[0] = { ...agents[0], execPath: 'C:/profile/claude.exe' }
    setup({
      resolveLaunch: vi.fn(async (execPath: string | undefined) => ({ kind: 'exe' as const, path: execPath ?? 'C:/bin/claude.exe' })),
      version: vi.fn(async (launch) => (launch.path.startsWith('D:') ? '2.1.100' : '2.1.332'))
    })
    const seen: string[] = []
    const off = onAgentSetupChanged((s) => seen.push(s.version ?? ''))

    const repo = await checkAgentSetup('claude', { deep: false, execPath: 'D:/repo/claude.exe' })
    expect(deps.resolveLaunch).toHaveBeenLastCalledWith('D:/repo/claude.exe')
    expect(repo.version).toBe('2.1.100')
    expect(cachedAgentSetup('claude', 'D:/repo/claude.exe')).toBe(repo)
    expect(cachedAgentSetup('claude')).toBeUndefined()
    expect(seen).toEqual([])

    const profile = await checkAgentSetup('claude', { deep: false })
    expect(deps.resolveLaunch).toHaveBeenLastCalledWith('C:/profile/claude.exe')
    expect(profile.version).toBe('2.1.332')
    expect(seen).toEqual(['2.1.332'])
    // The profile's own path is the profile's result.
    expect(cachedAgentSetup('claude', 'C:/profile/claude.exe')).toBe(profile)

    invalidateAgentSetup('claude')
    expect(cachedAgentSetup('claude', 'D:/repo/claude.exe')).toBeUndefined()
    off()
  })

  it('invalidate drops the cache, and a run in flight does not repopulate it', async () => {
    let release: () => void = () => {}
    setup({ version: vi.fn(() => new Promise<string>((r) => (release = () => r('2.0.0')))) })
    const pending = checkAgentSetup('claude')
    await vi.waitFor(() => expect(deps.version).toHaveBeenCalled())
    invalidateAgentSetup('claude')
    release()
    await pending
    expect(cachedAgentSetup('claude')).toBeUndefined()
  })
})

describe('classifyProbeFailure', () => {
  it('prefers the assistant error, then the API status, then text', () => {
    expect(classifyProbeFailure({ assistantError: 'rate_limit', apiStatus: 401, text: '' }, undefined).stage).toBe('rate_limited')
    expect(classifyProbeFailure({ apiStatus: 401, text: 'usage limit' }, undefined).stage).toBe('logged_out')
    expect(classifyProbeFailure({ text: 'Invalid API key · Please run /login' }, undefined).stage).toBe('logged_out')
    expect(classifyProbeFailure({ text: "You've hit your usage limit" }, undefined).stage).toBe('rate_limited')
    expect(classifyProbeFailure({ text: 'spawn C:\\x\\claude.exe ENOENT' }, undefined).stage).toBe('missing')
    expect(classifyProbeFailure({ text: 'weird' }, undefined)).toEqual({
      stage: 'failed',
      message: 'The test call to Claude failed: weird'
    })
  })
})
