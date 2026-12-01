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
 * Bring an open file tab forward. A preview tab opened again on purpose is one
 * the user means to keep, so it is made permanent.
 */
export function activateFileTab(tab: Tab): void {
  tables.tabs.setActive(tab.paneId, tab.id)
  if (tab.config.preview) tables.tabs.updateConfig(tab.id, { ...tab.config, preview: false })
}
