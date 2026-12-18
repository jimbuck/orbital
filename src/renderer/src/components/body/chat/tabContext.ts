import { paneTabs } from '@shared/types'
import { useStore } from '@renderer/store'
import { fireAndForget } from '@renderer/lib/bridge'
import { openFile, openTab } from '@renderer/lib/openTab'
import { chatState } from '@renderer/lib/chatStore'
import { checkPaths, forgetMissing, knownTarget, toWorktreePath, type FileRef } from './fileRefs'

/**
 * Where a chat tab lives, and the two things a conversation opens: a URL and a
 * file. Looked up from the store at the moment of the click rather than passed
 * down as props, so the hundreds of markdown blocks in a long conversation
 * subscribe to nothing.
 *
 * Both open AWAY from the chat's own pane (the same rule the Search tab uses
 * for its hits): a conversation is something you keep reading, and a file that
 * opened on top of it would cost a click to get back from.
 */

export interface TabPlace {
  worktreeId: string
  paneId: string
  /** The Worktree's root on disk. */
  root: string
}

export function locateTab(tabId: string): TabPlace | null {
  for (const worktree of useStore.getState().worktrees) {
    for (const pane of worktree.panes) {
      if (paneTabs(pane).some((t) => t.id === tabId)) return { worktreeId: worktree.id, paneId: pane.id, root: worktree.path }
    }
  }
  return null
}

/** A reference as the editor wants it, or null when it is outside the tab's Worktree. */
export function worktreePathFor(tabId: string, path: string): string | null {
  const place = locateTab(tabId)
  if (!place) return null
  return toWorktreePath(path, chatState(tabId)?.session.cwd, place.root)
}

/**
 * Open a file reference from the chat. Main resolves where it points (the top
 * of this checkout first, then the session's directory, the project's other
 * repos, or any checkout an absolute path lands in), and the file opens there:
 * in a file tab beside the chat, in a tab of the checkout that holds it, or,
 * for a file outside every checkout, in its default app. False when it is not
 * a file Orbital can find.
 */
export async function openFileRef(tabId: string, ref: FileRef): Promise<boolean> {
  const place = locateTab(tabId)
  if (!place) return false
  // A click is a fresh question for a path last seen missing: the agent may have just written it.
  forgetMissing(tabId, ref.path)
  await checkPaths(tabId, [ref.path])
  const target = knownTarget(tabId, ref.path)
  if (!target) return false
  if ('external' in target) {
    fireAndForget(window.orbital.chatOpenExternalFile(tabId, target.external))
    return true
  }
  const here = target.worktreeId === place.worktreeId
  void openFile(target.worktreeId, target.path, { line: ref.line, avoidPaneId: here ? place.paneId : undefined })
  return true
}

/**
 * Open a link: in an Orbital browser tab, or in the system browser when the
 * user held the modifier (the terminal's rule for links, kept the same here).
 */
export function openUrl(tabId: string, url: string, external: boolean): void {
  if (!/^https?:\/\//i.test(url)) return
  const place = locateTab(tabId)
  if (external || !place) {
    fireAndForget(window.orbital.openExternal(url))
    return
  }
  fireAndForget(openTab(place.worktreeId, 'browser', { url }, place.paneId))
}
