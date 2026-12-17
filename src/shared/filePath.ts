/**
 * File paths as the file tabs store and compare them.
 *
 * A file tab's `filePath` is relative to its worktree (or absolute, for a file
 * outside it) and always written with forward slashes, whatever produced it:
 * main's `path.relative` gives backslashes on Windows, and a CLI argument is
 * whatever the user typed. Comparing two of them ignores case only where the
 * filesystem usually does (Windows, macOS); the caller says which.
 */

/** `p` with forward slashes, the form a file tab stores. */
export const toSlashes = (p: string): string => p.replace(/\\/g, '/')

/** Whether file names on `platform` (a `process.platform` value) usually compare case-insensitively. */
export const foldsCase = (platform: string): boolean => platform === 'win32' || platform === 'darwin'

const norm = (p: string, foldCase: boolean): string => (foldCase ? toSlashes(p).toLowerCase() : toSlashes(p))

/** Whether two file paths name the same file: either slash, and any case when `foldCase`. */
export function samePath(a: string, b: string, foldCase: boolean): boolean {
  return norm(a, foldCase) === norm(b, foldCase)
}

/**
 * Where `path` ends up when `from` is renamed to `to`: itself, or anything
 * under it when `from` is a directory, moves; null when the rename doesn't
 * touch it. Compared like {@link samePath}; the result has forward slashes.
 */
export function movedPath(path: string, from: string, to: string, foldCase: boolean): string | null {
  const p = norm(path, foldCase)
  const f = norm(from, foldCase)
  if (p === f) return toSlashes(to)
  return p.startsWith(`${f}/`) ? toSlashes(to) + toSlashes(path).slice(from.length) : null
}

/**
 * Whether what follows `@` in the chat composer reads as a path to complete
 * (relative to here, from home, or absolute) rather than a name to search the
 * checkout for: `./`, `../`, `~/`, `/`, `C:/` or `C:\`, or `.`, `..`, `~` or a
 * bare drive on their own.
 */
export function isPathLike(query: string): boolean {
  return /^(?:\.{1,2}(?:[\\/]|$)|~(?:[\\/]|$)|[\\/]|[A-Za-z]:(?:[\\/]|$))/.test(query)
}
