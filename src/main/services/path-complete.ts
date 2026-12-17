/**
 * Path completion for the chat composer's `@` mentions: what is in the folder
 * a partly typed path points into, anywhere on disk (`../other-repo/`,
 * `~/notes/`, `C:/data/`), so the human can mention files and folders outside
 * the project as easily as inside it.
 *
 * One directory is read per call, and only its entry names: no recursion, no
 * stat per entry (the dirent says file or folder), and at most SCAN_LIMIT
 * entries looked at, so a huge folder costs no more than a big one.
 */
import { opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { PathCompletion } from '@shared/types'

/** Entries returned, and entries read before giving up on finding more. */
const RESULT_LIMIT = 40
const SCAN_LIMIT = 5_000

/** `typed` split at its last separator: the folder part (kept as typed) and the name being typed. */
function split(typed: string): { dir: string; name: string } {
  const cut = Math.max(typed.lastIndexOf('/'), typed.lastIndexOf('\\'))
  return cut === -1 ? { dir: '', name: typed } : { dir: typed.slice(0, cut + 1), name: typed.slice(cut + 1) }
}

/** The folder a typed folder part names, from `base`. */
function folderFor(dir: string, base: string): string {
  if (dir === '') return base
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return resolve(homedir(), dir.slice(2) || '.')
  return isAbsolute(dir) ? resolve(dir) : resolve(base, dir)
}

/**
 * What can follow `typed` (the text after `@`), read from the folder it points
 * into, resolved from `base` (the chat's checkout). Folders first, then files,
 * each by name; names starting with a dot only once a dot is typed. Each
 * completion is the whole path as it should read after `@`, with `/` as the
 * separator and a trailing `/` on a folder. Never throws: an unreadable or
 * missing folder completes to nothing.
 */
export async function completePath(typed: string, base: string, platform: NodeJS.Platform = process.platform): Promise<PathCompletion[]> {
  // `..`, `.`, `~` and a bare drive on their own are folders to step into.
  const t = typed === '..' || typed === '.' || typed === '~' || /^[A-Za-z]:$/.test(typed) ? `${typed}/` : typed
  const { dir, name } = split(t)
  const folder = folderFor(dir, base)
  // `~` becomes the home folder itself: what the agent reads is a plain path.
  const shown = dir.startsWith('~') ? `${homedir()}/${dir.slice(2)}` : dir
  const prefix = shown.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  const fold = platform === 'win32' || platform === 'darwin'
  const want = fold ? name.toLowerCase() : name
  const showHidden = name.startsWith('.')
  const out: PathCompletion[] = []
  let seen = 0
  try {
    const handle = await opendir(folder, { bufferSize: 256 })
    for await (const entry of handle) {
      if (++seen > SCAN_LIMIT) break
      const n = entry.name
      if (!showHidden && n.startsWith('.')) continue
      if (!(fold ? n.toLowerCase() : n).startsWith(want)) continue
      // A link is offered as what it is named; whether it leads to a folder is the agent's to find out.
      const isDir = entry.isDirectory()
      out.push({ path: `${prefix}${n}${isDir ? '/' : ''}`, name: n, dir: isDir })
    }
  } catch {
    return []
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.dir ? -1 : 1))
  return out.slice(0, RESULT_LIMIT)
}
