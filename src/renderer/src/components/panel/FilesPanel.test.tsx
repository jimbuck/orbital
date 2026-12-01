import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { FileNode, Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetFileTreeRegistry, __setFileTreeBridge } from '@renderer/lib/fileTree'
import { __resetOpenFile } from '@renderer/lib/openTab'
import { __resetFileTabBuffers, ensureBuffer, getBuffer, updateBuffer } from '@renderer/lib/fileTabBuffers'
import { edit, opened } from '@renderer/lib/fileBuffer'
import FilesPanel, { __resetFilesPanel } from './FilesPanel'

/** Let every queued microtask + timer-0 continuation land, inside act(). */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

/** A file tab of w1, in pane1. */
function fileTab(id: string, filePath: string, extra: Partial<Tab['config']> = {}): Tab {
  return {
    id,
    worktreeId: 'w1',
    paneId: 'pane1',
    type: 'file',
    status: null,
    position: 0,
    config: { filePath, ...extra }
  }
}

/** w1 with a single pane holding `tabs`, the first of them active. */
function worktree(tabs: Tab[] = []): Worktree {
  return {
    id: 'w1',
    repoId: 'p1',
    kind: 'root',
    name: 'w1',
    path: '/tmp/w1',
    branch: 'main',
    status: 'idle',
    taskId: null,
    layout: { type: 'pane', paneId: 'pane1' },
    createdAt: 0,
    panes: [{ id: 'pane1', worktreeId: 'w1', activeTabId: tabs[0]?.id ?? null, tabs }]
  } as unknown as Worktree
}

const setState = (patch: Record<string, unknown>): void =>
  useStore.setState(patch as unknown as Parameters<typeof useStore.setState>[0])

const dirWith = (name: string, files: string[]): FileNode => ({
  name,
  path: name,
  type: 'dir',
  children: files.map((f) => ({ name: f, path: `${name}/${f}`, type: 'file' as const }))
})

describe('FilesPanel', () => {
  /** The tree the bridge hands back; tests reshape it to mirror a mutation. */
  let tree: FileNode[]
  let treeReads: number
  let bridge: Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    // Node 26 ships its own localStorage, unset without --localstorage-file,
    // which shadows jsdom's unless NODE_OPTIONS=--no-experimental-webstorage.
    // A map stands in.
    if (!window.localStorage) {
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear()
      })
    }
    // `.txt` throughout: no known grammar.
    tree = [dirWith('src', ['notes.txt'])]
    treeReads = 0
    __resetFileTreeRegistry()
    __resetOpenFile()
    __resetFilesPanel()
    __resetFileTabBuffers()
    __setFileTreeBridge({
      fileTree: async () => {
        treeReads++
        return tree
      },
      onGitChanged: () => () => {}
    })
    bridge = {
      listDir: vi.fn(async () => []),
      createFile: vi.fn(async (_w: string, parent: string, name: string) => `${parent}/${name}`),
      createDirectory: vi.fn(async (_w: string, parent: string, name: string) => `${parent}/${name}`),
      renamePath: vi.fn(async () => ''),
      trashPath: vi.fn(async () => undefined),
      createTab: vi.fn(async (worktreeId: string, paneId: string, type: string, config: Tab['config']) => ({
        ...fileTab('NEW', config.filePath ?? ''),
        worktreeId,
        paneId,
        type,
        config
      })),
      updateTabConfig: vi.fn(async () => undefined),
      setActiveTab: vi.fn(async () => undefined),
      closeTab: vi.fn(async () => undefined)
    }
    vi.stubGlobal('orbital', bridge)
    setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree()],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1',
      activePaneIds: { w1: 'pane1' },
      settings: { defaultOpenAction: 'active' },
      dirtyTabs: {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
    __resetOpenFile()
  })

  async function mount(active = true): Promise<ReturnType<typeof render>> {
    const r = render(<FilesPanel active={active} />)
    await flush()
    return r
  }

  const treeRow = (name: string): HTMLElement => within(screen.getByTestId('file-tree-body')).getByText(name)

  /** Right-click a tree row and pick a menu item. */
  function menu(row: string, item: string): void {
    fireEvent.contextMenu(treeRow(row))
    fireEvent.click(screen.getByText(item))
  }

  /** Type into the open prompt and submit it. */
  function submitPrompt(label: string, value: string): void {
    const input = screen.getByRole('textbox', { name: label })
    fireEvent.change(input, { target: { value } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }

  /* ---- The tree ---------------------------------------------------------- */

  it('says so when no worktree is selected', async () => {
    setState({ activeWorktreeId: null })
    await mount()
    expect(screen.getByText('No worktree selected')).toBeTruthy()
  })

  it('a folder click only expands and collapses it', async () => {
    await mount()
    expect(screen.queryByText('notes.txt')).toBeNull()
    fireEvent.click(treeRow('src'))
    expect(treeRow('notes.txt')).toBeTruthy()
    fireEvent.click(treeRow('src'))
    expect(screen.queryByText('notes.txt')).toBeNull()
    await flush()
    expect(bridge.createTab).not.toHaveBeenCalled()
    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
  })

  it('a single click opens the file as a preview tab', async () => {
    await mount()
    fireEvent.click(treeRow('src'))
    fireEvent.click(treeRow('notes.txt'))
    await flush()
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'pane1', 'file', {
      filePath: 'src/notes.txt',
      diffStaged: false,
      preview: true
    })
  })

  it('a double-click opens one tab and keeps it', async () => {
    await mount()
    fireEvent.click(treeRow('src'))
    // The two clicks of a double-click, then the double-click itself — all
    // before main has broadcast the tab the first click made.
    fireEvent.click(treeRow('notes.txt'))
    fireEvent.click(treeRow('notes.txt'))
    fireEvent.doubleClick(treeRow('notes.txt'))
    await flush()
    expect(bridge.createTab).toHaveBeenCalledTimes(1)
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('NEW', { preview: false })
  })

  it("highlights the active pane's active file tab", async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt')])] })
    await mount()
    fireEvent.click(treeRow('src'))
    expect(treeRow('notes.txt').closest('button')?.getAttribute('aria-current')).toBe('true')
    act(() => setState({ worktrees: [worktree()] }))
    expect(treeRow('notes.txt').closest('button')?.getAttribute('aria-current')).toBeNull()
  })

  it('loads the tree only while showing', async () => {
    const r = await mount(false)
    expect(treeReads).toBe(0)
    r.rerender(<FilesPanel active />)
    await flush()
    expect(treeReads).toBe(1)
    expect(treeRow('src')).toBeTruthy()
  })

  /* ---- File mutations ------------------------------------------------------
   *
   * The context menu reports what it did and the panel keeps the file tabs
   * honest: a rename (of the file or a folder above it) repoints them, a
   * delete closes them, and a just-created file opens. Driven through the real
   * FileContextMenu so the wiring is covered too.
   * ------------------------------------------------------------------------ */

  it('points the file tab at the new name when a file is renamed', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt'), fileTab('F2', 'src/other.txt')])] })
    await mount()
    fireEvent.click(treeRow('src'))
    bridge.renamePath.mockResolvedValueOnce('src/renamed.txt')
    tree = [dirWith('src', ['renamed.txt'])]

    menu('notes.txt', 'Rename…')
    submitPrompt('Rename file', 'renamed.txt')
    await flush()

    expect(bridge.renamePath).toHaveBeenCalledWith('w1', 'src/notes.txt', 'renamed.txt')
    expect(bridge.updateTabConfig).toHaveBeenCalledTimes(1)
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { filePath: 'src/renamed.txt' })
  })

  it('repoints the tabs under a renamed folder, and keeps that folder open', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt'), fileTab('F2', 'srcx/a.txt')])] })
    await mount()
    fireEvent.click(treeRow('src'))
    bridge.renamePath.mockResolvedValueOnce('lib')
    tree = [dirWith('lib', ['notes.txt'])]

    menu('src', 'Rename…')
    submitPrompt('Rename folder', 'lib')
    await flush()

    expect(bridge.updateTabConfig).toHaveBeenCalledTimes(1)
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { filePath: 'lib/notes.txt' })
    // The folder was expanded under its old key; the key moved with it.
    expect(treeRow('notes.txt')).toBeTruthy()
  })

  it("moves a renamed file's unsaved edits with its tab", async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt')])] })
    act(() => {
      ensureBuffer('F1', 'w1', () => opened('src/notes.txt'))
      updateBuffer('F1', (s) => edit({ ...s, file: { ...s.file, content: 'old\n', draft: 'old\n' } }, 'new\n'))
    })
    await mount()
    fireEvent.click(treeRow('src'))
    bridge.renamePath.mockResolvedValueOnce('src/renamed.txt')
    tree = [dirWith('src', ['renamed.txt'])]

    menu('notes.txt', 'Rename…')
    submitPrompt('Rename file', 'renamed.txt')
    await flush()

    expect(getBuffer('F1')?.file).toMatchObject({ path: 'src/renamed.txt', content: 'old\n', draft: 'new\n' })
    expect(useStore.getState().dirtyTabs.F1).toBe(true)
  })

  it('closes the file tab when its file is deleted, and leaves the others', async () => {
    tree = [dirWith('src', ['notes.txt', 'other.txt'])]
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt'), fileTab('F2', 'src/other.txt')])] })
    await mount()
    fireEvent.click(treeRow('src'))
    tree = [dirWith('src', ['other.txt'])]

    menu('notes.txt', 'Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await flush()

    expect(bridge.trashPath).toHaveBeenCalledWith('w1', 'src/notes.txt')
    expect(bridge.closeTab).toHaveBeenCalledTimes(1)
    expect(bridge.closeTab).toHaveBeenCalledWith('F1')
  })

  it('closes every file tab under a deleted folder', async () => {
    setState({
      worktrees: [worktree([fileTab('F1', 'src/notes.txt'), fileTab('F2', 'src/deep/a.txt'), fileTab('F3', 'README.md')])]
    })
    await mount()
    tree = []

    menu('src', 'Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await flush()

    expect(bridge.closeTab.mock.calls.map((c) => c[0]).sort()).toEqual(['F1', 'F2'])
  })

  it('opens a file it just created, to stay, and expands the folder it landed in', async () => {
    await mount()
    expect(screen.queryByText('notes.txt')).toBeNull()

    tree = [dirWith('src', ['fresh.txt', 'notes.txt'])]
    menu('src', 'New File…')
    submitPrompt('New file in src', 'fresh.txt')
    await flush()

    expect(bridge.createFile).toHaveBeenCalledWith('w1', 'src', 'fresh.txt')
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'pane1', 'file', {
      filePath: 'src/fresh.txt',
      diffStaged: false,
      preview: false
    })
    expect(treeRow('notes.txt')).toBeTruthy()
  })

  it('expands the folder a new folder landed in, without opening anything', async () => {
    await mount()
    tree = [{ ...dirWith('src', ['notes.txt']), children: [dirWith('src/sub', []), ...dirWith('src', ['notes.txt']).children!] }]

    menu('src', 'New Folder…')
    submitPrompt('New folder in src', 'sub')
    await flush()

    expect(bridge.createDirectory).toHaveBeenCalledWith('w1', 'src', 'sub')
    expect(treeRow('notes.txt')).toBeTruthy()
    expect(bridge.createTab).not.toHaveBeenCalled()
  })

  it('opens the root menu from the empty space under the tree rows', async () => {
    await mount()
    bridge.createFile.mockResolvedValueOnce('fresh.txt')
    tree = [dirWith('src', ['notes.txt']), { name: 'fresh.txt', path: 'fresh.txt', type: 'file' }]

    fireEvent.contextMenu(screen.getByTestId('file-tree-body'))
    expect(screen.queryByText('Rename…')).toBeNull()
    expect(screen.queryByText('Delete')).toBeNull()
    fireEvent.click(screen.getByText('New File…'))
    submitPrompt('New file in root', 'fresh.txt')
    await flush()

    expect(bridge.createFile).toHaveBeenCalledWith('w1', '', 'fresh.txt')
  })

  it('keeps a row right-click on that row, not the root', async () => {
    await mount()
    fireEvent.contextMenu(treeRow('src'))
    expect(screen.getByText('Rename…')).toBeTruthy()
  })

  it('warns in the delete confirm when the file has a tab with unsaved edits', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt')])], dirtyTabs: { F1: true } })
    await mount()
    fireEvent.click(treeRow('src'))
    menu('notes.txt', 'Delete')
    expect(screen.getByText(/Your unsaved edits will be lost/)).toBeTruthy()
  })

  it('does not warn about edits when the tab is clean', async () => {
    setState({ worktrees: [worktree([fileTab('F1', 'src/notes.txt')])] })
    await mount()
    fireEvent.click(treeRow('src'))
    menu('notes.txt', 'Delete')
    expect(screen.queryByText(/unsaved edits/)).toBeNull()
  })
})
