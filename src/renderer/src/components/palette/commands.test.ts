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

  describe('with an agent whose delegated agents are still open', () => {
    const agent: Tab = { id: 'A1', worktreeId: 'w1', paneId: 'pa', type: 'agent', status: 'idle', position: 0, config: { view: 'chat' } }
    const child = {
      id: 'd1',
      seq: 1,
      projectId: 'pr1',
      parentTabId: 'A1',
      childTabId: 'c1',
      rootTabId: 'A1',
      depth: 1,
      brief: 'Do the thing',
      outcome: null,
      result: null,
      childStatus: 'working',
      lastReport: null,
      updatedAt: 0
    }

    beforeEach(() => {
      const [worktree] = useStore.getState().worktrees
      useStore.setState({
        worktrees: [{ ...worktree, panes: [{ ...worktree.panes[0], activeTabId: 'A1', tabs: [agent] }, worktree.panes[1]] }],
        dirtyTabs: {},
        childrenClose: null,
        delegations: { agents: [child], attention: {}, inbox: {} }
      } as unknown as Parameters<typeof useStore.setState>[0])
    })

    afterEach(() => {
      useStore.setState({ childrenClose: null, delegations: { agents: [], attention: {}, inbox: {} } })
    })

    it('Close Active Tab asks what becomes of them, and closes with the answer', () => {
      run('tab.close')
      expect(bridge.closeTab).not.toHaveBeenCalled()
      const req = useStore.getState().childrenClose!
      expect(req.parents.map((t) => t.id)).toEqual(['A1'])
      expect(req.count).toBe(1)
      req.then('stop')
      expect(bridge.closeTab).toHaveBeenCalledWith('A1', { children: 'stop' })
    })

    it('Close Pane asks too: leaving them running closes the pane as it is', async () => {
      run('pane.close')
      expect(bridge.closePane).not.toHaveBeenCalled()
      useStore.getState().childrenClose!.then('orphan')
      await Promise.resolve()
      expect(bridge.closeTab).not.toHaveBeenCalled()
      expect(bridge.closePane).toHaveBeenCalledWith('w1', 'pa')
    })
  })
})
