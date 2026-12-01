import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { GitStatus, Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetOpenFile } from '@renderer/lib/openTab'

import GitPanel from './GitPanel'

/**
 * The status request race. A slow `git status` for the Worktree the user just
 * left must never overwrite the list of the one they switched to — every
 * stage / discard action pairs the ACTIVE worktree id with paths from the
 * displayed list, so a stale list is a wrong-checkout mutation waiting to
 * happen.
 */

function worktree(id: string): Worktree {
  return {
    id,
    repoId: 'p1',
    kind: 'root',
    name: id,
    path: `C:/repo/${id}`,
    branch: 'main',
    status: 'idle',
    taskId: null,
    layout: { type: 'pane', paneId: `${id}-pane` },
    createdAt: 0,
    panes: [{ id: `${id}-pane`, worktreeId: id, activeTabId: null, tabs: [] }]
  }
}

function statusWith(file: string): GitStatus {
  return {
    branch: 'main',
    upstream: null,
    ahead: 0,
    behind: 0,
    clean: false,
    staged: [],
    unstaged: [{ path: file, state: 'modified', staged: false }]
  }
}

type Deferred = { resolve: (s: GitStatus) => void; reject: (e: Error) => void }
let pending: Map<string, Deferred>
let gitChanged: Set<(evt: { worktreeIds: string[] }) => void>

beforeEach(() => {
  pending = new Map()
  gitChanged = new Set()
  vi.stubGlobal('orbital', {
    gitStatus: vi.fn(
      (id: string) =>
        new Promise<GitStatus>((resolve, reject) => {
          pending.set(id, { resolve, reject })
        })
    ),
    onGitChanged: (cb: (evt: { worktreeIds: string[] }) => void) => {
      gitChanged.add(cb)
      return () => gitChanged.delete(cb)
    }
  })
  useStore.setState({
    repos: [{ id: 'p1', name: 'repo', repoPath: 'C:/repo' }],
    worktrees: [worktree('A'), worktree('B')],
    tasks: [],
    activeRepoId: 'p1',
    activeWorktreeId: 'A',
    settings: null
  } as unknown as Parameters<typeof useStore.setState>[0])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function settle(id: string, status: GitStatus): Promise<void> {
  await act(async () => {
    pending.get(id)!.resolve(status)
    await Promise.resolve()
  })
}

describe('GitPanel status requests', () => {
  it('drops a stale reply for the Worktree the user has since left', async () => {
    render(<GitPanel />)
    expect(pending.has('A')).toBe(true)

    act(() => useStore.getState().setActiveWorktree('B'))
    await settle('B', statusWith('only-in-b.ts'))
    expect(await screen.findByText('only-in-b.ts')).toBeTruthy()

    // A's status arrives late — it must not replace B's list.
    await settle('A', statusWith('only-in-a.ts'))
    expect(screen.queryByText('only-in-a.ts')).toBeNull()
    expect(screen.getByText('only-in-b.ts')).toBeTruthy()
  })

  it('keeps the last good list and shows the failure when a refresh errors', async () => {
    render(<GitPanel />)
    await settle('A', statusWith('kept.ts'))
    expect(await screen.findByText('kept.ts')).toBeTruthy()

    pending.delete('A')
    act(() => {
      for (const cb of gitChanged) cb({ worktreeIds: ['A'] })
    })
    await act(async () => {
      pending.get('A')!.reject(new Error("Error invoking remote method 'x': Error: fatal: index.lock exists"))
      await Promise.resolve()
    })
    expect(screen.getByText('kept.ts')).toBeTruthy()
    expect(screen.getByText('fatal: index.lock exists')).toBeTruthy()
    expect(screen.queryByText('Working tree clean')).toBeNull()
  })
})

/* ---- Opening a change ------------------------------------------------------
 *
 * A click on a changed file shows its diff in a file tab: the tab already
 * showing that file if there is one, else the target pane's preview tab
 * pointed at it, else a new preview tab where the Default Open Action says.
 * The diff itself is asked for through store.fileOpen. The rules are
 * lib/openTab's (and tested there); these cover the git panel's wiring.
 * -------------------------------------------------------------------------- */

describe('GitPanel opening a change', () => {
  const tabIn = (paneId: string, id: string, type: 'file' | 'terminal', config: Tab['config'] = {}): Tab => ({
    id,
    worktreeId: 'A',
    paneId,
    type,
    status: null,
    position: 0,
    config
  })

  /**
   * Worktree A with two panes side by side, each holding the given tabs (first
   * tab active). The layout tree is set to match: where a NEW tab lands is
   * decided from that tree (see lib/paneTarget.ts), so a fixture whose panes
   * and layout disagree would be testing a state the app cannot be in.
   */
  function twoPanes(left: Tab[], right: Tab[]): void {
    const w = worktree('A')
    w.panes = [
      { id: 'A-left', worktreeId: 'A', activeTabId: left[0]?.id ?? null, tabs: left },
      { id: 'A-right', worktreeId: 'A', activeTabId: right[0]?.id ?? null, tabs: right }
    ]
    w.layout = {
      type: 'split',
      id: 'A-split',
      dir: 'row',
      ratio: 0.5,
      a: { type: 'pane', paneId: 'A-left' },
      b: { type: 'pane', paneId: 'A-right' }
    }
    useStore.setState({ worktrees: [w], fileOpen: null, dirtyTabs: {} } as unknown as Parameters<
      typeof useStore.setState
    >[0])
  }

  let setActiveTab: ReturnType<typeof vi.fn>
  let createTab: ReturnType<typeof vi.fn>
  let splitPane: ReturnType<typeof vi.fn>
  let updateTabConfig: ReturnType<typeof vi.fn>
  beforeEach(() => {
    __resetOpenFile()
    setActiveTab = vi.fn(async () => undefined)
    createTab = vi.fn(async (worktreeId: string, paneId: string, type: 'file', config: Tab['config']) => ({
      ...tabIn(paneId, 'NEW', type, config),
      worktreeId
    }))
    splitPane = vi.fn(async () => ({ id: 'A-new' }))
    updateTabConfig = vi.fn(async () => undefined)
    Object.assign(window.orbital, { setActiveTab, createTab, splitPane, updateTabConfig })
  })

  async function clickChange(): Promise<void> {
    render(<GitPanel />)
    await settle('A', statusWith('src/a.ts'))
    fireEvent.click(screen.getByTitle('Open diff — src/a.ts'))
  }

  it('brings forward the tab already showing the file, and asks it for the diff', async () => {
    twoPanes([tabIn('A-left', 'T1', 'terminal')], [tabIn('A-right', 'F1', 'file', { filePath: 'src/a.ts' })])
    useStore.getState().setActivePane('A', 'A-left')
    await clickChange()

    await vi.waitFor(() => expect(setActiveTab).toHaveBeenCalledWith('A-right', 'F1'))
    expect(useStore.getState().fileOpen).toMatchObject({
      tabId: 'F1',
      path: 'src/a.ts',
      staged: false,
      gitState: 'modified'
    })
    expect(createTab).not.toHaveBeenCalled()
  })

  it("points the target pane's preview tab at the file", async () => {
    twoPanes(
      [tabIn('A-left', 'T1', 'terminal')],
      [tabIn('A-right', 'P1', 'file', { filePath: 'src/other.ts', preview: true })]
    )
    useStore.getState().setActivePane('A', 'A-left')
    await clickChange()

    await vi.waitFor(() => expect(useStore.getState().fileOpen?.tabId).toBe('P1'))
    expect(updateTabConfig).toHaveBeenCalledWith('P1', { filePath: 'src/a.ts', diffStaged: false, preview: true })
    expect(setActiveTab).toHaveBeenCalledWith('A-right', 'P1')
    expect(createTab).not.toHaveBeenCalled()
  })

  it('opens a new preview tab on the file when none can be reused', async () => {
    twoPanes([tabIn('A-left', 'T1', 'terminal')], [])
    useStore.getState().setActivePane('A', 'A-left')
    await clickChange()

    // Where it lands is the Default Open Action's call — Right Pane by default,
    // and this Worktree already has one, so nothing is split.
    await vi.waitFor(() =>
      expect(createTab).toHaveBeenCalledWith('A', 'A-right', 'file', {
        filePath: 'src/a.ts',
        diffStaged: false,
        preview: true
      })
    )
    expect(splitPane).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(useStore.getState().fileOpen).toMatchObject({ tabId: 'NEW', gitState: 'modified' }))
  })

  it('splits a single-pane Worktree to make the pane the setting names', async () => {
    // One pane, Default Open Action "Right Pane": the right-hand pane has to be
    // created, or the setting would mean nothing until the user split by hand.
    useStore.setState({ fileOpen: null } as unknown as Parameters<typeof useStore.setState>[0])
    await clickChange()

    await vi.waitFor(() => expect(splitPane).toHaveBeenCalledWith('A', 'A-pane', 'row', 'after'))
    await vi.waitFor(() =>
      expect(createTab).toHaveBeenCalledWith('A', 'A-new', 'file', {
        filePath: 'src/a.ts',
        diffStaged: false,
        preview: true
      })
    )
  })
})
