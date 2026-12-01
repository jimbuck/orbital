import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { FileNode, Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetFileTreeRegistry, __setFileTreeBridge } from '@renderer/lib/fileTree'
import {
  __resetMarkdownAssetCache,
  __setMarkdownAssetBridge,
  __setMarkdownAssetCacheTtl
} from '@renderer/lib/markdownAssets'
import EditorTab from './EditorTab'
import { clearThumbnailCache } from './FolderView'

const b64 = (s: string): string => Buffer.from(s).toString('base64')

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

/* ---- Worktree binding ----------------------------------------------------- */

/** Let every queued microtask + timer-0 continuation land, inside act(). */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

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

/** An editor tab belonging to `worktreeId`, auto-opening README.md. */
function editorTab(worktreeId: string): Tab {
  return {
    id: 'E1',
    worktreeId,
    paneId: 'pane1',
    type: 'editor',
    status: null,
    position: 0,
    config: { filePath: 'README.md' }
  }
}

describe('EditorTab worktree binding', () => {
  let treeReads: string[]
  let fileReads: string[]
  let assetReads: string[]

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    treeReads = []
    fileReads = []
    assetReads = []

    __resetFileTreeRegistry()
    __setFileTreeBridge({
      fileTree: async (id: string) => {
        treeReads.push(id)
        return [{ name: 'README.md', path: 'README.md', type: 'file' as const }]
      },
      onGitChanged: () => () => {}
    })

    __resetMarkdownAssetCache()
    __setMarkdownAssetCacheTtl(30_000)
    __setMarkdownAssetBridge({
      readFileBase64: async (worktreeId: string, path: string) => {
        assetReads.push(`${worktreeId}:${path}`)
        return b64(path)
      }
    })

    // Only the methods the editor tab reaches for — anything else it starts
    // calling should fail loudly rather than silently no-op.
    vi.stubGlobal('orbital', {
      readFile: async (id: string, path: string) => {
        fileReads.push(`${id}:${path}`)
        return '# hi\n\n![logo](logo.png)\n'
      },
      readFileBase64: async () => '',
      gitDiff: async () => null,
      listDir: async () => [],
      writeFile: async () => undefined,
      createTab: () => undefined,
      openExternal: () => undefined
    })

    // Two worktrees exist and w1 is the active one — the cockpit's starting state.
    useStore.setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree('w1'), worktree('w2')],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1'
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
    __setMarkdownAssetBridge(null)
    __setMarkdownAssetCacheTtl(30_000)
    __resetMarkdownAssetCache()
  })

  it('keeps reading its own worktree after the cockpit switches to another one', async () => {
    const tab = editorTab('w1')
    const { rerender } = render(<EditorTab tab={tab} active />)
    await flush()

    // The tab opened its configured file and previewed it, so the file tree, the
    // file itself and the preview's inlined image have all been read — from w1.
    fireEvent.click(screen.getByText('Preview'))
    await flush()
    expect(treeReads).toEqual(['w1'])
    expect(fileReads).toEqual(['w1:README.md'])
    expect(assetReads).toEqual(['w1:logo.png'])

    // The user switches to another tab (this editor stays mounted, just hidden —
    // see PaneGroup) and then switches the cockpit to the other worktree.
    rerender(<EditorTab tab={tab} active={false} />)
    act(() => {
      useStore.setState({ activeWorktreeId: 'w2' } as unknown as Parameters<typeof useStore.setState>[0])
    })
    await flush()

    // Nothing about this tab changed, so nothing may be read against w2. Reading
    // the globally active worktree instead of the tab's own made every one of
    // these fire again against the wrong repo — burning IPC on files nobody
    // asked for, and seeding the shared markdown asset cache with w2's bytes
    // while `content`/`draft` still held w1's text.
    expect(treeReads).toEqual(['w1'])
    expect(fileReads).toEqual(['w1:README.md'])
    expect(assetReads).toEqual(['w1:logo.png'])
  })

  it('reads the tab own worktree even when it is not the active one', async () => {
    // A tab whose worktree is not the cockpit's selection at any point: every
    // read must still name w2, never the active w1.
    render(<EditorTab tab={editorTab('w2')} active />)
    await flush()
    fireEvent.click(screen.getByText('Preview'))
    await flush()

    expect(treeReads).toEqual(['w2'])
    expect(fileReads).toEqual(['w2:README.md'])
    expect(assetReads).toEqual(['w2:logo.png'])
  })
})

/* ---- File mutations -------------------------------------------------------
 *
 * The tree's context menu reports what it did and EditorTab has to react: the
 * tree refetches, the open file follows a rename (its own, or an ancestor's),
 * a deleted file stops being shown, and a just-created file opens. Driven
 * through the real FileContextMenu so the wiring is covered too.
 * -------------------------------------------------------------------------- */

describe('EditorTab file mutations', () => {
  /** The tree the bridge hands back; tests reshape it to mirror a mutation. */
  let tree: FileNode[]
  let bridge: Record<string, ReturnType<typeof vi.fn>>

  const dirWith = (name: string, files: string[]): FileNode => ({
    name,
    path: name,
    type: 'dir',
    children: files.map((f) => ({ name: f, path: `${name}/${f}`, type: 'file' as const }))
  })

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    // `.txt` throughout: no known grammar, so no shiki load is kicked off.
    tree = [dirWith('src', ['notes.txt'])]
    __resetFileTreeRegistry()
    __setFileTreeBridge({
      fileTree: async () => tree,
      onGitChanged: () => () => {}
    })
    bridge = {
      readFile: vi.fn(async () => 'hello\n'),
      readFileBase64: vi.fn(async () => ''),
      gitDiff: vi.fn(async () => null),
      listDir: vi.fn(async () => []),
      writeFile: vi.fn(async () => undefined),
      createFile: vi.fn(async (_w: string, parent: string, name: string) => `${parent}/${name}`),
      createDirectory: vi.fn(async (_w: string, parent: string, name: string) => `${parent}/${name}`),
      renamePath: vi.fn(async () => ''),
      trashPath: vi.fn(async () => undefined)
    }
    vi.stubGlobal('orbital', bridge)
    useStore.setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree('w1')],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1'
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
  })

  /** Mount with no configured file. */
  async function mount(): Promise<void> {
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()
  }

  /** A row in the file tree (the open-file pills show the same names). */
  const treeRow = (name: string): HTMLElement => within(screen.getByTestId('file-tree')).getByText(name)
  /** The pill for an open file, by its full path. */
  const pill = (path: string): HTMLElement => screen.getByRole('tab', { name: path })

  /** Mount, expand `src`, and open src/notes.txt. */
  async function openNotes(): Promise<void> {
    await mount()
    fireEvent.click(treeRow('src'))
    fireEvent.click(treeRow('notes.txt'))
    await flush()
    expect(pill('src/notes.txt')).toBeTruthy()
  }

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

  it('follows the open file to its new name', async () => {
    await openNotes()
    bridge.renamePath.mockResolvedValueOnce('src/renamed.txt')
    tree = [dirWith('src', ['renamed.txt'])]

    menu('notes.txt', 'Rename…')
    submitPrompt('Rename file', 'renamed.txt')
    await flush()

    expect(bridge.renamePath).toHaveBeenCalledWith('w1', 'src/notes.txt', 'renamed.txt')
    expect(pill('src/renamed.txt')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'src/notes.txt' })).toBeNull()
  })

  it('finishes loading a file that is renamed while its contents are on the way', async () => {
    // Hold the first read open until after the rename.
    let release!: (text: string) => void
    bridge.readFile.mockImplementationOnce(() => new Promise<string>((resolve) => (release = resolve)))
    await mount()
    fireEvent.click(treeRow('src'))
    fireEvent.click(treeRow('notes.txt'))
    await flush()
    expect(screen.getByText('Loading…')).toBeTruthy()

    bridge.renamePath.mockResolvedValueOnce('src/renamed.txt')
    tree = [dirWith('src', ['renamed.txt'])]
    menu('notes.txt', 'Rename…')
    submitPrompt('Rename file', 'renamed.txt')
    await flush()

    // The read that was in flight answers — for a name the buffer no longer has.
    await act(async () => {
      release('hello\n')
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(pill('src/renamed.txt')).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello\n')
  })

  it('follows the open file when an ancestor folder is renamed, and keeps that folder open', async () => {
    await openNotes()
    bridge.renamePath.mockResolvedValueOnce('lib')
    tree = [dirWith('lib', ['notes.txt'])]

    menu('src', 'Rename…')
    submitPrompt('Rename folder', 'lib')
    await flush()

    expect(pill('lib/notes.txt')).toBeTruthy()
    // The folder was expanded under its old key; the key moved with it. Before
    // this, a renamed folder snapped shut and its children vanished from view.
    expect(treeRow('notes.txt')).toBeTruthy()
  })

  it('closes the open file when it is deleted', async () => {
    await openNotes()
    tree = [dirWith('src', [])]

    menu('notes.txt', 'Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await flush()

    expect(bridge.trashPath).toHaveBeenCalledWith('w1', 'src/notes.txt')
    expect(screen.getByText('Select a file')).toBeTruthy()
  })

  it('closes the open file when a folder containing it is deleted', async () => {
    await openNotes()
    tree = []

    menu('src', 'Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await flush()

    expect(screen.getByText('Select a file')).toBeTruthy()
  })

  it('leaves an unrelated open file alone when something else is deleted', async () => {
    tree = [dirWith('src', ['notes.txt', 'other.txt'])]
    await openNotes()
    tree = [dirWith('src', ['notes.txt'])]

    menu('other.txt', 'Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await flush()

    expect(pill('src/notes.txt')).toBeTruthy()
  })

  it('opens a file it just created and expands the folder it landed in', async () => {
    await mount()
    // `src` is collapsed: its child is not in the document yet.
    expect(screen.queryByText('notes.txt')).toBeNull()

    tree = [dirWith('src', ['fresh.txt', 'notes.txt'])]
    menu('src', 'New File…')
    submitPrompt('New file in src', 'fresh.txt')
    await flush()

    expect(bridge.createFile).toHaveBeenCalledWith('w1', 'src', 'fresh.txt')
    expect(pill('src/fresh.txt')).toBeTruthy() // opened
    expect(treeRow('notes.txt')).toBeTruthy() // folder expanded
    expect(bridge.readFile).toHaveBeenCalledWith('w1', 'src/fresh.txt')
  })

  it('opens the root menu from the empty space under the tree rows', async () => {
    await mount()
    bridge.createFile.mockResolvedValueOnce('fresh.txt')
    tree = [dirWith('src', ['notes.txt']), { name: 'fresh.txt', path: 'fresh.txt', type: 'file' }]

    fireEvent.contextMenu(screen.getByTestId('file-tree-body'))
    // Nothing is selected, so nothing row-specific is offered.
    expect(screen.queryByText('Rename…')).toBeNull()
    expect(screen.queryByText('Delete')).toBeNull()
    fireEvent.click(screen.getByText('New File…'))
    submitPrompt('New file in root', 'fresh.txt')
    await flush()

    expect(bridge.createFile).toHaveBeenCalledWith('w1', '', 'fresh.txt')
    expect(pill('fresh.txt')).toBeTruthy()
  })

  it('keeps a row right-click on that row, not the root', async () => {
    await mount()
    fireEvent.contextMenu(treeRow('src'))
    expect(screen.getByText('Rename…')).toBeTruthy()
  })

  it('expands the folder a new folder landed in, without opening anything', async () => {
    await mount()
    tree = [{ ...dirWith('src', ['notes.txt']), children: [dirWith('src/sub', []), ...dirWith('src', ['notes.txt']).children!] }]

    menu('src', 'New Folder…')
    submitPrompt('New folder in src', 'sub')
    await flush()

    expect(bridge.createDirectory).toHaveBeenCalledWith('w1', 'src', 'sub')
    expect(screen.getByText('Select a file')).toBeTruthy()
    expect(treeRow('notes.txt')).toBeTruthy()
    expect(bridge.readFile).not.toHaveBeenCalled()
  })

  it('warns in the delete confirm when the open file has unsaved edits', async () => {
    await openNotes()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello, edited\n' } })

    menu('notes.txt', 'Delete')
    expect(screen.getByText(/Your unsaved edits will be lost/)).toBeTruthy()
  })

  it('does not warn about edits when the buffer is clean', async () => {
    await openNotes()
    menu('notes.txt', 'Delete')
    expect(screen.queryByText(/unsaved edits/)).toBeNull()
  })
})

/* ---- Open-file pills --------------------------------------------------------
 *
 * The header is the strip of open files. Each keeps its own buffer, so an
 * unsaved draft survives a switch to another pill; closing a dirty one asks
 * whether to save or discard; Ctrl+S saves the active one.
 * -------------------------------------------------------------------------- */

describe('EditorTab open-file pills', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>
  /** What each path reads back as — a save updates it, like a real disk would. */
  let disk: Record<string, string>

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    disk = { 'a.txt': 'alpha\n', 'b.txt': 'beta\n', 'c.txt': 'gamma\n' }
    __resetFileTreeRegistry()
    __setFileTreeBridge({
      fileTree: async () => Object.keys(disk).map((p) => ({ name: p, path: p, type: 'file' as const })),
      onGitChanged: () => () => {}
    })
    bridge = {
      readFile: vi.fn(async (_w: string, path: string) => disk[path]),
      readFileBase64: vi.fn(async () => ''),
      gitDiff: vi.fn(async () => null),
      listDir: vi.fn(async () => []),
      writeFile: vi.fn(async (_w: string, path: string, text: string) => {
        disk[path] = text
      })
    }
    vi.stubGlobal('orbital', bridge)
    useStore.setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree('w1')],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1'
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
  })

  const treeRow = (name: string): HTMLElement => within(screen.getByTestId('file-tree')).getByText(name)
  const pills = (): HTMLElement[] => screen.queryAllByRole('tab')
  const pill = (path: string): HTMLElement => screen.getByRole('tab', { name: path })
  const pillPaths = (): (string | null)[] => pills().map((p) => p.getAttribute('aria-label'))
  const activePill = (): string | undefined =>
    pills()
      .find((p) => p.getAttribute('aria-selected') === 'true')
      ?.getAttribute('aria-label') ?? undefined
  const editor = (): HTMLTextAreaElement => screen.getByRole('textbox') as HTMLTextAreaElement
  const type = (text: string): void => fireEvent.change(editor(), { target: { value: text } })
  const dialog = (): HTMLElement | null => screen.queryByRole('dialog')
  const closeBtn = (name: string, dirty = false): HTMLElement =>
    screen.getByRole('button', { name: dirty ? `Close ${name} (unsaved changes)` : `Close ${name}` })

  /** A real double-click: the browser delivers both clicks before the dblclick. */
  const doubleClick = (el: HTMLElement): void => {
    fireEvent.click(el)
    fireEvent.click(el)
    fireEvent.doubleClick(el)
  }

  /**
   * Mount with nothing open and open the given files from the tree, in order —
   * double-clicked, so each stays open rather than replacing the preview.
   */
  async function open(...paths: string[]): Promise<void> {
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()
    for (const p of paths) {
      doubleClick(treeRow(p))
      await flush()
    }
  }

  it('adds a pill per opened file and shows the newest', async () => {
    await open('a.txt', 'b.txt')
    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])
    expect(activePill()).toBe('b.txt')
    expect(editor().value).toBe('beta\n')
    // The old header buttons are gone: saving is Ctrl+S, discarding is closing.
    expect(screen.queryByText('Save')).toBeNull()
    expect(screen.queryByText('Cancel')).toBeNull()
  })

  /** Mount with nothing open. */
  async function mount(): Promise<void> {
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()
  }
  const previews = (): (string | null)[] =>
    pills()
      .filter((p) => p.dataset.preview === 'true')
      .map((p) => p.getAttribute('aria-label'))
  const pillLabel = (path: string): HTMLElement => pill(path).querySelector('span.font-mono') as HTMLElement

  it('a single click opens the file as an italic preview', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    await flush()
    expect(pillPaths()).toEqual(['a.txt'])
    expect(previews()).toEqual(['a.txt'])
    expect(pillLabel('a.txt').className).toContain('italic')
    expect(editor().value).toBe('alpha\n')
  })

  it('the next single click replaces the preview instead of adding a pill', async () => {
    await open('a.txt')
    fireEvent.click(treeRow('b.txt'))
    await flush()
    fireEvent.click(treeRow('c.txt'))
    await flush()
    expect(pillPaths()).toEqual(['a.txt', 'c.txt'])
    expect(previews()).toEqual(['c.txt'])
    expect(activePill()).toBe('c.txt')
  })

  it('a double-click in the tree keeps the file open', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    fireEvent.doubleClick(treeRow('a.txt'))
    await flush()
    expect(previews()).toEqual([])
    expect(pillLabel('a.txt').className).not.toContain('italic')
    fireEvent.click(treeRow('b.txt'))
    await flush()
    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])
  })

  it('double-clicking the preview pill keeps it', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    await flush()
    fireEvent.doubleClick(pill('a.txt'))
    expect(previews()).toEqual([])
  })

  it('editing the preview keeps it', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    await flush()
    type('alpha, edited\n')
    expect(previews()).toEqual([])
    fireEvent.click(treeRow('b.txt'))
    await flush()
    // The edited file was not replaced — its draft is still there.
    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])
    expect(pill('a.txt').dataset.dirty).toBe('true')
  })

  it('saving the preview keeps it, even when there is nothing to write', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    await flush()
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(previews()).toEqual([])
    expect(bridge.writeFile).not.toHaveBeenCalled()
  })

  it('a file asked for by the git panel stays open and leaves the preview alone', async () => {
    await mount()
    fireEvent.click(treeRow('a.txt'))
    await flush()
    askToOpen('E1', 'b.txt')
    await flush()
    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])
    expect(previews()).toEqual(['a.txt'])
  })

  it('re-opening a file selects its pill instead of adding another', async () => {
    await open('a.txt', 'b.txt', 'a.txt')
    expect(pills()).toHaveLength(2)
    expect(activePill()).toBe('a.txt')
    // Its buffer was kept, so nothing was re-read.
    expect(bridge.readFile).toHaveBeenCalledTimes(2)
  })

  it('keeps each file own draft across a switch and marks the edited one', async () => {
    await open('a.txt', 'b.txt')
    type('beta, edited\n')
    expect(pill('b.txt').dataset.dirty).toBe('true')
    expect(pill('a.txt').dataset.dirty).toBeUndefined()

    fireEvent.click(pill('a.txt'))
    expect(editor().value).toBe('alpha\n')
    fireEvent.click(pill('b.txt'))
    expect(editor().value).toBe('beta, edited\n')
  })

  it('closes a clean file at once and moves to the pill after it, then before', async () => {
    await open('a.txt', 'b.txt', 'c.txt')
    fireEvent.click(pill('b.txt'))
    fireEvent.click(closeBtn('b.txt'))
    expect(dialog()).toBeNull()
    expect(pillPaths()).toEqual(['a.txt', 'c.txt'])
    expect(activePill()).toBe('c.txt')

    fireEvent.click(closeBtn('c.txt'))
    expect(activePill()).toBe('a.txt')

    fireEvent.click(closeBtn('a.txt'))
    expect(pills()).toHaveLength(0)
    expect(screen.getByText('Select a file')).toBeTruthy()
  })

  it('closing an inactive pill leaves the active one alone', async () => {
    await open('a.txt', 'b.txt')
    fireEvent.click(closeBtn('a.txt'))
    expect(pillPaths()).toEqual(['b.txt'])
    expect(activePill()).toBe('b.txt')
  })

  it('middle-click closes a pill', async () => {
    await open('a.txt', 'b.txt')
    fireEvent(pill('a.txt'), new MouseEvent('auxclick', { button: 1, bubbles: true }))
    expect(pillPaths()).toEqual(['b.txt'])
  })

  it('asks before closing a file with unsaved edits, and Cancel keeps it', async () => {
    await open('a.txt')
    type('alpha, edited\n')
    fireEvent.click(closeBtn('a.txt', true))

    expect(dialog()).toBeTruthy()
    expect(screen.getByText(/Save changes to/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(dialog()).toBeNull()
    expect(pills()).toHaveLength(1)
    expect(editor().value).toBe('alpha, edited\n')
    expect(bridge.writeFile).not.toHaveBeenCalled()
  })

  it('Escape is Cancel', async () => {
    await open('a.txt')
    type('alpha, edited\n')
    fireEvent.click(closeBtn('a.txt', true))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(pills()).toHaveLength(1)
  })

  it("Don't Save closes without writing", async () => {
    await open('a.txt', 'b.txt')
    type('beta, edited\n')
    fireEvent.click(closeBtn('b.txt', true))
    fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))

    expect(dialog()).toBeNull()
    expect(bridge.writeFile).not.toHaveBeenCalled()
    expect(pillPaths()).toEqual(['a.txt'])
    expect(activePill()).toBe('a.txt')
  })

  it('Save writes the draft and then closes', async () => {
    await open('a.txt', 'b.txt')
    type('beta, edited\n')
    fireEvent.click(closeBtn('b.txt', true))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await flush()

    expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'b.txt', 'beta, edited\n')
    expect(dialog()).toBeNull()
    expect(pillPaths()).toEqual(['a.txt'])
  })

  it('keeps the prompt open, with the reason, when the save fails', async () => {
    await open('a.txt')
    type('alpha, edited\n')
    bridge.writeFile.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    fireEvent.click(closeBtn('a.txt', true))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await flush()

    expect(dialog()).toBeTruthy()
    expect(within(dialog()!).getByText(/permission denied/)).toBeTruthy()
    expect(pills()).toHaveLength(1)
  })

  it('Ctrl+S saves the active file and clears its unsaved mark', async () => {
    await open('a.txt')
    type('alpha, edited\n')
    expect(pill('a.txt').dataset.dirty).toBe('true')

    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()

    expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'a.txt', 'alpha, edited\n')
    expect(pill('a.txt').dataset.dirty).toBeUndefined()
    expect(editor().value).toBe('alpha, edited\n')
  })

  it('Ctrl+S on a clean file writes nothing', async () => {
    await open('a.txt')
    fireEvent.keyDown(editor(), { key: 's', ctrlKey: true })
    await flush()
    expect(bridge.writeFile).not.toHaveBeenCalled()
  })

  /** The git panel's ask, as the store carries it (see store.openInEditor). */
  const askToOpen = (tabId: string, path: string, staged = false): void =>
    act(() => useStore.getState().openInEditor(tabId, { path, staged, gitState: 'modified' }))

  it('opens a file the git panel asks for, straight onto its diff', async () => {
    await open('a.txt')
    askToOpen('E1', 'b.txt')
    await flush()

    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])
    expect(activePill()).toBe('b.txt')
    // Diff mode: the Diff toggle is offered (the request carried the git state,
    // the tree has no changes yet) and no editor is on screen.
    expect(screen.getByText('Diff')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(bridge.gitDiff).toHaveBeenCalledWith('w1', 'b.txt', false)
  })

  it('brings an already-open file back and refetches its diff, keeping its draft', async () => {
    await open('a.txt', 'b.txt')
    type('beta, edited\n')
    fireEvent.click(pill('a.txt'))
    askToOpen('E1', 'b.txt')
    await flush()

    expect(pills()).toHaveLength(2)
    expect(activePill()).toBe('b.txt')
    expect(bridge.gitDiff).toHaveBeenCalledWith('w1', 'b.txt', false)
    // Back to File mode: the edit is still there.
    fireEvent.click(screen.getByText('File'))
    expect(editor().value).toBe('beta, edited\n')
  })

  it('answers the same file twice — the second ask is not swallowed as a no-op', async () => {
    await open('a.txt')
    askToOpen('E1', 'b.txt')
    await flush()
    fireEvent.click(pill('a.txt'))
    expect(activePill()).toBe('a.txt')

    askToOpen('E1', 'b.txt')
    await flush()
    expect(activePill()).toBe('b.txt')
  })

  it('ignores asks addressed to another editor tab', async () => {
    await open('a.txt')
    askToOpen('E2', 'b.txt')
    await flush()
    expect(pillPaths()).toEqual(['a.txt'])
  })

  it('acts on an ask that was made before the tab had mounted', async () => {
    // A search hit with no editor to land in creates the tab first, and has
    // asked for its line by the time that tab renders.
    act(() => useStore.getState().openInEditor('E1', { path: 'b.txt', line: 1 }))
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()

    expect(pillPaths()).toEqual(['b.txt'])
    expect(activePill()).toBe('b.txt')
    expect(editor().value).toBe('beta\n')
  })

  it('does not act on the same ask again when the tab is remounted', async () => {
    await open('a.txt')
    askToOpen('E1', 'b.txt')
    await flush()
    expect(pillPaths()).toEqual(['a.txt', 'b.txt'])

    // The ask is still the last thing in the store; a remount (the tab moved
    // to another pane) must not replay it.
    cleanup()
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()
    expect(pillPaths()).toEqual([])
  })

  it('lands a search hit in the file view of a changed file it did not have open', async () => {
    __setFileTreeBridge({
      fileTree: async () => [
        { name: 'a.txt', path: 'a.txt', type: 'file' as const },
        { name: 'b.txt', path: 'b.txt', type: 'file' as const, gitState: 'modified' as const }
      ],
      onGitChanged: () => () => {}
    })
    await open('a.txt')
    // A line is a working-tree line: it means the file, not its diff.
    act(() => useStore.getState().openInEditor('E1', { path: 'b.txt', line: 1 }))
    await flush()

    expect(activePill()).toBe('b.txt')
    expect(editor().value).toBe('beta\n')
    expect(bridge.gitDiff).not.toHaveBeenCalled()
    // The diff is still one click away.
    expect(screen.getByText('Diff')).toBeTruthy()
  })

  it('shows the active file path as a breadcrumb', async () => {
    disk['src/deep/x.txt'] = 'x\n'
    __setFileTreeBridge({
      fileTree: async () => [
        {
          name: 'src',
          path: 'src',
          type: 'dir',
          children: [
            {
              name: 'deep',
              path: 'src/deep',
              type: 'dir',
              children: [{ name: 'x.txt', path: 'src/deep/x.txt', type: 'file' }]
            }
          ]
        }
      ],
      onGitChanged: () => () => {}
    })
    render(<EditorTab tab={{ ...editorTab('w1'), config: { filePath: 'src/deep/x.txt' } }} active />)
    await flush()
    expect(pill('src/deep/x.txt')).toBeTruthy()
    // `deep` is collapsed in the tree, so the only "deep" on screen is the crumb.
    expect(screen.getByText('deep')).toBeTruthy()
  })
})

/* ---- Folder view ------------------------------------------------------------
 *
 * Clicking a folder in the tree shows its entries as tiles: images as
 * thumbnails, everything else as an icon. Tiles follow the tree's preview
 * rules, and a double-click on a folder tile goes into it.
 * -------------------------------------------------------------------------- */

describe('EditorTab folder view', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    __resetFileTreeRegistry()
    __setFileTreeBridge({
      fileTree: async () => [
        {
          name: 'assets',
          path: 'assets',
          type: 'dir' as const,
          children: [
            {
              name: 'icons',
              path: 'assets/icons',
              type: 'dir' as const,
              children: [{ name: 'star.svg', path: 'assets/icons/star.svg', type: 'file' as const }]
            },
            { name: 'logo.png', path: 'assets/logo.png', type: 'file' as const },
            { name: 'notes.txt', path: 'assets/notes.txt', type: 'file' as const }
          ]
        }
      ],
      onGitChanged: () => () => {}
    })
    bridge = {
      readFile: vi.fn(async () => 'hello\n'),
      readFileBase64: vi.fn(async (_w: string, path: string) => b64(path)),
      gitDiff: vi.fn(async () => null),
      listDir: vi.fn(async () => [])
    }
    vi.stubGlobal('orbital', bridge)
    useStore.setState({
      repos: [{ id: 'p1' }],
      worktrees: [worktree('w1')],
      activeRepoId: 'p1',
      activeWorktreeId: 'w1'
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setFileTreeBridge(null)
    __resetFileTreeRegistry()
    clearThumbnailCache()
  })

  const treeRow = (name: string): HTMLElement => within(screen.getByTestId('file-tree')).getByText(name)
  const tiles = (): HTMLElement[] => screen.queryAllByTestId('folder-tile')
  const tile = (path: string): HTMLElement => tiles().find((t) => t.title === path)!

  async function showAssets(): Promise<void> {
    render(<EditorTab tab={{ ...editorTab('w1'), config: {} }} active />)
    await flush()
    fireEvent.click(treeRow('assets'))
    await flush()
  }

  it('shows the folder as tiles and still expands it in the tree', async () => {
    await showAssets()
    expect(tiles().map((t) => t.title)).toEqual(['assets/icons', 'assets/logo.png', 'assets/notes.txt'])
    // Expanded too: its children are rows in the tree.
    expect(treeRow('logo.png')).toBeTruthy()
  })

  it('draws images as thumbnails and reads nothing else', async () => {
    await showAssets()
    await flush()
    const img = tile('assets/logo.png').querySelector('img')
    expect(img?.getAttribute('src')).toBe(`data:image/png;base64,${b64('assets/logo.png')}`)
    expect(tile('assets/notes.txt').querySelector('img')).toBeNull()
    expect(bridge.readFileBase64).toHaveBeenCalledTimes(1)
    expect(bridge.readFile).not.toHaveBeenCalled()
  })

  it('a click on a file tile previews it; a double-click keeps it', async () => {
    await showAssets()
    fireEvent.click(tile('assets/notes.txt'))
    await flush()
    expect(screen.queryByTestId('folder-view')).toBeNull()
    expect(screen.getByRole('tab', { name: 'assets/notes.txt' }).dataset.preview).toBe('true')

    fireEvent.click(treeRow('assets'))
    await flush()
    fireEvent.doubleClick(tile('assets/notes.txt'))
    await flush()
    expect(screen.getByRole('tab', { name: 'assets/notes.txt' }).dataset.preview).toBeUndefined()
  })

  it('a double-click on a folder tile goes into it; the breadcrumb comes back out', async () => {
    await showAssets()
    fireEvent.click(tile('assets/icons'))
    // A single click only selects a folder.
    expect(tiles()).toHaveLength(3)
    fireEvent.doubleClick(tile('assets/icons'))
    await flush()
    expect(tiles().map((t) => t.title)).toEqual(['assets/icons/star.svg'])

    const crumb = screen
      .getAllByRole('button', { name: 'assets' })
      .find((b) => !screen.getByTestId('file-tree').contains(b))!
    fireEvent.click(crumb)
    await flush()
    expect(tiles()).toHaveLength(3)
  })

  it('selecting a pill leaves the folder view for that file', async () => {
    await showAssets()
    fireEvent.doubleClick(tile('assets/notes.txt'))
    await flush()
    fireEvent.click(treeRow('assets'))
    await flush()
    expect(screen.getByTestId('folder-view')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'assets/notes.txt' }))
    expect(screen.queryByTestId('folder-view')).toBeNull()
    expect(screen.getByRole('textbox')).toBeTruthy()
  })
})