import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import {
  cmdShimCommandLine,
  launchFromShim,
  resolveAgentExecutable,
  shimSafeArg,
  toSpawnable,
  type ShimDeps
} from './executable'

/** npm's cmd-shim for a JS entry point, as `npm i -g` writes it. */
const npmJsShim = (target: string): string =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
    ''
  ].join('\r\n')

const NPM_EXE_SHIM = '@ECHO off\r\n"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n'

const fakeDeps = (files: Record<string, string>, nodeOnPath: string | null = 'C:\\nodejs\\node.exe'): ShimDeps => ({
  readText: (p) => {
    if (!(p in files)) throw new Error(`ENOENT: ${p}`)
    return files[p]
  },
  exists: (p) => p in files,
  nodeOnPath: async () => nodeOnPath
})

describe('shimSafeArg', () => {
  it('leaves text alone for a directly spawned executable', () => {
    expect(shimSafeArg('say "hi"\nthen go', null)).toBe('say "hi"\nthen go')
  })

  it('only flattens newlines for cmd, whose command line is fully escaped', () => {
    expect(shimSafeArg('say "hi"\r\nthen & go', 'cmd')).toBe('say "hi" then & go')
  })

  it('flattens newlines and swaps double quotes for PowerShell, and makes sure node-pty quotes it', () => {
    expect(shimSafeArg('say "hi"\r\nthen & go', 'powershell')).toBe("say 'hi' then & go")
    expect(shimSafeArg('lint&&test', 'powershell')).toBe('lint&&test ')
  })
})

describe('launchFromShim', () => {
  const shim = 'C:\\npm\\claude.cmd'
  const cli = 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'
  const exe = 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'

  it('runs a native target directly', async () => {
    expect(await launchFromShim(shim, fakeDeps({ [shim]: NPM_EXE_SHIM, [exe]: '' }))).toEqual({
      file: exe,
      prefixArgs: []
    })
  })

  it('runs a JS target with the node.exe beside the shim, as the shim would', async () => {
    const shimText = npmJsShim('node_modules\\@anthropic-ai\\claude-code\\cli.js')
    const deps = fakeDeps({ [shim]: shimText, [cli]: '', 'C:\\npm\\node.exe': '' })
    expect(await launchFromShim(shim, deps)).toEqual({ file: 'C:\\npm\\node.exe', prefixArgs: [cli] })
  })

  it('falls back to node on PATH for a JS target', async () => {
    const shimText = npmJsShim('node_modules\\@anthropic-ai\\claude-code\\cli.js')
    expect(await launchFromShim(shim, fakeDeps({ [shim]: shimText, [cli]: '' }))).toEqual({
      file: 'C:\\nodejs\\node.exe',
      prefixArgs: [cli]
    })
  })

  it('gives up (so cmd runs the shim) when the shim, its target or node is missing or unrecognised', async () => {
    const shimText = npmJsShim('node_modules\\@anthropic-ai\\claude-code\\cli.js')
    expect(await launchFromShim(shim, fakeDeps({}))).toBeNull()
    expect(await launchFromShim(shim, fakeDeps({ [shim]: '@echo off\r\nclaude-real %*\r\n' }))).toBeNull()
    expect(await launchFromShim(shim, fakeDeps({ [shim]: shimText }))).toBeNull()
    expect(await launchFromShim(shim, fakeDeps({ [shim]: shimText, [cli]: '' }, null))).toBeNull()
  })
})

describe('cmdShimCommandLine', () => {
  it('wraps the whole line for /s /c and caret-escapes every metacharacter', () => {
    expect(cmdShimCommandLine('C:\\Program Files\\nodejs\\claude.cmd', ['--add-dir', 'C:\\R&D'])).toBe(
      '/d /s /c "C:\\Program^ Files\\nodejs\\claude.cmd ^^^"--add-dir^^^" ^^^"C:\\R^^^&D^^^""'
    )
  })

  it('escapes %, ^ and parentheses, so a path never expands or splits', () => {
    const line = cmdShimCommandLine('claude.cmd', ['C:\\100%\\a^b (c)'])
    expect(line).toBe('/d /s /c "claude.cmd ^^^"C:\\100^^^%\\a^^^^b^^^ ^^^(c^^^)^^^""')
  })

  it('turns newlines into spaces, since a newline would end the command', () => {
    expect(cmdShimCommandLine('x.cmd', ['a\r\nb'])).toBe('/d /s /c "x.cmd ^^^"a^^^ b^^^""')
  })
})

describe('toSpawnable', () => {
  it('passes a direct launch through as argv', () => {
    expect(toSpawnable('C:\\npm\\node.exe', ['cli.js', '--add-dir', 'C:\\R&D'], null)).toEqual({
      file: 'C:\\npm\\node.exe',
      args: ['cli.js', '--add-dir', 'C:\\R&D']
    })
  })

  it('hands node-pty one pre-escaped command line for a shim run by cmd', () => {
    const out = toSpawnable('C:\\npm\\claude.cmd', ['--add-dir', 'C:\\R&D'], 'cmd')
    expect(out.file).toMatch(/cmd\.exe$/i)
    expect(out.args).toBe(cmdShimCommandLine('C:\\npm\\claude.cmd', ['--add-dir', 'C:\\R&D']))
  })
})

describe.runIf(process.platform === 'win32')('running a .cmd shim through cmd.exe (Windows)', () => {
  let dir: string
  let shim: string
  let script: string

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orbital-shim-test-')))
    // A bin folder under Program Files (x86): spaces and parentheses. Not an
    // `&`: npm's own shim breaks on that (its `SET dp0=%~dp0` is unquoted).
    const bin = join(dir, 'Program Files (x86)', 'npm')
    mkdirSync(join(bin, 'node_modules', 'echo-argv'), { recursive: true })
    script = join(bin, 'node_modules', 'echo-argv', 'cli.js')
    writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n')
    shim = join(bin, 'echo-argv.cmd')
    writeFileSync(shim, npmJsShim('node_modules\\echo-argv\\cli.js'))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const argsThatBreakCmd = [
    '--add-dir',
    'C:\\work\\R&D',
    'C:\\a^b',
    'C:\\100%\\%PATH%',
    'C:\\x (y)\\z',
    'C:\\Program Files\\web app',
    '--append-system-prompt-file',
    'C:\\briefs\\a|b<c>d.txt',
    'trailing\\',
    'say "hi" & exit',
    '!bang!'
  ]

  it('delivers every argument intact, with the shim itself under a Program Files-like path', () => {
    const line = cmdShimCommandLine(shim, argsThatBreakCmd)
    // What node-pty does with a string: `<file> <line>`, verbatim.
    const r = spawnSync(process.env.ComSpec || 'cmd.exe', [line], {
      windowsVerbatimArguments: true,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` }
    })
    expect(r.stderr).toBe('')
    expect(JSON.parse(r.stdout)).toEqual(argsThatBreakCmd)
  })

  it('unwraps the shim so the script runs under node with no cmd.exe at all', async () => {
    const launch = await resolveAgentExecutable(shim, 'echo-argv', {
      readText: (p) => readFileSync(p, 'utf8'),
      exists: existsSync,
      nodeOnPath: async () => process.execPath
    })
    expect(launch).toEqual({ file: process.execPath, prefixArgs: [script], shell: null })
    const r = spawnSync(launch.file, [...launch.prefixArgs, ...argsThatBreakCmd], { encoding: 'utf8' })
    expect(JSON.parse(r.stdout)).toEqual(argsThatBreakCmd)
  })

  it('leaves a shim it cannot parse to cmd', async () => {
    const odd = join(dirname(shim), 'odd.cmd')
    writeFileSync(odd, '@echo off\r\necho-argv %*\r\n')
    expect(await resolveAgentExecutable(odd, 'odd')).toEqual({ file: odd, prefixArgs: [], shell: 'cmd' })
  })
})
