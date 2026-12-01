import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { buildCommands } from './commands'

/** The palette's close commands, against a file tab with unsaved edits. */

const file = (id: string, paneId: string): Tab => ({
  id,
  worktreeId: 'w1',
  paneId,
  type: 'file',
  status: null,
  position: 0,
  config: { filePath: `${id}.ts` }
})

describe('palette close commands', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    bridge = { closeTab: vi.fn(async () => undefined), closePane: vi.fn(async () => undefined) }
    vi.stubGlobal('orbital', bridge)
    const worktree = {
      id: 'w1',
      repoId: 'p1',
      kind: 'root',
      name: 'main',
      path: '/tmp/w1',
      branch: 'main',
      status: 'idle',
      taskId: null,
      layout: { type: 'split', dir: 'row', ratio: 0.5, a: { type: 'pane', paneId: 'pa' }, b: { type: 'pane', paneId: 'pb' } },
      createdAt: 0,
      panes: [
        { id: 'pa', worktreeId: 'w1', activeTabId: 'F1', tabs: [file('F1', 'pa'), file('F2', 'pa')] },
        { id: 'pb', worktreeId: 'w1', activeTabId: null, tabs: [] }
      ]
    } as unknown as Worktree
    useStore.setState({
      repos: [{ id: 'p1', name: 'orbital' }],
      worktrees: [worktree],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1',
      activePaneIds: { w1: 'pa' },
      settings: null,
      devServers: {},
      dirtyTabs: { F1: true },
      unsavedClose: null
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    useStore.setState({ unsavedClose: null, dirtyTabs: {} } as unknown as Parameters<typeof useStore.setState>[0])
  })

  const run = (id: string): void => {
    const cmd = buildCommands({ setQuery: () => {} }).find((c) => c.id === id)
    expect(cmd).toBeTruthy()
    cmd!.run()
  }

  it('Close Active Tab asks about unsaved edits instead of closing straight away', () => {
    run('tab.close')
    expect(bridge.closeTab).not.toHaveBeenCalled()
    expect(useStore.getState().unsavedClose?.queue.map((t) => t.id)).toEqual(['F1'])
  })

  it('Close Active Tab closes a clean tab straight away', () => {
    useStore.setState({ dirtyTabs: {} } as unknown as Parameters<typeof useStore.setState>[0])
    run('tab.close')
    expect(bridge.closeTab).toHaveBeenCalledWith('F1')
    expect(useStore.getState().unsavedClose).toBeNull()
  })

  it('Close Pane asks about its unsaved tabs first, and closes the pane once answered', () => {
    run('pane.close')
    expect(bridge.closePane).not.toHaveBeenCalled()
    const req = useStore.getState().unsavedClose!
    expect(req.queue.map((t) => t.id)).toEqual(['F1'])
    req.then()
    expect(bridge.closePane).toHaveBeenCalledWith('w1', 'pa')
  })
})
