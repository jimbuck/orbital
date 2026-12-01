import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab, TabConfig, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetOpenFile, followRename, isWithin, movedPath, openFile, samePath } from './openTab'

/**
 * openFile: every file opener's rule for which tab shows a file — the one
 * already showing it, else the target pane's clean preview tab, else a new
 * one — and the diff / line request handed to that tab.
 */

const setState = (patch: Record<string, unknown>): void =>
  useStore.setState(patch as unknown as Parameters<typeof useStore.setState>[0])

function fileTab(id: string, paneId: string, config: TabConfig): Tab {
  return { id, worktreeId: 'w1', paneId, type: 'file', status: null, position: 0, config }
}

/** w1 with panes `left` and `right`, side by side, each holding its tabs (first active). */
function worktree(left: Tab[], right: Tab[] = []): Worktree {
  return {
    id: 'w1',
    repoId: 'p1',
    kind: 'root',
    name: 'w1',
    path: '/tmp/w1',
    branch: 'main',
    status: 'idle',
    taskId: null,
    createdAt: 0,
    layout: {
      type: 'split',
      id: 's',
      dir: 'row',
      ratio: 0.5,
      a: { type: 'pane', paneId: 'left' },
      b: { type: 'pane', paneId: 'right' }
    },
    panes: [
      { id: 'left', worktreeId: 'w1', activeTabId: left[0]?.id ?? null, tabs: left },
      { id: 'right', worktreeId: 'w1', activeTabId: right[0]?.id ?? null, tabs: right }
    ]
  } as unknown as Worktree
}

let bridge: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  __resetOpenFile()
  bridge = {
    createTab: vi.fn(async (worktreeId: string, paneId: string, type: 'file', config: TabConfig) => ({
      ...fileTab('NEW', paneId, config),
      worktreeId,
      type
    })),
    updateTabConfig: vi.fn(async () => undefined),
    setActiveTab: vi.fn(async () => undefined),
    splitPane: vi.fn(async () => ({ id: 'split-new' }))
  }
  vi.stubGlobal('orbital', bridge)
  setState({
    worktrees: [worktree([])],
    activeWorktreeId: 'w1',
    activePaneIds: { w1: 'left' },
    settings: { defaultOpenAction: 'active' },
    dirtyTabs: {},
    fileOpen: null
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  __resetOpenFile()
})

describe('openFile', () => {
  it('brings forward the tab already showing the file, matching paths by slash and case', async () => {
    setState({ worktrees: [worktree([], [fileTab('F1', 'right', { filePath: 'src\\App.ts', preview: true })])] })
    await openFile('w1', 'src/app.ts')

    expect(bridge.setActiveTab).toHaveBeenCalledWith('right', 'F1')
    expect(bridge.createTab).not.toHaveBeenCalled()
    // Opened as a preview again: it stays a preview.
    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
    // No diff or line asked for, so no request.
    expect(useStore.getState().fileOpen).toBeNull()
  })

  it('makes an open preview tab permanent when the file is opened to stay', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'left', { filePath: 'a.ts', preview: true })])] })
    await openFile('w1', 'a.ts', { preview: false })

    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { preview: false })
    expect(bridge.setActiveTab).toHaveBeenCalledWith('left', 'F1')
  })

  it("points the target pane's preview tab at another file", async () => {
    setState({ worktrees: [worktree([fileTab('P1', 'left', { filePath: 'a.ts', preview: true })])] })
    await openFile('w1', 'b.ts')

    expect(bridge.updateTabConfig).toHaveBeenCalledWith('P1', { filePath: 'b.ts', diffStaged: false, preview: true })
    expect(bridge.setActiveTab).toHaveBeenCalledWith('left', 'P1')
    expect(bridge.createTab).not.toHaveBeenCalled()
  })

  it('drops the title a reused preview tab was given for its previous file', async () => {
    setState({ worktrees: [worktree([fileTab('P1', 'left', { filePath: 'a.ts', preview: true, title: 'notes' })])] })
    await openFile('w1', 'b.ts')
    const patch = bridge.updateTabConfig.mock.calls[0][1] as Record<string, unknown>
    expect('title' in patch && patch.title === undefined).toBe(true)
  })

  it('stores the path with forward slashes', async () => {
    await openFile('w1', 'src\\deep\\b.ts', { preview: false })
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'left', 'file', {
      filePath: 'src/deep/b.ts',
      diffStaged: false,
      preview: false
    })
  })

  it('pins the reused preview tab when the file is opened to stay', async () => {
    setState({ worktrees: [worktree([fileTab('P1', 'left', { filePath: 'a.ts', preview: true })])] })
    await openFile('w1', 'b.ts', { preview: false })
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('P1', { filePath: 'b.ts', diffStaged: false, preview: false })
  })

  it('does not reuse a preview tab with unsaved edits', async () => {
    setState({
      worktrees: [worktree([fileTab('P1', 'left', { filePath: 'a.ts', preview: true })])],
      dirtyTabs: { P1: true }
    })
    await openFile('w1', 'b.ts')

    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'left', 'file', { filePath: 'b.ts', diffStaged: false, preview: true })
  })

  it("does not reuse a permanent tab, or another pane's preview", async () => {
    setState({
      worktrees: [
        worktree(
          [fileTab('K1', 'left', { filePath: 'a.ts' })],
          [fileTab('P2', 'right', { filePath: 'c.ts', preview: true })]
        )
      ]
    })
    await openFile('w1', 'b.ts')

    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'left', 'file', { filePath: 'b.ts', diffStaged: false, preview: true })
  })

  it('asks the new tab for the line', async () => {
    await openFile('w1', 'b.ts', { line: 12, preview: false })
    expect(useStore.getState().fileOpen).toMatchObject({ tabId: 'NEW', path: 'b.ts', line: 12, staged: false })
  })

  it('asks the tab for the diff, and switches its side for good', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'left', { filePath: 'a.ts' })])] })
    await openFile('w1', 'a.ts', { staged: true, gitState: 'modified' })

    expect(useStore.getState().fileOpen).toMatchObject({ tabId: 'F1', path: 'a.ts', staged: true, gitState: 'modified' })
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { diffStaged: true })
  })

  it('asks a retargeted preview tab for the diff', async () => {
    setState({ worktrees: [worktree([fileTab('P1', 'left', { filePath: 'a.ts', preview: true })])] })
    await openFile('w1', 'b.ts', { gitState: 'added' })
    expect(useStore.getState().fileOpen).toMatchObject({ tabId: 'P1', path: 'b.ts', gitState: 'added' })
  })

  it('sees the tab the previous open made before main has broadcast it', async () => {
    // The two clicks of a double-click on a file nothing shows yet.
    const first = openFile('w1', 'b.ts')
    const second = openFile('w1', 'b.ts', { preview: false })
    await Promise.all([first, second])

    expect(bridge.createTab).toHaveBeenCalledTimes(1)
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('NEW', { preview: false })
  })

  it('brings the file’s Worktree on screen first', async () => {
    setState({ worktrees: [worktree([]), { ...worktree([]), id: 'w2', panes: [] }], activeWorktreeId: 'w2' })
    await openFile('w1', 'b.ts')
    expect(useStore.getState().activeWorktreeId).toBe('w1')
  })

  it('finds a renamed file in its tab before main has broadcast the rename', async () => {
    const tab = fileTab('F1', 'left', { filePath: 'a.ts' })
    setState({ worktrees: [worktree([tab])] })
    await followRename(tab, 'src\\c.ts')
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { filePath: 'src/c.ts' })

    await openFile('w1', 'src/c.ts')
    expect(bridge.createTab).not.toHaveBeenCalled()
    expect(bridge.setActiveTab).toHaveBeenCalledWith('left', 'F1')
  })
})

describe('path helpers', () => {
  it('compares paths by slash, and by case only where the OS folds it', () => {
    expect(samePath('src\\A.ts', 'src/a.ts')).toBe(true)
    expect(samePath('src/a.ts', 'src/b.ts')).toBe(false)
    // Linux: two files.
    expect(samePath('src/A.ts', 'src/a.ts', false)).toBe(false)
    expect(movedPath('SRC/a', 'src', 'lib', false)).toBeNull()
    expect(isWithin('SRC/a', 'src', false)).toBe(false)
  })

  it('moves a path renamed itself or under a renamed folder, and nothing else', () => {
    expect(movedPath('src/a', 'src', 'lib')).toBe('lib/a')
    expect(movedPath('src', 'src', 'lib')).toBe('lib')
    expect(movedPath('src\\deep\\a', 'src', 'lib')).toBe('lib/deep/a')
    expect(movedPath('src2/a', 'src', 'lib')).toBeNull()
  })

  it('knows what lies within a folder', () => {
    expect(isWithin('src/a', 'src')).toBe(true)
    expect(isWithin('src', 'src')).toBe(true)
    expect(isWithin('srcx/a', 'src')).toBe(false)
  })
})
