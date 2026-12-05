/**
 * Resolve an agent executable to something node-pty (ConPTY on Windows) can spawn.
 *
 * On Windows the agent's entry point is often a `.cmd` / `.bat` / `.ps1` shim from
 * an npm global install, which ConPTY cannot exec by bare name — so those are run
 * through the shell. A real `.exe` (or any unix binary) is spawned directly.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { expandUserPath } from './user-path'

export interface ExeResolution {
  /** Executable to hand node-pty. */
  file: string
  /** argv that must come BEFORE the provider's own arguments (e.g. cmd.exe /c <shim>). */
  prefixArgs: string[]
}

/** `where` (Windows) / `which` (unix) lookup; resolves ALL hits in OS order. */
function lookupOnPath(name: string): Promise<string[]> {
  return new Promise((resolve) => {
    const finder = process.platform === 'win32' ? 'where' : 'which'
    execFile(finder, [name], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve([])
      resolve(
        stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      )
    })
  })
}

/**
 * Pick the best match for the current platform. On Windows a single `npm i -g`
 * lays down THREE siblings — an extensionless POSIX shim, a `.cmd`, and a `.ps1` —
 * and `where` lists the extensionless shim FIRST. ConPTY cannot exec that bare
 * shell script, so prefer a runnable extension (.exe/.cmd/.bat/.ps1) over it.
 */
function pickBest(matches: string[]): string {
  if (process.platform !== 'win32') return matches[0]
  const pref = ['.exe', '.com', '.cmd', '.bat', '.ps1']
  const rank = (p: string): number => {
    const i = pref.indexOf(extname(p).toLowerCase())
    return i === -1 ? pref.length : i // extensionless / unknown ranks worst
  }
  return [...matches].sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * Resolve `name` (honoring an explicit `override` path first) into a spawnable
 * command. Throws an Error with actionable text when nothing is found.
 */
export async function resolveExecutable(override: string | undefined, name: string): Promise<ExeResolution> {
  // Same expansion as the profile directory: a `~/bin/claude` typed here would
  // otherwise be looked for relative to the worktree.
  let exe = expandUserPath(override ?? '')
  if (exe) {
    if (!existsSync(exe)) {
      throw new Error(`Configured ${name} path not found: ${exe}`)
    }
  } else {
    const matches = await lookupOnPath(name)
    if (matches.length === 0) {
      throw new Error(
        `'${name}' was not found on your PATH. Install it, or set an explicit path in Settings → Agent.`
      )
    }
    exe = pickBest(matches)
  }

  const ext = extname(exe).toLowerCase()
  if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    return { file: process.env.ComSpec || 'cmd.exe', prefixArgs: ['/c', exe] }
  }
  if (process.platform === 'win32' && ext === '.ps1') {
    return { file: 'powershell.exe', prefixArgs: ['-ExecutionPolicy', 'Bypass', '-File', exe] }
  }
  return { file: exe, prefixArgs: [] }
}

/** The shell an agent CLI is launched through, when it can't be spawned directly. */
export type AgentShell = 'cmd' | 'powershell' | null

/** {@link ExeResolution}, plus the shell (if any) that will re-parse the command line. */
export interface AgentExecutable extends ExeResolution {
  /**
   * `cmd`: `file` is a `.cmd`/`.bat` shim, to be run as `cmd.exe /d /s /c "…"`
   * with a command line {@link toSpawnable} builds once every argument is known.
   * `powershell`: `file` is powershell.exe and `prefixArgs` run the `.ps1`.
   */
  shell: AgentShell
}

/** What an npm cmd-shim runs: a native executable, or a JS entry point for node. */
export type ShimTarget = { kind: 'exe'; path: string } | { kind: 'js'; path: string }

/**
 * Find what an npm `.cmd` shim runs. npm's cmd-shim names its target as the
 * LAST quoted `%dp0%\…` path (a JS shim names `%dp0%\node.exe` first, as the
 * interpreter). Returns null when the shim isn't in that shape.
 */
export function unwrapCmdShim(shimPath: string, shimText: string): ShimTarget | null {
  const matches = [...shimText.matchAll(/"%~?dp0%?\\([^"%]+\.(exe|js|cjs|mjs))"/gi)]
  const target = matches.at(-1)
  if (!target) return null
  return { kind: target[2].toLowerCase() === 'exe' ? 'exe' : 'js', path: join(dirname(shimPath), target[1]) }
}

/** Filesystem and PATH lookups {@link resolveAgentExecutable} makes, so tests can stand them in. */
export interface ShimDeps {
  readText: (path: string) => string
  exists: (path: string) => boolean
  /** node on PATH, for a JS shim with no node.exe beside it. Null when there is none. */
  nodeOnPath: () => Promise<string | null>
}

const defaultShimDeps: ShimDeps = {
  readText: (p) => readFileSync(p, 'utf8'),
  exists: existsSync,
  nodeOnPath: async () => (await lookupOnPath('node')).find((p) => extname(p).toLowerCase() === '.exe') ?? null
}

/**
 * How to run a `.cmd`/`.bat` shim without cmd.exe: what it points at, run
 * directly, with node for a JS entry point (the shim's own choice: node.exe
 * beside it, else node on PATH). Null when the shim can't be read or parsed,
 * or its target or node can't be found.
 */
export async function launchFromShim(shimPath: string, deps: ShimDeps): Promise<ExeResolution | null> {
  let text: string
  try {
    text = deps.readText(shimPath)
  } catch {
    return null
  }
  const target = unwrapCmdShim(shimPath, text)
  if (!target || !deps.exists(target.path)) return null
  if (target.kind === 'exe') return { file: target.path, prefixArgs: [] }
  const besideShim = join(dirname(shimPath), 'node.exe')
  const node = deps.exists(besideShim) ? besideShim : await deps.nodeOnPath()
  return node ? { file: node, prefixArgs: [target.path] } : null
}

/**
 * Resolve an agent CLI for a PTY launch. An npm `.cmd` shim is unwrapped and
 * its target spawned directly, so no argument (a repo or briefing path with
 * `&` or `^` in it, a prompt) passes through cmd.exe's parser. Only a shim
 * that can't be unwrapped is left to run through cmd, flagged as such.
 */
export async function resolveAgentExecutable(
  override: string | undefined,
  name: string,
  deps: ShimDeps = defaultShimDeps
): Promise<AgentExecutable> {
  const exe = await resolveExecutable(override, name)
  if (exe.prefixArgs[0] === '/c') {
    const shim = exe.prefixArgs[1]
    const direct = await launchFromShim(shim, deps)
    return direct ? { ...direct, shell: null } : { file: shim, prefixArgs: [], shell: 'cmd' }
  }
  if (exe.prefixArgs.length) return { ...exe, shell: 'powershell' }
  return { ...exe, shell: null }
}

/** Characters cmd.exe treats as syntax, escaped with a caret (as cross-spawn does). */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g

/** A shim path cmd.exe will find and run as one token. */
function cmdEscapeCommand(path: string): string {
  return path.replace(CMD_META, '^$1')
}

/**
 * One argument for a `.cmd` shim run by `cmd /d /s /c "…"`. It is quoted the
 * way the CRT parses argv (what node or the native exe at the end reads), and
 * every cmd metacharacter, the quotes included, is caret-escaped twice: once
 * for the `cmd /c` parse and once for the shim's own `%*` line, which cmd
 * parses again after expanding it. Escaping `%` keeps `%VAR%` literal too.
 */
function cmdEscapeShimArg(arg: string): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')
  a = `"${a}"`
  return a.replace(CMD_META, '^$1').replace(CMD_META, '^$1')
}

/**
 * The command line, past `cmd.exe` itself, that runs `shim` with `args`:
 * `/d /s /c "<shim> <args>"`. `/s` makes cmd strip exactly the outer pair of
 * quotes, so a quoted shim path (one under Program Files) keeps its own.
 * Newlines would end the command, so they become spaces.
 */
export function cmdShimCommandLine(shim: string, args: string[]): string {
  const line = [cmdEscapeCommand(shim), ...args.map((a) => cmdEscapeShimArg(a.replace(/\r?\n/g, ' ')))].join(' ')
  return `/d /s /c "${line}"`
}

/**
 * What to hand node-pty for an agent launch. A shim left to cmd.exe gets one
 * pre-escaped command line (node-pty passes a string verbatim; it would only
 * quote array arguments that hold whitespace, leaving `&` and `^` bare).
 */
export function toSpawnable(
  file: string,
  args: string[],
  shell: AgentShell | undefined
): { file: string; args: string[] | string } {
  if (shell !== 'cmd') return { file, args }
  return { file: process.env.ComSpec || 'cmd.exe', args: cmdShimCommandLine(file, args) }
}

/**
 * A free-text argument (a starting prompt) made safe to pass through a shell
 * shim. PowerShell re-parses the command line: a newline ends the command and
 * a double quote can end the quoted argument early. So newlines become spaces
 * and double quotes become single quotes there, and text with no whitespace
 * gets a trailing space so node-pty quotes it. cmd.exe gets a fully escaped
 * command line (see {@link cmdShimCommandLine}), which only needs newlines
 * gone. A directly spawned executable gets the text unchanged.
 */
export function shimSafeArg(text: string, shell: AgentShell): string {
  if (!shell) return text
  const flat = text.replace(/\r?\n/g, ' ')
  if (shell === 'cmd') return flat
  const unquoted = flat.replace(/"/g, "'")
  return /\s/.test(unquoted) ? unquoted : `${unquoted} `
}
