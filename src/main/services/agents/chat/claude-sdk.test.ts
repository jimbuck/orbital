import { describe, expect, it, vi } from 'vitest'

vi.mock('../executable', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../executable')>()),
  resolveExecutable: vi.fn()
}))

import { resolveExecutable } from '../executable'
import {
  buildChatOptions,
  buildChildEnv,
  isSafeCliValue,
  mcpDeliveryFor,
  parseAuthStatus,
  resolveClaudeLaunch,
  unwrapCmdShim
} from './claude-sdk'

const NPM_EXE_SHIM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*
`

const NPM_JS_SHIM = `@ECHO off
SETLOCAL
CALL :find_dp0
IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*
`

describe('unwrapCmdShim', () => {
  it('finds the native exe behind an npm shim', () => {
    expect(unwrapCmdShim('C:\\npm\\claude.cmd', NPM_EXE_SHIM)).toEqual({
      kind: 'exe',
      path: expect.stringMatching(/claude-code[\\/]bin[\\/]claude\.exe$/)
    })
  })

  it('finds the JS entry point behind an older npm shim', () => {
    expect(unwrapCmdShim('C:\\npm\\claude.cmd', NPM_JS_SHIM)?.kind).toBe('js')
  })

  it('returns null for a hand-written shim', () => {
    expect(unwrapCmdShim('C:\\bin\\claude.cmd', '@echo off\r\nclaude-real %*\r\n')).toBeNull()
  })
})

describe('resolveClaudeLaunch', () => {
  it('passes a native executable straight through', async () => {
    vi.mocked(resolveExecutable).mockResolvedValue({ file: 'C:\\bin\\claude.exe', prefixArgs: [] })
    expect(await resolveClaudeLaunch(undefined)).toEqual({ kind: 'exe', path: 'C:\\bin\\claude.exe' })
  })

  it('unwraps a cmd shim instead of running it through cmd.exe', async () => {
    vi.mocked(resolveExecutable).mockResolvedValue({ file: 'cmd.exe', prefixArgs: ['/c', 'C:\\npm\\claude.cmd'] })
    const launch = await resolveClaudeLaunch(undefined, () => NPM_EXE_SHIM)
    expect(launch.kind).toBe('exe')
  })

  it('refuses a shim it cannot unwrap, with a way out', async () => {
    vi.mocked(resolveExecutable).mockResolvedValue({ file: 'cmd.exe', prefixArgs: ['/c', 'C:\\bin\\claude.cmd'] })
    await expect(resolveClaudeLaunch(undefined, () => 'claude-real %*')).rejects.toThrow(/claude\.exe in Settings/)
  })
})

describe('buildChildEnv', () => {
  const base = {
    PATH: 'C:\\bin',
    ANTHROPIC_API_KEY: 'sk-ant-api-inherited',
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-inherited',
    ORBITAL_TERMINAL_ID: 'other-tab',
    CLAUDE_CONFIG_DIR: 'C:\\elsewhere'
  }

  it('drops inherited auth and Orbital vars, and points at the profile', () => {
    const env = buildChildEnv({ base, configDir: 'C:\\p', clientApp: 'orbital/1.0.0' })
    expect(env).toEqual({ PATH: 'C:\\bin', CLAUDE_CONFIG_DIR: 'C:\\p', CLAUDE_AGENT_SDK_CLIENT_APP: 'orbital/1.0.0' })
  })

  it("applies the profile's env, a chosen API key, and this tab's Orbital vars", () => {
    const env = buildChildEnv({
      base,
      configDir: 'C:\\p',
      profileEnv: { FOO: '1' },
      apiKey: 'sk-ant-api-chosen',
      orbitalEnv: { ORBITAL_TERMINAL_ID: 'this-tab' },
      clientApp: 'orbital/1.0.0'
    })
    expect(env).toMatchObject({ FOO: '1', ANTHROPIC_API_KEY: 'sk-ant-api-chosen', ORBITAL_TERMINAL_ID: 'this-tab' })
  })

  it("keeps the resolved config dir over the profile env's own entry, in any case", () => {
    const env = buildChildEnv({
      base,
      configDir: 'C:/Users/me/.claude-work',
      profileEnv: { CLAUDE_CONFIG_DIR: '~/.claude-work', claude_config_dir: '~/.x', FOO: '1' },
      clientApp: 'orbital/1.0.0'
    })
    expect(env.CLAUDE_CONFIG_DIR).toBe('C:/Users/me/.claude-work')
    expect(env.claude_config_dir).toBeUndefined()
    expect(env.FOO).toBe('1')
  })

  it('returns a new object every call', () => {
    const spec = { base, configDir: 'C:\\p', clientApp: 'orbital/1.0.0' }
    expect(buildChildEnv(spec)).not.toBe(buildChildEnv(spec))
  })
})

describe('buildChatOptions', () => {
  const launch = { kind: 'exe' as const, path: 'C:\\bin\\claude.exe' }

  it('loads the full Claude Code harness from the user’s binary', () => {
    const opts = buildChatOptions({ launch, env: {}, cwd: 'C:\\repo', sessionId: 'id', appendSystemPrompt: 'brief' })
    expect(opts).toMatchObject({
      pathToClaudeCodeExecutable: 'C:\\bin\\claude.exe',
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'brief' },
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      persistSession: true,
      permissionMode: 'default',
      sessionId: 'id'
    })
    expect(opts).not.toHaveProperty('executable')
  })

  it('runs a JS entry point under node', () => {
    expect(buildChatOptions({ launch: { kind: 'js', path: 'cli.js' }, env: {}, cwd: '.' }).executable).toBe('node')
  })

  it('rejects unsafe model names and conflicting session args', () => {
    expect(() => buildChatOptions({ launch, env: {}, cwd: '.', model: 'opus --bare' })).toThrow(/Invalid model/)
    expect(() => buildChatOptions({ launch, env: {}, cwd: '.', sessionId: 'a', resume: 'b' })).toThrow()
  })
})

describe('mcpDeliveryFor', () => {
  it('keeps MCP servers off the command line once the CLI is at least the bundled build', () => {
    expect(mcpDeliveryFor('2.1.332', '0.3.332')).toBe('initialize')
    expect(mcpDeliveryFor('2.1.340', '0.3.332')).toBe('initialize')
    expect(mcpDeliveryFor('2.2.0', '0.3.332')).toBe('initialize')
    expect(mcpDeliveryFor('2.1.300', '0.3.332')).toBe('argv')
    expect(mcpDeliveryFor('1.9.999', '0.3.332')).toBe('argv')
    expect(mcpDeliveryFor(undefined, '0.3.332')).toBe('argv')
    expect(mcpDeliveryFor('2.1.332', undefined)).toBe('argv')
  })

  it('is always set on the options, defaulting to the command line', () => {
    const launch = { kind: 'exe' as const, path: 'claude.exe' }
    expect(buildChatOptions({ launch, env: {}, cwd: '.' }).mcpServersDelivery).toBe('argv')
    expect(buildChatOptions({ launch, env: {}, cwd: '.', mcpServersDelivery: 'initialize' }).mcpServersDelivery).toBe('initialize')
  })
})

describe('isSafeCliValue', () => {
  it.each(['sonnet', 'claude-opus-5-5', 'opus[1m]', 'us.anthropic.x:0'])('accepts %s', (v) => expect(isSafeCliValue(v)).toBe(true))
  it.each(['', '-x', 'a b', 'a;b', 'a"b'])('rejects %j', (v) => expect(isSafeCliValue(v)).toBe(false))
})

describe('parseAuthStatus', () => {
  it('reads a subscription login and drops identity fields', () => {
    const status = parseAuthStatus(
      JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'x@y.z', orgName: 'o' })
    )
    expect(status).toEqual({ loggedIn: true, billing: 'subscription', authMethod: 'claude.ai', subscriptionType: 'max' })
  })

  it('reads API-key billing', () => {
    expect(parseAuthStatus('{"loggedIn":true,"authMethod":"api_key"}').billing).toBe('api')
  })

  it('treats garbage as logged out', () => {
    expect(parseAuthStatus('not json')).toEqual({ loggedIn: false, billing: 'unknown' })
  })
})
