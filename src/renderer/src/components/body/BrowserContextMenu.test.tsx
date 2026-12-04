import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetDrafts } from './chat/Composer'
import {
  BrowserContextMenu,
  pageLink,
  pickChatTarget,
  selectionNote,
  taskTitleFrom,
  type BrowserMenuParams,
  type WebviewLike
} from './BrowserContextMenu'

const browser: Tab = { id: 'b1', worktreeId: 'w1', paneId: 'p1', type: 'browser', status: null, config: { url: 'https://x.dev' } } as Tab
const chat = (id: string, paneId: string, view: 'chat' | 'terminal' = 'chat'): Tab =>
  ({ id, worktreeId: 'w1', paneId, type: 'agent', status: 'idle', config: { agentId: 'claude', view } }) as Tab

function worktree(panes: { id: string; tabs: Tab[]; activeTabId: string | null }[]): Worktree {
  return { id: 'w1', repoId: 'r1', projectId: 'pr1', path: 'C:/repo', panes: panes.map((p) => ({ ...p, worktreeId: 'w1' })) } as unknown as Worktree
}

describe('pickChatTarget', () => {
  const name = (t: Tab): string => t.id
  it('prefers the chat showing in the active pane, then one showing anywhere, then the first', () => {
    const w = worktree([
      { id: 'p1', tabs: [browser, chat('a1', 'p1')], activeTabId: 'b1' },
      { id: 'p2', tabs: [chat('a2', 'p2'), chat('a3', 'p2')], activeTabId: 'a3' }
    ])
    expect(pickChatTarget(w, 'p2', name)?.tab.id).toBe('a3')
    expect(pickChatTarget(w, 'p1', name)?.tab.id).toBe('a3')
    const none = worktree([{ id: 'p1', tabs: [browser, chat('a1', 'p1')], activeTabId: 'b1' }])
    expect(pickChatTarget(none, 'p1', name)?.tab.id).toBe('a1')
  })
  it('skips agents shown as a terminal', () => {
    const w = worktree([{ id: 'p1', tabs: [chat('a1', 'p1', 'terminal')], activeTabId: 'a1' }])
    expect(pickChatTarget(w, 'p1', name)).toBeNull()
  })
})

describe('notes', () => {
  it('links a page by its title, falling back to the address', () => {
    expect(pageLink('https://x.dev/a', 'Docs [v2]')).toBe('[Docs v2](https://x.dev/a)')
    expect(pageLink('https://x.dev/a', ' ')).toBe('[https://x.dev/a](https://x.dev/a)')
  })
  it('quotes a selection with its source', () => {
    expect(selectionNote('one\ntwo', 'https://x.dev', 'X')).toBe('> one\n> two\n\nFrom [X](https://x.dev)')
  })
  it('titles a task by the first line, kept short', () => {
    expect(taskTitleFrom('  Fix   the build\nmore')).toBe('Fix the build')
    expect(taskTitleFrom('x'.repeat(100))).toHaveLength(80)
  })
})

describe('the menu', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>
  let wv: { [K in keyof WebviewLike]: ReturnType<typeof vi.fn> }
  let closed: number

  beforeEach(() => {
    closed = 0
    __resetDrafts()
    bridge = {
      writeClipboard: vi.fn(),
      openExternal: vi.fn(async () => undefined),
      createTab: vi.fn(async () => ({ id: 'new' })),
      setActiveTab: vi.fn(async () => undefined),
      createTask: vi.fn(async () => ({ id: 't1' })),
      browserCopyImageAt: vi.fn(async () => undefined),
      browserCapture: vi.fn(async () => ({ mediaType: 'image/png', data: 'AAAA' }))
    }
    vi.stubGlobal('orbital', bridge)
    wv = {
      getWebContentsId: vi.fn(() => 7),
      getURL: vi.fn(() => 'https://x.dev/page'),
      getTitle: vi.fn(() => 'Page'),
      canGoBack: vi.fn(() => true),
      canGoForward: vi.fn(() => false),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      focus: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      pasteAndMatchStyle: vi.fn(),
      selectAll: vi.fn(),
      replaceMisspelling: vi.fn(),
      downloadURL: vi.fn(),
      print: vi.fn(),
      inspectElement: vi.fn()
    }
    useStore.setState({
      worktrees: [worktree([{ id: 'p1', tabs: [browser, chat('a1', 'p1')], activeTabId: 'b1' }])]
    } as never)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const params = (over: Partial<BrowserMenuParams> = {}): BrowserMenuParams => ({
    x: 10,
    y: 20,
    linkURL: '',
    linkText: '',
    srcURL: '',
    mediaType: 'none',
    hasImageContents: false,
    selectionText: '',
    isEditable: false,
    misspelledWord: '',
    dictionarySuggestions: [],
    editFlags: { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true },
    ...over
  })

  function show(p: BrowserMenuParams): void {
    render(
      <BrowserContextMenu
        tab={browser}
        webview={wv as unknown as WebviewLike}
        params={p}
        at={{ left: 5, top: 10 }}
        onClose={() => {
          closed++
        }}
      />
    )
  }

  const labels = (): string[] => screen.getAllByRole('menuitem').map((b) => b.textContent ?? '')

  it('offers navigation and the page on blank space', () => {
    show(params())
    const all = labels().join('|')
    expect(all).toContain('Back')
    expect(all).toContain('Copy page address')
    expect(all).toContain('Add page to chat')
    expect(all).not.toContain('Paste')
    expect((screen.getByRole('menuitem', { name: /Forward/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: /Back/ }))
    expect(wv.goBack).toHaveBeenCalled()
    expect(closed).toBe(1)
  })

  it('offers the edit rows in a field, and runs them on the page', () => {
    show(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten'] }))
    expect((screen.getByRole('menuitem', { name: /^Cut/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Paste as plain text/ }))
    expect(wv.pasteAndMatchStyle).toHaveBeenCalled()
  })

  it('replaces a misspelled word with a suggestion', () => {
    show(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'the' }))
    expect(wv.replaceMisspelling).toHaveBeenCalledWith('the')
  })

  it('opens a link in a new tab and copies its address', () => {
    show(params({ linkURL: 'https://x.dev/a', linkText: 'A' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Open link in new tab/ }))
    expect(bridge.createTab).toHaveBeenCalledWith('w1', 'p1', 'browser', { url: 'https://x.dev/a' })
  })

  it('copies an image through main, at the page point', () => {
    show(params({ mediaType: 'image', srcURL: 'https://x.dev/i.png' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Copy image$/ }))
    expect(bridge.browserCopyImageAt).toHaveBeenCalledWith(7, 5, 10)
  })

  it('adds a selection to the chat showing in the worktree, and brings it forward', async () => {
    show(params({ selectionText: 'hello world' }))
    expect(screen.getByRole('menuitem', { name: /Add selection to chat/ }).textContent).toContain('Claude')
    fireEvent.click(screen.getByRole('menuitem', { name: /Add selection to chat/ }))
    await waitFor(() => expect(bridge.setActiveTab).toHaveBeenCalledWith('p1', 'a1'))
  })

  it('starts a new chat when the worktree has none', async () => {
    useStore.setState({ worktrees: [worktree([{ id: 'p1', tabs: [browser], activeTabId: 'b1' }])] } as never)
    show(params())
    expect(screen.getByRole('menuitem', { name: /Add page to chat/ }).textContent).toContain('new chat')
    fireEvent.click(screen.getByRole('menuitem', { name: /Add page to chat/ }))
    await waitFor(() => expect(bridge.createTab).toHaveBeenCalledWith('w1', null, 'agent', { view: 'chat' }))
  })

  it('attaches a screenshot of the page', async () => {
    show(params())
    fireEvent.click(screen.getByRole('menuitem', { name: /Add screenshot to chat/ }))
    await waitFor(() => expect(bridge.browserCapture).toHaveBeenCalledWith(7))
    await waitFor(() => expect(bridge.setActiveTab).toHaveBeenCalled())
  })

  it('files a task from the selection, in the worktree’s project and repo', async () => {
    show(params({ selectionText: 'Broken login\nmore detail' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /New task from selection/ }))
    await waitFor(() =>
      expect(bridge.createTask).toHaveBeenCalledWith(
        'pr1',
        'Broken login',
        'r1',
        '> Broken login\n> more detail\n\nFrom [Page](https://x.dev/page)'
      )
    )
  })
})
