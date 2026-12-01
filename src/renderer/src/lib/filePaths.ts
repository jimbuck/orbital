import { isMac, isWindows } from './platform'
import { movedPath as movedFilePath, samePath as sameFilePath } from '@shared/filePath'

/**
 * File paths as the renderer's file tabs compare them (see shared/filePath):
 * either slash, and any case on Windows and macOS, whose filesystems usually
 * ignore it — the same rule main/file-tabs applies.
 */

/** Whether file names compare case-insensitively on this OS. */
export const FOLD_CASE = isWindows || isMac

/** Whether two file paths name the same file. */
export const samePath = (a: string, b: string, foldCase = FOLD_CASE): boolean => sameFilePath(a, b, foldCase)

/**
 * Where `path` ends up when `from` is renamed to `to`: itself, or anything
 * under it when `from` is a directory, moves; null when the rename doesn't
 * touch it. Compared like {@link samePath}; the result has forward slashes.
 */
export const movedPath = (path: string, from: string, to: string, foldCase = FOLD_CASE): string | null =>
  movedFilePath(path, from, to, foldCase)

/** Whether `path` is `dir` or lies under it (compared like {@link samePath}). */
export const isWithin = (path: string, dir: string, foldCase = FOLD_CASE): boolean =>
  movedPath(path, dir, dir, foldCase) !== null
