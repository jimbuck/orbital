import type { ChildrenOnClose, DelegationView, Tab } from '@shared/types'
import { useStore } from '@renderer/store'
import { openChildrenOf } from './delegation'

/**
 * Closing an agent tab whose delegated children are still open: stop them,
 * leave them running, or cancel (docs/agent-delegation-plan.md §6).
 *
 * Every path that closes tabs and already asks about unsaved files asks this
 * too, after it: the tab strip's close buttons and menus, and the command
 * palette's Close Active Tab and Close Pane. One prompt, the window-level
 * DelegationCloseHost, answers `store.childrenClose`; an answer is checked
 * against the request still being the live one, as in lib/unsavedClose.
 * A close that asks nothing (a Worktree removed from the rail) leaves the
 * children running, which is main's default.
 */

let lastId = 0

/** The open children of `tab` that the close of `closing` would leave behind. */
function leftBehind(agents: readonly DelegationView[], tab: Tab, closing: ReadonlySet<string>): DelegationView[] {
  if (tab.type !== 'agent') return []
  // A child closing in the same sweep is cancelled by its own close: nothing to ask.
  return openChildrenOf(agents, tab.id).filter((a) => !a.childTabId || !closing.has(a.childTabId))
}

/**
 * Ask what becomes of the open children of `tabs`, then run `then` with the
 * answer. Returns false, having asked nothing and run nothing, when none of
 * the tabs has any: the caller carries on as it would have. Cancel drops the
 * whole close. A close already waiting is replaced.
 */
export function closeChildrenFirst(tabs: Tab[], then: (children: ChildrenOnClose) => void): boolean {
  const agents = useStore.getState().delegations.agents
  if (agents.length === 0) return false
  const closing = new Set(tabs.map((t) => t.id))
  const parents: Tab[] = []
  let count = 0
  for (const tab of tabs) {
    const n = leftBehind(agents, tab, closing).length
    if (n === 0) continue
    parents.push(tab)
    count += n
  }
  if (count === 0) return false
  useStore.setState({ childrenClose: { id: ++lastId, parents, closing: tabs.length, count, then } })
  return true
}

/** Stop, or Leave running: the close goes ahead with that (if `id` is still the close being asked about). */
export function answerChildrenClose(id: number, children: ChildrenOnClose): void {
  const live = useStore.getState().childrenClose
  if (!live || live.id !== id) return
  useStore.setState({ childrenClose: null })
  live.then(children)
}

/** Cancel: nothing closes. */
export function cancelChildrenClose(id: number): void {
  if (useStore.getState().childrenClose?.id === id) useStore.setState({ childrenClose: null })
}

/** Close `tabs`, telling main what was chosen for each one that has open children. */
export function closeTabsAsked(tabs: Tab[], children: ChildrenOnClose): void {
  const agents = useStore.getState().delegations.agents
  for (const tab of tabs) {
    const parent = tab.type === 'agent' && openChildrenOf(agents, tab.id).length > 0
    void (parent ? window.orbital.closeTab(tab.id, { children }) : window.orbital.closeTab(tab.id))
  }
}

/**
 * Close a pane whose `tabs` were asked about. Closing a pane says nothing
 * about children (main leaves them running), so a stop closes the tabs that
 * have them first, each with the answer, and then the pane.
 */
export async function closePaneAsked(worktreeId: string, paneId: string, tabs: Tab[], children: ChildrenOnClose): Promise<void> {
  if (children === 'stop') {
    const agents = useStore.getState().delegations.agents
    const parents = tabs.filter((t) => t.type === 'agent' && openChildrenOf(agents, t.id).length > 0)
    await Promise.all(parents.map((t) => window.orbital.closeTab(t.id, { children: 'stop' })))
  }
  await window.orbital.closePane(worktreeId, paneId)
}
