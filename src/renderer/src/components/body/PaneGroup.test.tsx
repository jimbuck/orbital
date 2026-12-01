import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Worktree } from '@shared/types'
import { useStore } from '@renderer/store'

// Mock the tab bodies: this test is about PaneView's mount/visibility decision,
// not xterm/file-view internals. Both mocks record their `active` prop.
vi.mock('./TabStrip', () => ({ default: () => null }))
vi.mock('./BrowserTab', () => ({ default: () => null }))
vi.mock('./TerminalTab', () => ({
  default: ({ tab, active }: { tab: { id: string }; active: boolean }) => (
    <div data-testid={`term-${tab.id}`} data-active={String(active)} />
  )
}))
vi.mock('./FileTab', () => ({
  default: ({ tab, active }: { tab: { id: string }; active: boolean }) => (
    <div data-testid={`file-${tab.id}`} data-active={String(active)} />
  )
}))

import PaneGroup from './PaneGroup'

/** A worktree with one pane holding a terminal and two file tabs. */
function makeWorktree(activeTabId: string): Worktree {
  return {
    id: 'w1',
    repoId: 'p1',
    kind: 'root',
    name: 'main',
    path: '/tmp/w1',
    branch: 'main',
    status: 'idle',
    layout: null,
    panes: [
      {
        id: 'pane1',
        activeTabId,
        tabs: [
          { id: 'T1', worktreeId: 'w1', paneId: 'pane1', type: 'terminal', status: 'idle', config: {} },
          { id: 'F1', worktreeId: 'w1', paneId: 'pane1', type: 'file', config: { filePath: 'a.ts' } },
          { id: 'F2', worktreeId: 'w1', paneId: 'pane1', type: 'file', config: { filePath: 'b.ts' } }
        ]
      }
    ]
  } as unknown as Worktree
}

function seed(activeTabId: string): void {
  useStore.setState({
    repos: [{ id: 'p1' }],
    worktrees: [makeWorktree(activeTabId)],
    activeRepoId: 'p1',
    activeWorktreeId: 'w1',
    settings: null
  } as unknown as Parameters<typeof useStore.setState>[0])
}

describe('PaneView file tab mounting', () => {
  afterEach(cleanup)

  it('shows the active file tab and keeps the others mounted, hidden and inactive', () => {
    seed('F1')
    render(<PaneGroup />)
    const f1 = screen.getByTestId('file-F1')
    const f2 = screen.getByTestId('file-F2')
    expect(f1.getAttribute('data-active')).toBe('true')
    expect(f1.parentElement?.className).not.toContain('hidden')
    // Its unsaved draft lives in component state, so the other one stays in the DOM.
    expect(f2.getAttribute('data-active')).toBe('false')
    expect(f2.parentElement?.className).toContain('hidden')
  })

  it('keeps the same file tab DOM node while another tab is showing', () => {
    seed('F2')
    render(<PaneGroup />)
    const before = screen.getByTestId('file-F2')

    act(() => seed('T1'))
    const after = screen.getByTestId('file-F2')
    expect(after).toBe(before)
    expect(after.getAttribute('data-active')).toBe('false')
    expect(after.parentElement?.className).toContain('hidden')

    act(() => seed('F2'))
    expect(screen.getByTestId('file-F2')).toBe(before)
    expect(before.getAttribute('data-active')).toBe('true')
  })
})

describe('PaneView terminal tab mounting', () => {
  afterEach(cleanup)

  it("tells the terminal whether it is the pane's active tab, so it can take focus", () => {
    seed('F1')
    render(<PaneGroup />)
    expect(screen.getByTestId('term-T1').getAttribute('data-active')).toBe('false')

    act(() => seed('T1'))
    expect(screen.getByTestId('term-T1').getAttribute('data-active')).toBe('true')
  })
})

describe('PaneView active-pane tracking', () => {
  afterEach(cleanup)

  it('records the pane as the worktree\'s active pane on mousedown inside it', () => {
    seed('T1')
    useStore.setState({ activePaneIds: {} })
    render(<PaneGroup />)
    act(() => {
      fireEvent.mouseDown(screen.getByTestId('term-T1'))
    })
    expect(useStore.getState().activePaneIds).toEqual({ w1: 'pane1' })
  })

  it('records the pane on focus inside it', () => {
    seed('F1')
    useStore.setState({ activePaneIds: {} })
    render(<PaneGroup />)
    act(() => {
      fireEvent.focus(screen.getByTestId('file-F1'))
    })
    expect(useStore.getState().activePaneIds).toEqual({ w1: 'pane1' })
  })
})
