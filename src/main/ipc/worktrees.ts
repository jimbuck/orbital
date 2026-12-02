import { IPC } from '@shared/contract'
import { tables } from '../runtime'
import { createWorktree, removeWorktree, syncWorktreeEnv } from '../worktree-lifecycle'
import { resetWorktree } from '../status'
import { delegation } from '../delegation'
import { handle, broadcast } from './handle'

/** Worktrees: create / remove / rename, env resync, and the force status clear. */
export function register(): void {
  const h = handle
  // ---- worktrees / panes / tabs ----
  h(IPC.createWorktree, (_e, repoId, opts) =>
    createWorktree({
      repoId,
      branch: opts.branch,
      existingBranch: opts.existingBranch,
      name: opts.name,
      baseRef: opts.baseRef,
      taskId: opts.taskId,
      agent: opts.agent
    })
  )

  h(IPC.removeWorktree, (_e, worktreeId, opts) => removeWorktree(worktreeId, opts))

  h(IPC.renameWorktree, (_e, worktreeId, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    tables.worktrees.rename(worktreeId, trimmed)
    broadcast()
  })

  h(IPC.syncWorktreeEnv, (_e, worktreeId) => syncWorktreeEnv(worktreeId))

  // A finished root's merged child worktrees, and removing them (delegation/service.ts).
  h(IPC.delegationMergedWorktrees, (_e, rootTabId) => delegation().mergedChildWorktrees(rootTabId))
  h(IPC.removeDelegationWorktrees, (_e, rootTabId, worktreeIds) =>
    delegation().removeMergedChildWorktrees(rootTabId, worktreeIds)
  )

  h(IPC.clearWorktreeStatus, (_e, worktreeId) => resetWorktree(worktreeId))
}
