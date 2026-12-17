import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Tab } from '@shared/types'
import { foldsCase, samePath as sameFilePath } from '@shared/filePath'
import { tables } from './runtime'

/**
 * Each open file has a `file` tab of its own, so opening a file that is
 * already open activates its tab rather than adding a duplicate. Shared by the
 * CLI (`orbital tab new file`) and the chat agent's open_file tool.
 */

export { toSlashes as fileTabPath } from '@shared/filePath'

/**
 * Compare two file paths the way the file tabs do: either slash, and any case
 * where the filesystem usually ignores it (Windows, macOS).
 */
function samePath(a: string, b: string): boolean {
  return sameFilePath(a, b, foldsCase(process.platform))
}

/** The `file` tab already showing `filePath` in a Worktree, if any. */
export function findFileTab(worktreeId: string, filePath: string): Tab | undefined {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return undefined
  for (const pane of worktree.panes) {
    const open = pane.tabs.find((t) => t.type === 'file' && !!t.config.filePath && samePath(t.config.filePath, filePath))
    if (open) return open
  }
  return undefined
}

/**
 * The absolute path `path` names, when it is one a file tab of the Worktree is
 * showing; otherwise null. A file tab normally holds a checkout-relative path,
 * read and saved through the git service's containment gate. It can also hold
 * an absolute path to a file anywhere on disk (open_file pointed outside the
 * checkout, or `orbital tab new file <abs>`), and then the open tab is the
 * grant: that one file can be read and saved, and nothing else. Repo content
 * (a markdown image src) still can't name its way out of the checkout.
 */
export function grantedExternalPath(worktreeId: string, path: string): string | null {
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  return findFileTab(worktreeId, path) ? resolve(path) : null
}

/** What a markdown preview inlines (lib/markdownAssets previewImageMime). */
const PREVIEW_IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i
const MARKDOWN = /\.(md|markdown|mdx)$/i

/**
 * The absolute path of an image a markdown file outside the checkout refers to
 * (`![](./diagram.png)`, `../assets/logo.png`), when an open file tab of the
 * Worktree shows that markdown file; otherwise null. The image has to sit
 * under the markdown file's root: the git repo it belongs to, or, outside any
 * repo, its own folder. The same rule a checkout's own markdown keeps to, with
 * that repo standing in for the checkout. Images only, so a reference in the
 * document can't pull anything else into the preview.
 */
export function grantedExternalAsset(worktreeId: string, path: string): string | null {
  if (typeof path !== 'string' || !isAbsolute(path) || !PREVIEW_IMAGE.test(path)) return null
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return null
  const full = resolve(path)
  for (const pane of worktree.panes) {
    for (const t of pane.tabs) {
      const md = t.type === 'file' ? t.config.filePath : undefined
      if (!md || !isAbsolute(md) || !MARKDOWN.test(md)) continue
      if (isUnder(assetRoot(resolve(md)), full)) return full
    }
  }
  return null
}

/** The nearest folder above `file` holding a `.git` (a repo or a worktree of one), else the file's own folder. */
function assetRoot(file: string): string {
  const own = dirname(file)
  for (let dir = own; ; ) {
    if (existsSync(join(dir, '.git'))) return dir
    const up = dirname(dir)
    if (up === dir) return own
    dir = up
  }
}

function isUnder(root: string, full: string): boolean {
  const rel = relative(root, full)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Bring an open file tab forward. A preview tab opened again on purpose is one
 * the user means to keep, so it is made permanent.
 */
export function activateFileTab(tab: Tab): void {
  tables.tabs.setActive(tab.paneId, tab.id)
  if (tab.config.preview) tables.tabs.updateConfig(tab.id, { ...tab.config, preview: false })
}
