import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DelegationView, MergedChildWorktree, Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { DelegationDock } from './DelegationDock'
import { __resetMarkdownCache } from './markdown'

/**
 * The two strips under a chat's header: the Subagents card of an agent that
 * delegated, and the "Started by" line of one that was delegated to.
 */

function agentTab(id: string, worktreeId: string, config: Tab['config'] = {}): Tab {
  return { id, worktreeId, paneId: `${worktreeId}-pane`, type: 'agent', status: 'idle', position: 0, config: { agentId: 'claude', view: 'chat', ...config } }
}

function worktree(id: string, name: string, branch: string, tabs: Tab[]): Worktree {
  return {
    id,
    repoId: 'r1',
    projectId: 'pr1',
    kind: id === 'w-root' ? 'root' : 'linked',
    name,
    path: `C:/w/${name}`,
    branch,
    status: 'idle',
    taskId: null,
    layout: { type: 'pane', paneId: `${id}-pane` },
    createdAt: 0,
    panes: [{ id: `${id}-pane`, worktreeId: id, activeTabId: tabs[0]?.id ?? null, tabs }]
  } as unknown as Worktree
}

function agent(seq: number, parentTabId: string | null, over: Partial<DelegationView> = {}): DelegationView {
  return {
    id: `d${seq}`,
    seq,
    projectId: 'pr1',
    parentTabId,
    childTabId: `c${seq}`,
    rootTabId: 'root',
    depth: 1,
    brief: `Brief for agent ${seq}`,
    outcome: null,
    result: null,
    childStatus: 'working',
    lastReport: null,
    updatedAt: 0,
    ...over
  }
}

const root = agentTab('root', 'w-root')
const c1 = agentTab('c1', 'w1', { delegation: { id: 'd1', parentTabId: 'root', rootTabId: 'root', depth: 1 } })
const c2 = agentTab('c2', 'w2', { delegation: { id: 'd2', parentTabId: 'root', rootTabId: 'root', depth: 1 } })
const c3 = agentTab('c3', 'w3', { delegation: { id: 'd3', parentTabId: 'c1', rootTabId: 'root', depth: 2 } })

const worktrees = [
  worktree('w-root', 'orbital', 'main', [root]),
  worktree('w1', 'api-auth', 'feat/api-auth', [c1]),
  worktree('w2', 'ui-login', 'feat/ui-login', [c2]),
  worktree('w3', 'auth-tests', 'feat/auth-tests', [c3])
]

const tree: DelegationView[] = [
  agent(1, 'root', {
    outcome: 'reported',
    childStatus: 'idle',
    result: 'Token refresh is merged.',
    lastReport: { kind: 'done', text: 'Token refresh is merged.\n\nBranch `feat/api-auth`, 4 tests added.', auto: false, at: 1 }
  }),
  agent(2, 'root', { childStatus: 'needs_attention', outcome: 'blocked', lastReport: { kind: 'blocked', text: 'Which button style?', auto: true, at: 2 } }),
  agent(3, 'c1', { depth: 2 }),
  agent(4, 'root', { childTabId: null, childStatus: null, outcome: 'cancelled' })
]

let bridge: Record<string, ReturnType<typeof vi.fn>>

function setStore(agents: DelegationView[], extra: Record<string, unknown> = {}): void {
  act(() => {
    useStore.setState({
      worktrees,
      repos: [{ id: 'r1', name: 'raptor', projectId: 'pr1' }],
      projects: [],
      railFolders: [],
      settings: null,
      activeWorktreeId: 'w-root',
      activePaneIds: {},
      delegations: { agents, attention: {}, inbox: {} },
      ...extra
    } as never)
  })
}

beforeEach(() => {
  __resetMarkdownCache()
  bridge = {
    setActiveTab: vi.fn(async () => undefined),
    setRailFolderCollapsed: vi.fn(async () => undefined),
    chatResolvePaths: vi.fn(async () => ({})),
    delegationMergedWorktrees: vi.fn(async () => [] as MergedChildWorktree[]),
    removeDelegationWorktrees: vi.fn(async () => ({ removed: [], failed: [] }))
  }
  vi.stubGlobal('orbital', bridge)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  setStore(tree)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useStore.setState({ delegations: { agents: [], attention: {}, inbox: {} } })
})

const card = (): HTMLElement => screen.getByRole('region', { name: 'Subagents' })
const rows = (): HTMLElement[] => within(card()).getAllByRole('listitem')
const row = (handle: string): HTMLElement => rows().find((li) => li.textContent?.includes(handle)) as HTMLElement

describe('the Subagents card', () => {
  it('draws nothing for an agent that neither delegated nor was delegated to', () => {
    setStore([])
    const { container } = render(<DelegationDock tab={root} />)
    expect(container.innerHTML).toBe('')
  })

  it('lists the root’s tree: handle, worktree, repo and branch, how each stands, and the first line of its last report', () => {
    render(<DelegationDock tab={root} />)
    expect(within(card()).getByText('Subagents')).toBeTruthy()
    // Parents before their children, siblings by handle.
    expect(rows().map((li) => /@\d+/.exec(li.textContent ?? '')?.[0])).toEqual(['@1', '@3', '@2', '@4'])

    const first = row('@1')
    expect(within(first).getByText('api-auth')).toBeTruthy()
    expect(within(first).getByText('raptor · feat/api-auth')).toBeTruthy()
    expect(within(first).getByText('done')).toBeTruthy()
    expect(within(first).getByText('Token refresh is merged.')).toBeTruthy()
    // Only the first line shows; the whole report is the row's tooltip.
    expect(within(first).queryByText(/4 tests added/)).toBeNull()
    expect(within(first).getByRole('button', { name: /api-auth/ }).getAttribute('title')).toContain('4 tests added')

    // A child of a child is indented under it.
    const pad = (li: HTMLElement): string => (li.firstElementChild as HTMLElement).style.paddingLeft
    expect(pad(row('@1'))).toBe('8px')
    expect(pad(row('@3'))).toBe('24px')
    // Until an agent reports, its row says what it was asked.
    expect(within(row('@3')).getByText('Brief for agent 3')).toBeTruthy()

    expect(within(row('@2')).getByText('needs you')).toBeTruthy()
    expect(within(row('@4')).getByText('tab closed')).toBeTruthy()
    expect(within(row('@4')).getByText('stopped')).toBeTruthy()
  })

  it('reuses the status dot: live status, and done once a finished agent is at rest', () => {
    render(<DelegationDock tab={root} />)
    expect(row('@1').querySelector('.border-green')).toBeTruthy()
    expect(row('@2').querySelector('.animate-beacon')).toBeTruthy()
    expect(row('@3').querySelector('.spinner')).toBeTruthy()
  })

  it('sums the tree up on its fold line, and folds', () => {
    render(<DelegationDock tab={root} />)
    const fold = within(card()).getByRole('button', { name: /Subagents/ })
    expect(fold.textContent).toContain('4')
    expect(fold.textContent).toContain('1 needs you')
    expect(fold.textContent).toContain('1 working')
    expect(fold.textContent).toContain('1 done')
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(within(card()).queryAllByRole('listitem')).toHaveLength(0)
  })

  it('jumps to an agent’s worktree and brings its tab forward on a click', () => {
    render(<DelegationDock tab={root} />)
    fireEvent.click(within(row('@3')).getByRole('button', { name: /auth-tests/ }))
    expect(useStore.getState().activeWorktreeId).toBe('w3')
    expect(useStore.getState().activePaneIds.w3).toBe('w3-pane')
    expect(bridge.setActiveTab).toHaveBeenCalledWith('w3-pane', 'c3')
  })

  it('does not offer to jump to an agent whose tab is closed', () => {
    render(<DelegationDock tab={root} />)
    const closed = within(row('@4')).getAllByRole('button')[0] as HTMLButtonElement
    expect(closed.disabled).toBe(true)
    fireEvent.click(closed)
    expect(bridge.setActiveTab).not.toHaveBeenCalled()
  })

  it('opens a row to the whole last report and the brief', () => {
    render(<DelegationDock tab={root} />)
    fireEvent.click(within(row('@1')).getByRole('button', { name: "Show @1's report and brief" }))
    expect(within(row('@1')).getByText('Last report')).toBeTruthy()
    expect(within(row('@1')).getByText(/4 tests added/)).toBeTruthy()
    expect(within(row('@1')).getByText('Brief for agent 1')).toBeTruthy()
  })

  it('shows an agent in the middle of a tree only what is under it', () => {
    render(<DelegationDock tab={c1} />)
    expect(rows().map((li) => /@\d+/.exec(li.textContent ?? '')?.[0])).toEqual(['@3'])
    // Cleaning up is the root's to offer.
    expect(screen.queryByRole('button', { name: /Clean up merged worktrees/ })).toBeNull()
  })
})

describe('cleaning up merged worktrees', () => {
  const merged: MergedChildWorktree[] = [
    { worktreeId: 'w1', name: 'api-auth', repo: 'raptor', branch: 'feat/api-auth', path: 'C:/w/api-auth', mergedInto: 'main', handles: ['@1'] },
    { worktreeId: 'w9', name: 'docs', repo: 'raptor', branch: 'feat/docs', path: 'C:/w/docs', mergedInto: 'main', handles: ['@6', '@8'] }
  ]

  it('is offered only once an agent has finished', () => {
    setStore([agent(1, 'root'), agent(2, 'root', { outcome: 'blocked' })])
    render(<DelegationDock tab={root} />)
    expect(screen.queryByRole('button', { name: /Clean up merged worktrees/ })).toBeNull()
    expect(bridge.delegationMergedWorktrees).not.toHaveBeenCalled()
  })

  it('asks main on demand, lists what is merged ticked, and removes what stays ticked', async () => {
    bridge.delegationMergedWorktrees.mockResolvedValue(merged)
    bridge.removeDelegationWorktrees.mockResolvedValue({ removed: ['w1'], failed: [] })
    render(<DelegationDock tab={root} />)
    expect(bridge.delegationMergedWorktrees).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Clean up merged worktrees/ }))
    expect(bridge.delegationMergedWorktrees).toHaveBeenCalledWith('root')
    expect(screen.getByRole('status').textContent).toContain('Checking which branches are merged')

    const docs = (await screen.findByRole('checkbox', { name: /docs/ })) as HTMLInputElement
    const api = screen.getByRole('checkbox', { name: /api-auth/ }) as HTMLInputElement
    expect(api.checked && docs.checked).toBe(true)
    expect(screen.getByText('raptor · feat/docs → main')).toBeTruthy()
    expect(screen.getByText('@6 @8')).toBeTruthy()

    fireEvent.click(docs)
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 worktree' }))
    expect(bridge.removeDelegationWorktrees).toHaveBeenCalledWith('root', ['w1'])
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Removed 1 worktree'))
    // What was not removed is still on offer.
    expect(screen.queryByRole('checkbox', { name: /api-auth/ })).toBeNull()
    expect(screen.getByRole('checkbox', { name: /docs/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('says why a worktree could not be removed, and leaves it listed', async () => {
    bridge.delegationMergedWorktrees.mockResolvedValue(merged)
    bridge.removeDelegationWorktrees.mockResolvedValue({
      removed: ['w9'],
      failed: [{ worktreeId: 'w1', error: 'api-auth has uncommitted changes now.' }]
    })
    render(<DelegationDock tab={root} />)
    fireEvent.click(screen.getByRole('button', { name: /Clean up merged worktrees/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove 2 worktrees' }))
    expect(bridge.removeDelegationWorktrees).toHaveBeenCalledWith('root', ['w1', 'w9'])
    expect((await screen.findByRole('alert')).textContent).toBe('api-auth has uncommitted changes now.')
    const left = screen.getByRole('checkbox', { name: /api-auth/ }) as HTMLInputElement
    // Asking again is a choice, not the default.
    expect(left.checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Remove 0 worktrees' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('says so when nothing is merged, and when main cannot tell', async () => {
    render(<DelegationDock tab={root} />)
    fireEvent.click(screen.getByRole('button', { name: /Clean up merged worktrees/ }))
    expect(await screen.findByText(/No merged worktrees to clean up/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    bridge.delegationMergedWorktrees.mockRejectedValue(new Error('git is not on the PATH'))
    fireEvent.click(screen.getByRole('button', { name: /Clean up merged worktrees/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('git is not on the PATH')
  })
})

describe('the "Started by" line', () => {
  it('names the parent by handle, links back to its tab, and shows the brief on request', () => {
    render(<DelegationDock tab={c3} />)
    const line = screen.getByRole('region', { name: 'Started by another agent' })
    expect(line.textContent).toContain('@3')
    expect(line.textContent).toContain('Started by')
    expect(within(line).queryByText('Brief for agent 3')).toBeNull()

    fireEvent.click(within(line).getByRole('button', { name: '@1' }))
    expect(useStore.getState().activeWorktreeId).toBe('w1')
    expect(bridge.setActiveTab).toHaveBeenCalledWith('w1-pane', 'c1')

    fireEvent.click(within(line).getByRole('button', { name: 'Brief' }))
    expect(within(line).getByText('Brief for agent 3')).toBeTruthy()
  })

  it('names the agent the human started by its tab and Worktree', () => {
    render(<DelegationDock tab={c2} />)
    const line = screen.getByRole('region', { name: 'Started by another agent' })
    expect(within(line).getByRole('button', { name: 'Claude in orbital' })).toBeTruthy()
    expect(within(line).getByText('needs you')).toBeTruthy()
  })

  it('sits above the card of a child that has children of its own', () => {
    render(<DelegationDock tab={c1} />)
    const regions = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(regions).toEqual(['Started by another agent', 'Subagents'])
  })

  it('says so when the parent has closed, and who the child reports to now', () => {
    const orphan = agentTab('c5', 'w2', { delegation: { id: 'd5', parentTabId: 'gone', rootTabId: 'root', depth: 2 } })
    setStore([...tree, agent(5, 'root', { depth: 2, outcome: 'orphaned' })], {
      worktrees: [...worktrees.slice(0, 2), worktree('w2', 'ui-login', 'feat/ui-login', [c2, orphan])]
    })
    render(<DelegationDock tab={orphan} />)
    const line = screen.getByRole('region', { name: 'Started by another agent' })
    expect(line.textContent).toContain('an agent that has since closed')
    expect(line.textContent).toContain('reports to')
    expect(within(line).getByRole('button', { name: 'Claude in orbital' })).toBeTruthy()
    expect(within(line).getByText('orphaned')).toBeTruthy()
  })

  it('still says who started a child whose tree is no longer tracked', () => {
    setStore([])
    render(<DelegationDock tab={c1} />)
    const line = screen.getByRole('region', { name: 'Started by another agent' })
    expect(within(line).getByRole('button', { name: 'Claude in orbital' })).toBeTruthy()
    expect(within(line).queryByRole('button', { name: 'Brief' })).toBeNull()
  })
})
