import { useStore, activePaneId } from '@renderer/store'
import { cleanIpcError } from '@renderer/lib/ipcError'

/**
 * Reopening conversations: the picker (closed chats and Claude's own sessions
 * for a worktree) and Ctrl+Shift+T, which reopens the latest closed chat.
 */

/** Open the Resume Session picker for a worktree (the active one by default), landing in `paneId`. */
export function openResumePicker(worktreeId?: string, paneId?: string): void {
  const s = useStore.getState()
  const wid = worktreeId ?? s.activeWorktreeId
  if (!wid) return
  s.openModal('resumeSession', { worktreeId: wid, paneId: paneId ?? activePaneId(s, wid) })
}

/** Reopen the active worktree's most recently closed chat. False when there is none to reopen. */
export async function reopenLastClosedChat(): Promise<boolean> {
  const s = useStore.getState()
  const wid = s.activeWorktreeId
  if (!wid) return false
  try {
    const list = await window.orbital.listResumableSessions(wid)
    const last = list.find((x) => x.source === 'closed')
    if (!last) return false
    await window.orbital.resumeSession(wid, last.key, activePaneId(useStore.getState(), wid))
    return true
  } catch (err) {
    console.error('could not reopen the closed chat', cleanIpcError(err))
    return false
  }
}
