import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Pane, Tab, TabConfig, TabType, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetFileTabBuffers, ensureBuffer, updateBuffer } from '@renderer/lib/fileTabBuffers'
import { edit, opened } from '@renderer/lib/fileBuffer'
import { closeUnsavedFirst } from '@renderer/lib/unsavedClose'

// TabStrip pulls in PaneGroup for the drag type, and PaneGroup pulls in the
// terminal (xterm, which wants a canvas).
vi.mock('./PaneGroup', () => ({ TAB_DND: 'application/x-orbital-tab' }))
import TabStrip, { tabTitle } from './TabStrip'
import UnsavedCloseHost from './UnsavedCloseHost'

function tab(type: TabType, config: TabConfig = {}): Tab {
  return { id: 't1', worktreeId: 'w1', paneId: 'p1', type, status: null, position: 0, config }
}

describe('tabTitle', () => {
  it("names a file tab by its file's name", () => {
    expect(tabTitle(tab('file'))).toBe('File')
    expect(tabTitle(tab('file', { filePath: 'src/map.ts' }))).toBe('map.ts')
  })

  it('names a browser "Browser" until it has loaded a page, then by its host', () => {
    expect(tabTitle(tab('browser'))).toBe('Browser')
    expect(tabTitle(tab('browser', { url: 'https://example.com/docs' }))).toBe('example.com')
  })

  it('names a terminal "Terminal"', () => {
    expect(tabTitle(tab('terminal'))).toBe('Terminal')
  })

  it('lets an explicit title win', () => {
    expect(tabTitle(tab('file', { filePath: 'src/map.ts', title: 'notes' }))).toBe('notes')
  })

  it('names an agent tab from what it was asked, until it is renamed', () => {
    expect(tabTitle(tab('agent', { autoTitle: 'Dark theme tokens' }))).toBe('Dark theme tokens')
    expect(tabTitle(tab('agent', { autoTitle: 'Dark theme tokens', title: 'Mine' }))).toBe('Mine')
  })
})

/** File tabs on the strip: title, preview, unsaved edits, and closing one that has them. */

function fileStripTab(id: string, type: TabType, config: TabConfig = {}): Tab {
  return { id, worktreeId: 'w1', paneId: 'pane1', type, status: null, position: 0, config }
}

function setup(tabs: Tab[], opts: { panes?: number } = {}): { pane: Pane; worktree: Worktree } {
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
  return { pane, worktree }
}

describe('file tabs on the tab strip', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    bridge = {
      setActiveTab: vi.fn(async () => undefined),
      closeTab: vi.fn(async () => undefined),
      closePane: vi.fn(async () => undefined),
      updateTabConfig: vi.fn(async () => undefined),
      terminalAlive: vi.fn(async () => false),
      renameTab: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      readFile: vi.fn(async (_w: string, path: string) => `saved ${path}`)
    }
    vi.stubGlobal('orbital', bridge)
    __resetFileTabBuffers()
    useStore.setState({
      repos: [{ id: 'p1' }],
      settings: null,
      devServers: {},
      dirtyTabs: {},
      unsavedClose: null
    } as unknown as Parameters<typeof useStore.setState>[0])
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  /** The strip, and the window-level prompt that answers its closes (as App mounts it). */
  const strip = (tabs: Tab[], opts?: { panes?: number }): void => {
    const { pane, worktree } = setup(tabs, opts)
    act(() => {
      useStore.setState({ worktrees: [worktree] } as unknown as Parameters<typeof useStore.setState>[0])
    })
    render(
      <>
        <TabStrip pane={pane} worktree={worktree} />
        <UnsavedCloseHost />
      </>
    )
  }
  /** Give file tab `id` (on `path`) a buffer with unsaved edits, which also marks it dirty. */
  const edited = (id: string, path: string): void =>
    act(() => {
      ensureBuffer(id, 'w1', () => opened(path))
      updateBuffer(id, (s) => ({ ...s, file: { ...s.file, content: 'old\n', draft: 'old\n' } }))
      updateBuffer(id, (s) => edit(s, 'new\n'))
    })
  const chip = (title: string): HTMLElement => screen.getByText(title).closest('[role="tab"]') as HTMLElement
  const dirty = (...ids: string[]): void =>
    act(() => {
      for (const id of ids) useStore.getState().markTabDirty(id)
    })
  const dialog = (): HTMLElement | null => screen.queryByRole('dialog')
  /** Let the close chain's awaits (save, terminalAlive) land. */
  const flush = (): Promise<void> => act(async () => new Promise((r) => setTimeout(r, 0)))

  it("titles a file tab by its file's name, with the full path as the tooltip", () => {
    expect(tabTitle(fileStripTab('F1', 'file', { filePath: 'src/lib/cart.ts' }))).toBe('cart.ts')
    expect(tabTitle(fileStripTab('F1', 'file', { filePath: 'src\\lib\\cart.ts' }))).toBe('cart.ts')
    expect(tabTitle(fileStripTab('F1', 'file', { filePath: 'src/lib/cart.ts', title: 'mine' }))).toBe('mine')
    strip([fileStripTab('F1', 'file', { filePath: 'src/lib/cart.ts' })])
    expect(chip('cart.ts').getAttribute('title')).toBe('src/lib/cart.ts')
  })

  it('draws a preview tab in italics, and a kept one upright', () => {
    strip([fileStripTab('F1', 'file', { filePath: 'a.ts', preview: true }), fileStripTab('F2', 'file', { filePath: 'b.ts' })])
    expect(screen.getByText('a.ts').className).toContain('italic')
    expect(screen.getByText('b.ts').className).not.toContain('italic')
  })

  it('keeps a preview tab on a double-click, and leaves others alone', () => {
    strip([fileStripTab('F1', 'file', { filePath: 'a.ts', preview: true }), fileStripTab('F2', 'file', { filePath: 'b.ts' })])
    fireEvent.doubleClick(chip('b.ts'))
    expect(bridge.updateTabConfig).not.toHaveBeenCalled()
    fireEvent.doubleClick(chip('a.ts'))
    expect(bridge.updateTabConfig).toHaveBeenCalledWith('F1', { preview: false })
    // Double-click is not rename: that stays on the context menu.
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('marks a tab with unsaved edits with a dot', () => {
    strip([fileStripTab('F1', 'file', { filePath: 'a.ts' }), fileStripTab('F2', 'file', { filePath: 'b.ts' })])
    expect(screen.queryAllByTestId('dirty-dot')).toHaveLength(0)
    dirty('F2')
    expect(within(chip('b.ts')).getByTestId('dirty-dot')).toBeTruthy()
    expect(within(chip('a.ts')).queryByTestId('dirty-dot')).toBeNull()
    expect(within(chip('b.ts')).getByRole('button', { name: 'Close tab (unsaved changes)' })).toBeTruthy()
  })

  it('closes a clean file tab straight away', async () => {
    strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
    fireEvent.click(within(chip('a.ts')).getByRole('button', { name: 'Close tab' }))
    await flush()
    expect(dialog()).toBeNull()
    expect(bridge.closeTab).toHaveBeenCalledWith('F1')
  })

  describe('closing one with unsaved edits', () => {
    const closeDirty = (title: string): void =>
      fireEvent.click(within(chip(title)).getByRole('button', { name: 'Close tab (unsaved changes)' }))

    it('asks first, and Cancel (or Escape) keeps it', async () => {
      strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
      dirty('F1')
      closeDirty('a.ts')
      expect(dialog()).toBeTruthy()
      expect(screen.getByText('a.ts', { selector: '[role="dialog"] *' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(dialog()).toBeNull()

      closeDirty('a.ts')
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(dialog()).toBeNull()
      await flush()
      expect(bridge.closeTab).not.toHaveBeenCalled()
    })

    it("Don't Save closes it without saving", async () => {
      strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
      edited('F1', 'a.ts')
      closeDirty('a.ts')
      fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
      await flush()
      expect(bridge.writeFile).not.toHaveBeenCalled()
      expect(bridge.closeTab).toHaveBeenCalledWith('F1')
      expect(dialog()).toBeNull()
    })

    it('Save saves its edits, then closes it', async () => {
      strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
      edited('F1', 'a.ts')
      closeDirty('a.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await flush()
      expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'a.ts', 'new\n')
      expect(bridge.closeTab).toHaveBeenCalledWith('F1')
      expect(dialog()).toBeNull()
    })

    it('keeps the prompt, with the reason, when the save fails', async () => {
      bridge.writeFile.mockRejectedValueOnce(new Error('EACCES: permission denied'))
      strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
      edited('F1', 'a.ts')
      closeDirty('a.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await flush()
      expect(within(dialog()!).getByText(/permission denied/)).toBeTruthy()
      expect(bridge.closeTab).not.toHaveBeenCalled()
    })

    it('asks about each unsaved tab in turn when closing others, then closes the rest', async () => {
      strip([
        fileStripTab('F1', 'file', { filePath: 'keep.ts' }),
        fileStripTab('F2', 'file', { filePath: 'a.ts' }),
        fileStripTab('F3', 'file', { filePath: 'b.ts' }),
        fileStripTab('B1', 'browser')
      ])
      dirty('F2', 'F3')
      fireEvent.contextMenu(chip('keep.ts'))
      fireEvent.click(screen.getByText('Close other tabs'))

      expect(within(dialog()!).getByText('a.ts')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
      await flush()
      expect(within(dialog()!).getByText('b.ts')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
      await flush()

      expect(dialog()).toBeNull()
      expect(bridge.closeTab.mock.calls.map((c) => c[0]).sort()).toEqual(['B1', 'F2', 'F3'])
    })

    it('Cancel part-way stops the whole close', async () => {
      strip([
        fileStripTab('F1', 'file', { filePath: 'keep.ts' }),
        fileStripTab('F2', 'file', { filePath: 'a.ts' }),
        fileStripTab('B1', 'browser')
      ])
      dirty('F2')
      fireEvent.contextMenu(chip('keep.ts'))
      fireEvent.click(screen.getByText('Close other tabs'))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await flush()
      expect(bridge.closeTab).not.toHaveBeenCalled()
    })

    it('asks before closing the pane it is in', async () => {
      strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })], { panes: 2 })
      dirty('F1')
      fireEvent.click(screen.getByRole('button', { name: 'Pane options' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Close pane' }))
      expect(dialog()).toBeTruthy()
      expect(bridge.closePane).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: "Don't Save" }))
      await flush()
      expect(bridge.closeTab).toHaveBeenCalledWith('F1')
      expect(bridge.closePane).toHaveBeenCalledWith('w1', 'pane1')
    })

    describe('while a save is under way', () => {
      /** Lets the pending write finish. */
      let finish: () => void = () => {}
      beforeEach(() => {
        bridge.writeFile.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve
            })
        )
      })

      it('ignores Escape and the scrim, then closes once saved', async () => {
        strip([fileStripTab('F1', 'file', { filePath: 'a.ts' })])
        edited('F1', 'a.ts')
        closeDirty('a.ts')
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        fireEvent.keyDown(window, { key: 'Escape' })
        fireEvent.mouseDown(dialog()!.parentElement!)
        expect(dialog()).toBeTruthy()

        await act(async () => finish())
        await flush()
        expect(bridge.closeTab).toHaveBeenCalledWith('F1')
        expect(dialog()).toBeNull()
      })

      it('goes no further once the close is replaced by another', async () => {
        const then = vi.fn()
        const f2 = fileStripTab('F2', 'file', { filePath: 'b.ts' })
        strip([fileStripTab('F1', 'file', { filePath: 'a.ts' }), f2])
        edited('F1', 'a.ts')
        edited('F2', 'b.ts')
        closeDirty('a.ts')
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        // Another close comes along (say, from the palette) before the save lands.
        act(() => closeUnsavedFirst([f2], then))
        await act(async () => finish())
        await flush()

        // The save stands, but the first close does not carry on.
        expect(bridge.writeFile).toHaveBeenCalledWith('w1', 'a.ts', 'new\n')
        expect(bridge.closeTab).not.toHaveBeenCalled()
        expect(within(dialog()!).getByText('b.ts')).toBeTruthy()
        expect(then).not.toHaveBeenCalled()
      })
    })
  })
})
