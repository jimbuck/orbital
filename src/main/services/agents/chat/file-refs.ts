import { posix, win32 } from 'node:path'
import type { ChatPathTarget } from '@shared/chat'

/**
 * Where a file reference in a chat reply points.
 *
 * Agents write paths every which way: relative to the repo's top level (the
 * usual case), relative to the directory they are working in, absolute, or
 * into another checkout entirely (a child agent's worktree, a sibling repo of
 * the project). Resolving here, in one place, keeps the link and the click in
 * agreement: a reference is linked only when it resolves to a real file, and a
 * click opens exactly what was resolved.
 */

export interface ResolveDeps {
  /** The tab's own worktree: relative references start from its top level. */
  root: string
  /** The session's working directory, when it is not `root`. */
  cwd?: string
  /** Further directories the agent was given (the project's other repos). */
  addDirs: readonly string[]
  /** Every checkout Orbital knows: a file inside one opens in a tab there. */
  worktrees: readonly { id: string; path: string }[]
  /** The tab's own worktree id: preferred when checkouts nest. */
  ownWorktreeId: string
  isFile: (abs: string) => Promise<boolean>
  /** Path flavour; tests pass win32 or posix. */
  platform?: NodeJS.Platform
}

const LINE_SUFFIX = /(?::\d+){1,2}$/

/** `child` under `parent` → the part below it, with forward slashes; null when outside. */
export function under(parent: string, child: string, platform: NodeJS.Platform = process.platform): string | null {
  const win = platform === 'win32'
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
    return win ? s.toLowerCase() : s
  }
  const pa = norm(parent)
  const ch = norm(child)
  if (ch === pa) return ''
  if (!ch.startsWith(`${pa}/`)) return null
  return child.replace(/[\\/]+/g, '/').slice(parent.replace(/[\\/]+/g, '/').replace(/\/+$/, '').length + 1)
}

/** A real file → the Orbital checkout it belongs to (the deepest, preferring the tab's own), or outside all of them. */
function place(abs: string, deps: ResolveDeps): ChatPathTarget {
  let best: { id: string; rel: string; depth: number } | null = null
  for (const wt of deps.worktrees) {
    const rel = under(wt.path, abs, deps.platform)
    if (rel === null || rel === '') continue
    const depth = wt.path.length + (wt.id === deps.ownWorktreeId ? 0.5 : 0)
    if (!best || depth > best.depth) best = { id: wt.id, rel, depth }
  }
  return best ? { worktreeId: best.id, path: best.rel } : { external: abs }
}

/** Where one reference points, or null when it is not a file Orbital can find. */
export async function resolveChatPath(raw: string, deps: ResolveDeps): Promise<ChatPathTarget | null> {
  const p = raw.trim().replace(LINE_SUFFIX, '')
  if (!p || p.length > 1024 || p.includes('\0')) return null
  const win = (deps.platform ?? process.platform) === 'win32'
  const { isAbsolute, resolve } = win ? win32 : posix
  // On Windows only a drive or UNC path is absolute: `/src/a.ts` is the repo's.
  const absolute = win ? /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p) : isAbsolute(p)

  const candidates: string[] = []
  if (absolute) candidates.push(resolve(p))
  // A relative path, or a rooted one that may really mean the repo's top
  // (`/src/a.ts`). The top level first: that is how agents write paths far
  // more often than not, and what a bare `src/a.ts` means to the human.
  const rooted = /^[\\/](?![\\/])/.test(p)
  if (!absolute || rooted) {
    const rel = p.replace(/^[\\/]+/, '')
    const bases = [deps.root, deps.cwd, ...deps.addDirs].filter((b): b is string => !!b)
    for (const base of bases) {
      const abs = resolve(base, rel)
      // `../../etc/passwd`: a relative reference never leaves the directories the agent was given.
      if (bases.some((b) => under(b, abs, deps.platform) !== null)) candidates.push(abs)
    }
  }

  const seen = new Set<string>()
  for (const abs of candidates) {
    const key = win ? abs.toLowerCase() : abs
    if (seen.has(key)) continue
    seen.add(key)
    if (await deps.isFile(abs)) return place(abs, deps)
  }
  return null
}

/** Normalise for comparing an opened path against what was resolved. */
export const samePathKey = (p: string, platform: NodeJS.Platform = process.platform): string => {
  const win = platform === 'win32'
  const s = (win ? win32 : posix).resolve(p).replace(/\\/g, '/')
  return win ? s.toLowerCase() : s
}

/**
 * Extensions that run something when "opened". An external file of one of
 * these kinds is shown in its folder instead: a link in an agent's reply must
 * never be one click away from executing code.
 */
const RUNNABLE = new Set([
  'exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'scr', 'pif',
  'lnk', 'url', 'reg', 'hta', 'cpl', 'jar', 'sh', 'bash', 'zsh', 'command', 'app', 'appimage', 'run', 'py', 'pyw',
  'rb', 'pl', 'deb', 'rpm', 'pkg', 'dmg', 'desktop', 'scf', 'application', 'gadget', 'msc', 'inf', 'ins', 'isp'
])

export function opensSafely(abs: string): boolean {
  const name = abs.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return !RUNNABLE.has(name.slice(dot + 1).toLowerCase())
}
