import { tables } from '../runtime'
import type { TabFacts } from './service'

/**
 * Where a tab is and what it is doing, from the tables alone (no chat
 * session is touched, so the read-only CLI can use it too).
 */
export function tabFacts(tabId: string): TabFacts | undefined {
  const tab = tables.tabs.get(tabId)
  const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  if (!tab || !worktree) return undefined
  return {
    tabId,
    projectId: worktree.projectId,
    worktree: worktree.name,
    repo: worktree.repoId ? (tables.repos.get(worktree.repoId)?.name ?? null) : null,
    branch: worktree.branch,
    path: worktree.path,
    status: tab.status,
    ...(tab.config.delegation ? { delegation: tab.config.delegation } : {})
  }
}
