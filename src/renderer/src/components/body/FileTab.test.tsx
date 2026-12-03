import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { FileNode, Tab, TabConfig, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetFileTreeRegistry, __setFileTreeBridge } from '@renderer/lib/fileTree'
import {
  __resetMarkdownAssetCache,
  __setMarkdownAssetBridge,
  __setMarkdownAssetCacheTtl
} from '@renderer/lib/markdownAssets'
import { __resetFileTabBuffers, saveFileTab } from '@renderer/lib/fileTabBuffers'
import { __resetOpenFile, followRename } from '@renderer/lib/openTab'
import FileTab from './FileTab'

beforeEach(() => {
  // Node 26 ships its own localStorage, unset without --localstorage-file,
  // which shadows jsdom's unless NODE_OPTIONS=--no-experimental-webstorage.
  // A map stands in.
  if (window.localStorage) window.localStorage.clear()
  else {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear()
    })
  }
})

/** Let every queued microtask + timer-0 continuation land, inside act(). */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

const b64 = (s: string): string => Buffer.from(s).toString('base64')

function worktree(id: string): Worktree {
  return {
    id,
    repoId: 'p1',
    kind: 'root',
    name: id,
    path: `/tmp/${id}`,
    branch: 'main',
    status: 'idle',
    taskId: null,
    layout: null,
    createdAt: 0,
    panes: []
  }
}

/** A file tab `F1` of `worktreeId` on `config`'s file. */
function fileTab(worktreeId: string, config: TabConfig): Tab {
  return { id: 'F1', worktreeId, paneId: 'pane1', type: 'file', status: null, position: 0, config }
}

const flatTree = (paths: string[], changed: Record<string, 'modified'> = {}): FileNode[] =>
  paths.map((p) => ({ name: p, path: p, type: 'file' as const, gitState: changed[p] }))

describe('FileTab', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>
  /** What each path reads back as — a save updates it, like a real disk would. */
  let disk: Record<string, string>
  let tree: FileNode[]

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    disk = { 'a.txt': 'alpha\n', 'b.txt': 'beta\n' }
    tree = flatTree(Object.keys(disk))
    __resetFileTreeRegistry()
    __resetFileTabBuffers()
    __resetOpenFile()
    __setFileTreeBridge({ fileTree: async () => tree, onGitChanged: () => () => {} })
    bridge = {
      readFile: vi.fn(async (_w: string, path: string) => disk[path]),
      readFileBase64: vi.fn(async () => ''),
      gitDiff: vi.fn(async (_w: string, path: string) => ({ path, additions: 1, deletions: 0, lines: [], binary: false })),
      writeFile: vi.fn(async (_w: string, path: string, text: string) => {
        disk[path] = text
      }),
      updateTabConfig: vi.fn(async () => undefined),
      createTab: vi.fn(),
      openExternal: vi.fn()
    }
    vi.stubGlobal('orbital', bridge)
    useStore.setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree('w1'), worktree('w2')],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1',
      fileOpen: null,
      dirtyTabs: {}
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
  })

  const editor = (): HTMLTextAreaElement => screen.getByRole('textbox') as HTMLTextAreaElement
  const type = (text: string): void => fireEvent.change(editor(), { target: { value: text } })
  const dirty = (): boolean => !!useStore.getState().dirtyTabs.F1
  const mode = (label: string): HTMLElement => screen.getByRole('button', { name: label })

  async function mount(config: TabConfig = { filePath: 'a.txt' }): Promise<ReturnType<typeof render>> {
    const view = render(<FileTab tab={fileTab('w1', config)} active />)
    await flush()
    return view
  }

  it("shows its configured file's text, editable, under a breadcrumb of its path", async () => {
    disk['src/deep/x.txt'] = 'x\n'
    await mount({ filePath: 'src/deep/x.txt' })
    expect(editor().value).toBe('x\n')
    expect(screen.getByText('deep')).toBeTruthy()
    expect(bridge.readFile).toHaveBeenCalledWith('w1', 'src/deep/x.txt')
    // An unchanged plain-text file has nothing to toggle between.
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeNull()
  })

  it('opens a changed file on its diff when git already says so, with the file one click away', async () => {
    tree = flatTree(['a.txt', 'b.txt'], { 'a.txt': 'modified' })
    // Another tab of the worktree already has the shared tree loaded.
    render(<FileTab tab={{ ...fileTab('w1', { filePath: 'b.txt' }), id: 'F0' }} active />)
    await flush()
    const { container } = await mount()
    const view = within(container)
    expect(bridge.gitDiff).toHaveBeenCalledWith('w1', 'a.txt', false)
    expect(view.queryByRole('textbox')).toBeNull()
    expect(view.getByText('+1')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'File' }))
    await flush()
    expect((view.getByRole('textbox') as HTMLTextAreaElement).value).toBe('alpha\n')
  })

  it('opens the staged side when the tab says so', async () => {
    await mount({ filePath: 'a.txt', diffStaged: true })
    expect(bridge.gitDiff).toHaveBeenCalledWith('w1', 'a.txt', true)
    expect(mode('Diff').getAttribute('aria-pressed')).toBe('true')
  })

  it('offers Preview for markdown and renders the draft there', async () => {
    disk['README.md'] = '# hi\n'
    await mount({ filePath: 'README.md' })
    fireEvent.click(mode('Preview'))
    await flush()
    expect(document.querySelector('iframe')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('offers Raw / Edit / Preview for markdown, and Edit shows the draft formatted', async () => {
    disk['README.md'] = '# hi\n\n* one\n'
    await mount({ filePath: 'README.md' })
    expect(mode('Raw').getAttribute('aria-pressed')).toBe('true')
    // An edit in Raw carries over to Edit.
    type('# hi there\n\n* one\n')
    fireEvent.click(mode('Edit'))
    const doc = screen.getByRole('textbox', { name: 'Edit README.md' })
    expect(within(doc).getByRole('heading', { name: 'hi there' })).toBeTruthy()
    expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeTruthy()
    // Back in Raw the text is as typed: showing it in the editor rewrote nothing.
    fireEvent.click(mode('Raw'))
    expect(editor().value).toBe('# hi there\n\n* one\n')
  })

  it('opening a markdown file in Edit does not mark it unsaved', async () => {
    disk['README.md'] = '* one\n* two\n'
    await mount({ filePath: 'README.md' })
    fireEvent.click(mode('Edit'))
    await flush()
    expect(dirty()).toBe(false)
  })

  it('keeps File for other files, with no Edit', async () => {
    disk['page.html'] = '<p>hi</p>'
    await mount({ filePath: 'page.html' })
    expect(mode('File')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('says why a file could not be read', async () => {
    bridge.readFile.mockRejectedValueOnce(new Error('file is too large to open'))
    await mount()
    expect(screen.getByText(/could not be read/)).toBeTruthy()
    expect(screen.getByText(/too large/)).toBeTruthy()
  })

  it('reports unsaved edits in the store, and Ctrl+S saves them and clears the mark', async () => {
    await mount()
    type('alpha, edited\n')
    expect(dirty()).toBe(true)

    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()

    expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'a.txt', 'alpha, edited\n')
    expect(dirty()).toBe(false)
    expect(editor().value).toBe('alpha, edited\n')
  })

  it('Ctrl+S on a clean file writes nothing', async () => {
    await mount()
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(bridge.writeFile).not.toHaveBeenCalled()
  })

  it('shows why a save failed and keeps the draft', async () => {
    await mount()
    type('alpha, edited\n')
    bridge.writeFile.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(screen.getByText(/Save failed: .*permission denied/)).toBeTruthy()
    expect(dirty()).toBe(true)
    expect(editor().value).toBe('alpha, edited\n')
  })

  it('can be saved from outside (the tab strip closing it), reporting a failure', async () => {
    await mount()
    type('alpha, edited\n')
    bridge.writeFile.mockRejectedValueOnce(new Error('disk full'))
    let error: string | null = null
    await act(async () => {
      error = await saveFileTab('F1')
    })
    expect(error).toMatch(/disk full/)

    await act(async () => {
      error = await saveFileTab('F1')
    })
    expect(error).toBeNull()
    expect(disk['a.txt']).toBe('alpha, edited\n')
    expect(dirty()).toBe(false)
  })

  it('clears its unsaved mark when its tab is closed', async () => {
    const { unmount } = await mount()
    type('alpha, edited\n')
    expect(dirty()).toBe(true)
    // Not in any of the store's worktrees: the tab is gone, not just its view.
    unmount()
    expect(dirty()).toBe(false)
  })

  /* ---- Outliving the component ---------------------------------------- */

  /** Put tab F1 on `config`'s file into w1's pane, as main's broadcast would. */
  function inStore(config: TabConfig): void {
    const w1: Worktree = {
      ...worktree('w1'),
      panes: [{ id: 'pane1', worktreeId: 'w1', activeTabId: 'F1', tabs: [fileTab('w1', config)] }]
    }
    act(() => {
      useStore.setState({ worktrees: [w1, worktree('w2')] } as unknown as Parameters<typeof useStore.setState>[0])
    })
  }

  it('keeps its unsaved edits across a remount (a split, a move to another pane, a worktree switch)', async () => {
    inStore({ filePath: 'a.txt' })
    const { unmount } = await mount()
    type('alpha, edited\n')
    unmount()
    // Still open, so still unsaved.
    expect(dirty()).toBe(true)

    await mount()
    expect(editor().value).toBe('alpha, edited\n')
    expect(dirty()).toBe(true)
    expect(bridge.readFile).toHaveBeenCalledTimes(1)
  })

  it('forgets the edits once the tab is closed while not on screen', async () => {
    inStore({ filePath: 'a.txt' })
    const { unmount } = await mount()
    type('alpha, edited\n')
    unmount()
    act(() => {
      useStore.setState({ worktrees: [worktree('w1'), worktree('w2')] } as unknown as Parameters<typeof useStore.setState>[0])
    })
    expect(dirty()).toBe(false)
    await mount()
    expect(editor().value).toBe('alpha\n')
  })

  it('can be saved from outside while not on screen', async () => {
    inStore({ filePath: 'a.txt' })
    const { unmount } = await mount()
    type('alpha, edited\n')
    unmount()
    let error: string | null = 'unset'
    await act(async () => {
      error = await saveFileTab('F1')
    })
    expect(error).toBeNull()
    expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'a.txt', 'alpha, edited\n')
    expect(dirty()).toBe(false)
  })

  it('keeps its unsaved edits when its file is renamed', async () => {
    inStore({ filePath: 'a.txt' })
    const { rerender } = await mount()
    type('alpha, edited\n')
    // The explorer renamed a.txt to c.txt on disk; the tab follows.
    disk['c.txt'] = disk['a.txt']
    delete disk['a.txt']
    await act(async () => {
      await followRename(fileTab('w1', { filePath: 'a.txt' }), 'c.txt')
    })
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { filePath: 'c.txt' })
    rerender(<FileTab tab={fileTab('w1', { filePath: 'c.txt' })} active />)
    await flush()
    expect(editor().value).toBe('alpha, edited\n')
    expect(dirty()).toBe(true)
    expect(screen.getByText('c.txt')).toBeTruthy()
    expect(bridge.readFile).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'c.txt', 'alpha, edited\n')
  })

  it('reads a path stored with backslashes as the same file', async () => {
    disk['src/x.txt'] = 'x\n'
    await mount({ filePath: 'src\\x.txt' })
    expect(bridge.readFile).toHaveBeenCalledWith('w1', 'src/x.txt')
    expect(screen.getByText('x.txt')).toBeTruthy()
  })

  it('makes a preview tab permanent on its first edit, once', async () => {
    await mount({ filePath: 'a.txt', preview: true })
    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
    type('alpha, edited\n')
    type('alpha, edited again\n')
    expect(bridge.updateTabConfig).toHaveBeenCalledTimes(1)
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { preview: false })
  })

  it('leaves a permanent tab config alone when edited', async () => {
    await mount()
    type('alpha, edited\n')
    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
  })

  it('makes a preview tab permanent on Ctrl+S, even with nothing to write', async () => {
    await mount({ filePath: 'a.txt', preview: true })
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { preview: false })
    expect(bridge.writeFile).not.toHaveBeenCalled()
  })

  it('starts over on the new file when the tab is pointed at another one', async () => {
    const { rerender } = await mount({ filePath: 'a.txt', preview: true })
    rerender(<FileTab tab={fileTab('w1', { filePath: 'b.txt', preview: true })} active />)
    await flush()
    expect(editor().value).toBe('beta\n')
    expect(screen.getByText('b.txt')).toBeTruthy()
  })

  /* ---- Requests from outside (store.fileOpen) --------------------------- */

  it('switches to the diff when the git panel asks for it, keeping the draft', async () => {
    await mount()
    type('alpha, edited\n')
    act(() => useStore.getState().requestFileOpen('F1', { path: 'a.txt', gitState: 'modified' }))
    await flush()
    expect(bridge.gitDiff).toHaveBeenCalledWith('w1', 'a.txt', false)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(mode('File'))
    expect(editor().value).toBe('alpha, edited\n')
  })

  it('answers the same ask twice — the second is not swallowed as a no-op', async () => {
    await mount()
    act(() => useStore.getState().requestFileOpen('F1', { path: 'a.txt', gitState: 'modified' }))
    await flush()
    fireEvent.click(mode('File'))
    act(() => useStore.getState().requestFileOpen('F1', { path: 'a.txt', gitState: 'modified' }))
    await flush()
    expect(mode('Diff').getAttribute('aria-pressed')).toBe('true')
  })

  it('ignores asks addressed to another tab', async () => {
    await mount()
    act(() => useStore.getState().requestFileOpen('F2', { path: 'a.txt', gitState: 'modified' }))
    await flush()
    expect(bridge.gitDiff).not.toHaveBeenCalled()
    expect(editor()).toBeTruthy()
  })

  it('acts on an ask made before the tab mounted, and lands the line in the file view', async () => {
    tree = flatTree(['a.txt'], { 'a.txt': 'modified' })
    // A file opened on a line creates the tab and asks for the line before the
    // tab has rendered. A line is a working-tree line: it means the file, not its diff.
    act(() => useStore.getState().requestFileOpen('F1', { path: 'a.txt', line: 1 }))
    await mount()
    expect(editor().value).toBe('alpha\n')
    expect(bridge.gitDiff).not.toHaveBeenCalled()
    expect(screen.getByTestId('reveal-band')).toBeTruthy()
  })

  it('does not act on the same ask again when the tab is remounted', async () => {
    await mount()
    act(() => useStore.getState().requestFileOpen('F1', { path: 'a.txt', gitState: 'modified' }))
    await flush()
    expect(bridge.gitDiff).toHaveBeenCalledTimes(1)
    // The ask is still the last thing in the store; a remount (the tab moved
    // to another pane) must not replay it.
    cleanup()
    await mount()
    expect(editor().value).toBe('alpha\n')
    expect(bridge.gitDiff).toHaveBeenCalledTimes(1)
  })

  /* ---- Worktree binding --------------------------------------------------- */

  describe('worktree binding', () => {
    let assetReads: string[]

    beforeEach(() => {
      assetReads = []
      disk['README.md'] = '# hi\n\n![logo](logo.png)\n'
      __resetMarkdownAssetCache()
      __setMarkdownAssetCacheTtl(30_000)
      __setMarkdownAssetBridge({
        readFileBase64: async (worktreeId: string, path: string) => {
          assetReads.push(`${worktreeId}:${path}`)
          return b64(path)
        }
      })
    })
    afterEach(() => {
      __setMarkdownAssetBridge(null)
      __resetMarkdownAssetCache()
    })

    it('reads its own worktree, never the active one, even after the cockpit switches', async () => {
      const tab = fileTab('w2', { filePath: 'README.md' })
      const { rerender } = render(<FileTab tab={tab} active />)
      await flush()
      fireEvent.click(mode('Preview'))
      await flush()
      expect(bridge.readFile.mock.calls.map((c) => c.slice(0, 2))).toEqual([['w2', 'README.md']])
      expect(assetReads).toEqual(['w2:logo.png'])

      rerender(<FileTab tab={tab} active={false} />)
      act(() => {
        useStore.setState({ activeWorktreeId: 'w2' } as unknown as Parameters<typeof useStore.setState>[0])
      })
      await flush()
      expect(bridge.readFile).toHaveBeenCalledTimes(1)
      expect(assetReads).toEqual(['w2:logo.png'])
    })
  })
})
