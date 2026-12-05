import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { DelegationView, Pane, Tab, TabConfig, TabType, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'

// TabStrip pulls in PaneGroup for the drag type, and PaneGroup pulls in the
// terminal (xterm, which wants a canvas).
vi.mock('./PaneGroup', () => ({ TAB_DND: 'application/x-orbital-tab' }))
import TabStrip from './TabStrip'
import UnsavedCloseHost from './UnsavedCloseHost'
import DelegationCloseHost from './DelegationCloseHost'

/**
 * Agent tabs on the strip, once agents delegate to agents: what a chip says
 * about the agents its agent started, and closing one that still has some.
 */

function open(seq: number, parentTabId: string, over: Partial<DelegationView> = {}): DelegationView {
  return {
    id: `d${seq}`,
    seq,
    projectId: 'pr1',
    parentTabId,
    childTabId: `c${seq}`,
    rootTabId: 'A1',
    depth: 1,
    brief: 'Do the thing',
    outcome: null,
    result: null,
    childStatus: 'working',
    lastReport: null,
    updatedAt: 0,
    ...over
  }
}

function stripTab(id: string, type: TabType, config: TabConfig = {}, status: Tab['status'] = null): Tab {
  return { id, worktreeId: 'w1', paneId: 'pane1', type, status, position: 0, config }
}

const agentTab = (id: string, config: TabConfig = {}, status: Tab['status'] = 'idle'): Tab =>
  stripTab(id, 'agent', { agentId: 'claude', view: 'chat', ...config }, status)

let bridge: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  bridge = {
    setActiveTab: vi.fn(async () => undefined),
    closeTab: vi.fn(async () => undefined),
    closePane: vi.fn(async () => undefined),
    terminalAlive: vi.fn(async () => false)
  }
  vi.stubGlobal('orbital', bridge)
  useStore.setState({
    repos: [{ id: 'p1' }],
    settings: null,
    devServers: {},
    dirtyTabs: {},
    unsavedClose: null,
    childrenClose: null,
    delegations: { agents: [], attention: {}, inbox: {} }
  } as unknown as Parameters<typeof useStore.setState>[0])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useStore.setState({ childrenClose: null, dirtyTabs: {}, delegations: { agents: [], attention: {}, inbox: {} } })
})

function delegations(agents: DelegationView[], attention: Record<string, number> = {}, inbox: Record<string, number> = {}): void {
  act(() => {
    useStore.setState({ delegations: { agents, attention, inbox } })
  })
}

/** The strip, and the window-level prompts that answer its closes (as App mounts them). */
function strip(tabs: Tab[], opts: { panes?: number } = {}): void {
  const pane: Pane = { id: 'pane1', worktreeId: 'w1', activeTabId: tabs[0]?.id ?? null, tabs }
  const extra: Pane[] = Array.from({ length: (opts.panes ?? 1) - 1 }, (_, i) => ({
    id: `pane${i + 2}`,
    worktreeId: 'w1',
    activeTabId: null,
    tabs: []
  }))
  const worktree = {
    id: 'w1',
    repoId: 'p1',
    kind: 'root',
    name: 'main',
    path: '/tmp/w1',
    branch: 'main',
    status: 'idle',
    layout: null,
    panes: [pane, ...extra]
  } as unknown as Worktree
  act(() => {
    useStore.setState({ worktrees: [worktree] } as unknown as Parameters<typeof useStore.setState>[0])
  })
  render(
    <>
      <TabStrip pane={pane} worktree={worktree} />
      <UnsavedCloseHost />
      <DelegationCloseHost />
    </>
  )
}

const chip = (title: string): HTMLElement => screen.getByText(title).closest('[role="tab"]') as HTMLElement
const dialog = (): HTMLElement | null => screen.queryByRole('dialog')
/** Let the close chain's awaits (terminalAlive, a pane's tab closes) land. */
const flush = (): Promise<void> => act(async () => new Promise((r) => setTimeout(r, 0)))
const closeChip = (title: string): void => fireEvent.click(within(chip(title)).getByRole('button', { name: 'Close tab' }))
const closeOthers = (keep: string): void => {
  fireEvent.contextMenu(chip(keep))
  fireEvent.click(screen.getByText('Close other tabs'))
}
const closePane = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Pane options' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Close pane' }))
}

describe('badges on an agent tab', () => {
  it('shows nothing while none of its agents waits and nothing is undelivered', () => {
    strip([agentTab('A1')])
    delegations([open(1, 'A1')])
    expect(screen.queryByTestId('agents-attention')).toBeNull()
    expect(screen.queryByTestId('agents-inbox')).toBeNull()
  })

  it('counts the agents in its tree that need someone, on the root’s chip only', () => {
    strip([agentTab('A1'), agentTab('A2', { title: 'Other' })])
    delegations([open(1, 'A1'), open(2, 'A1')], { A1: 2 })
    const badge = within(chip('Claude')).getByTestId('agents-attention')
    expect(badge.textContent).toBe('2')
    expect(badge.getAttribute('aria-label')).toBe('2 of its agents need you')
    expect(badge.className).toContain('text-amber-2')
    expect(within(chip('Other')).queryByTestId('agents-attention')).toBeNull()

    delegations([open(1, 'A1')], { A1: 1 })
    expect(within(chip('Claude')).getByTestId('agents-attention').getAttribute('aria-label')).toBe('1 of its agents needs you')
  })

  it('counts a tab’s undelivered messages, and says when they will arrive', () => {
    strip([agentTab('A1', { view: 'terminal' }), agentTab('A2', { title: 'Other' })])
    delegations([open(1, 'A1')], {}, { A1: 3, A2: 1 })
    const waiting = within(chip('Claude')).getByTestId('agents-inbox')
    expect(waiting.textContent).toBe('3')
    expect(waiting.getAttribute('aria-label')).toBe('3 messages from its agents are waiting. Delivered once this tab is back in the chat view.')
    expect(within(chip('Other')).getByTestId('agents-inbox').getAttribute('aria-label')).toBe(
      '1 message from its agents is waiting. Delivered when its turn ends.'
    )
  })
})

describe('closing an agent whose agents are still open', () => {
  it('closes one with no open children as before, without asking', async () => {
    strip([agentTab('A1')])
    delegations([open(1, 'A1', { outcome: 'reported' }), open(2, 'A1', { outcome: 'cancelled' }), open(3, 'c1')])
    closeChip('Claude')
    await flush()
    expect(dialog()).toBeNull()
    expect(bridge.closeTab.mock.calls).toEqual([['A1']])
  })

  it('asks whether to stop its agents or leave them running, and Stop closes it with that', async () => {
    strip([agentTab('A1')])
    // Open, blocked and orphaned children are still running; a finished one is not asked about.
    delegations([open(1, 'A1'), open(2, 'A1', { outcome: 'blocked' }), open(3, 'A1', { outcome: 'orphaned' }), open(4, 'A1', { outcome: 'reported' })])
    closeChip('Claude')
    await flush()
    expect(within(dialog()!).getByText('Stop its 3 agents or leave them running?')).toBeTruthy()
    expect(dialog()!.textContent).toContain('Claude started agents that are still open.')
    expect(bridge.closeTab).not.toHaveBeenCalled()
    // The answer that loses nothing is the one under Enter.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Leave running' }))

    fireEvent.click(screen.getByRole('button', { name: 'Stop agents' }))
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'stop' }]])
    expect(dialog()).toBeNull()
  })

  it('Leave running closes it and leaves them to carry on', async () => {
    strip([agentTab('A1')])
    delegations([open(1, 'A1')])
    closeChip('Claude')
    await flush()
    expect(within(dialog()!).getByText('Stop its agent or leave it running?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Leave running' }))
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'orphan' }]])
    expect(dialog()).toBeNull()
  })

  it('Cancel, Escape and the scrim all keep the tab', async () => {
    strip([agentTab('A1')])
    delegations([open(1, 'A1')])
    closeChip('Claude')
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(dialog()).toBeNull()

    closeChip('Claude')
    await flush()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()

    closeChip('Claude')
    await flush()
    fireEvent.mouseDown(dialog()!.parentElement!)
    expect(dialog()).toBeNull()
    expect(bridge.closeTab).not.toHaveBeenCalled()
  })

  it('stands in for the still-running confirm: one prompt, not two', async () => {
    strip([agentTab('A1', {}, 'working')])
    delegations([open(1, 'A1')])
    closeChip('Claude')
    await flush()
    expect(screen.queryByText(/Its agent session is still running/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Leave running' }))
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'orphan' }]])
  })

  it('still confirms the other live tabs in the sweep after the agents are answered', async () => {
    strip([agentTab('A0', { title: 'Keep' }), agentTab('A1'), stripTab('T1', 'terminal')])
    bridge.terminalAlive.mockImplementation(async (id: string) => id === 'T1')
    delegations([open(1, 'A1')])
    closeOthers('Keep')
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Leave running' }))
    await flush()
    // The shell is still running: that gets its own confirm before anything closes.
    expect(screen.getByText(/Close 2 tabs\? Some still have running processes\./)).toBeTruthy()
    expect(bridge.closeTab).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close tabs' }))
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'orphan' }], ['T1']])
  })

  it('asks once when closing others, and passes the answer only to the tabs it is about', async () => {
    strip([agentTab('A0', { title: 'Keep' }), agentTab('A1'), agentTab('A2', { title: 'Second' }), stripTab('B1', 'browser')])
    delegations([open(1, 'A1'), open(2, 'A2'), open(3, 'A2'), open(9, 'A0')])
    closeOthers('Keep')
    await flush()
    expect(within(dialog()!).getByText('Stop their 3 agents or leave them running?')).toBeTruthy()
    expect(dialog()!.textContent).toContain('2 of the tabs you are closing started agents that are still open.')
    fireEvent.click(screen.getByRole('button', { name: 'Stop agents' }))
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'stop' }], ['A2', { children: 'stop' }], ['B1']])
  })

  it('does not ask about a child that is closing in the same sweep', async () => {
    strip([agentTab('A0', { title: 'Keep' }), agentTab('A1'), agentTab('c1', { title: 'Child' })])
    delegations([open(1, 'A1')])
    closeOthers('Keep')
    await flush()
    expect(dialog()).toBeNull()
    expect(bridge.closeTab.mock.calls.map((c) => c[0])).toEqual(['A1', 'c1'])
  })

  it('asks before closing the pane it is in: Stop closes the parent with that first, then the pane', async () => {
    strip([agentTab('A1'), stripTab('B1', 'browser')], { panes: 2 })
    delegations([open(1, 'A1')])
    closePane()
    expect(dialog()!.textContent).toContain('One of the 2 tabs you are closing, Claude, started an agent that is still open.')
    expect(bridge.closePane).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Stop agent' }))
    await flush()
    expect(bridge.closeTab.mock.calls).toEqual([['A1', { children: 'stop' }]])
    expect(bridge.closePane).toHaveBeenCalledWith('w1', 'pane1')
    expect(bridge.closeTab.mock.invocationCallOrder[0]).toBeLessThan(bridge.closePane.mock.invocationCallOrder[0])
  })

  it('Leave running closes the pane as it is, and Cancel leaves it open', async () => {
    strip([agentTab('A1')], { panes: 2 })
    delegations([open(1, 'A1')])
    closePane()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await flush()
    expect(bridge.closePane).not.toHaveBeenCalled()

    closePane()
    fireEvent.click(screen.getByRole('button', { name: 'Leave running' }))
    await flush()
    expect(bridge.closeTab).not.toHaveBeenCalled()
    expect(bridge.closePane).toHaveBeenCalledWith('w1', 'pane1')
  })

  it('asks about unsaved files first, then about the agents', async () => {
    strip([agentTab('A0', { title: 'Keep' }), stripTab('F1', 'file', { filePath: 'a.ts' }), agentTab('A1')])
    delegations([open(1, 'A1')])
    act(() => useStore.getState().markTabDirty('F1'))
    closeOthers('Keep')
    expect(within(dialog()!).getByText('a.ts')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
    await flush()
    expect(within(dialog()!).getByText('Stop its agent or leave it running?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Leave running' }))
    expect(bridge.closeTab.mock.calls).toEqual([['F1'], ['A1', { children: 'orphan' }]])
  })
})
