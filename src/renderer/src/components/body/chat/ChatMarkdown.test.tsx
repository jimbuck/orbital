import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __resetChatStore, useChatStore } from '@renderer/lib/chatStore'
import { ChatMarkdown } from './ChatMarkdown'
import { __resetFileRefs } from './fileRefs'
import { fixtureSession } from './fixtures'
import { __resetMarkdownCache, prepareHtml, renderBlocks, sanitizeHtml } from './markdown'

/**
 * Markdown from the model, on the page. Three things have to hold: it is
 * rendered block by block so a streaming reply does not rebuild what is
 * finished, nothing the model writes can script or restyle the app, and links
 * and file references go where Orbital opens them.
 */

const TAB = 'tab-chat'

const worktree: Worktree = {
  id: 'w1',
  repoId: 'r1',
  kind: 'root',
  name: 'orbital',
  path: 'C:/repo/orbital',
  branch: 'main',
  status: 'idle',
  taskId: null,
  layout: { type: 'pane', paneId: 'p1' },
  createdAt: 0,
  panes: [
    {
      id: 'p1',
      worktreeId: 'w1',
      activeTabId: TAB,
      tabs: [{ id: TAB, worktreeId: 'w1', paneId: 'p1', type: 'agent', status: 'idle', position: 0, config: { view: 'chat' } }]
    }
  ]
} as Worktree

const createTab = vi.fn(async () => ({ id: 'new-tab' }) as never)
const splitPane = vi.fn(async () => ({ id: 'p2' }) as never)
const openExternal = vi.fn(async () => undefined)
const writeClipboard = vi.fn()
const setActiveTab = vi.fn(async () => undefined)
const chatResolvePaths = vi.fn(async (_tab: string, paths: string[]) =>
  Object.fromEntries(
    paths.map((p) => [p, p.includes('status') || p.includes('store') ? { worktreeId: 'w1', path: p } : null])
  )
)
const chatOpenExternalFile = vi.fn(async () => undefined)

beforeEach(() => {
  __resetMarkdownCache()
  __resetFileRefs()
  __resetChatStore()
  vi.clearAllMocks()
  // jsdom has no matchMedia; the theme hook seeds from it on every mount.
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('orbital', {
    createTab,
    splitPane,
    openExternal,
    writeClipboard,
    setActiveTab,
    chatResolvePaths,
    chatOpenExternalFile,
    readFileBase64: vi.fn(async () => 'AAAA')
  })
  useStore.setState({ worktrees: [worktree], activeWorktreeId: 'w1', settings: null } as never)
  useChatStore.setState({
    tabs: {
      [TAB]: { phase: 'live', loadError: null, queue: [], sendError: null, seq: 1, session: fixtureSession, turn: null, items: [], requests: [] }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('blocks', () => {
  it('cuts markdown into top-level blocks and keeps a finished block’s HTML identical as more arrives', () => {
    const first = renderBlocks('Intro paragraph.\n\n```ts\nconst a = 1\n```\n\nTail')
    const more = renderBlocks('Intro paragraph.\n\n```ts\nconst a = 1\n```\n\nTail grows longer')
    expect(first).toHaveLength(3)
    expect(more[0].html).toBe(first[0].html)
    expect(more[1].html).toBe(first[1].html)
    expect(more[2].html).not.toBe(first[2].html)
  })

  it('leaves the finished blocks’ DOM alone while the last one streams', () => {
    const { container, rerender } = render(<ChatMarkdown markdown={'First.\n\nSec'} tabId={TAB} streaming />)
    const firstNode = container.querySelector('.chat-md > div')!.firstChild
    rerender(<ChatMarkdown markdown={'First.\n\nSecond block, longer now.'} tabId={TAB} streaming />)
    // Same node, not a re-created one: a selection or a highlight in it survives.
    expect(container.querySelector('.chat-md > div')!.firstChild).toBe(firstNode)
    expect(container.textContent).toContain('Second block, longer now.')
  })
})

describe('untrusted output', () => {
  it('drops scripts, handlers, styles and the classes that could restyle the app', () => {
    const html = sanitizeHtml(
      '<p onclick="x()" class="fixed inset-0 z-50" style="position:fixed" id="root">hi</p>' +
        '<script>alert(1)</script><style>body{display:none}</style><iframe src="x"></iframe>' +
        '<form><input type="text" name="q"><button>go</button></form><a href="javascript:alert(1)" target="_blank">x</a>'
    )
    expect(html).not.toMatch(/script|onclick|style|class=|id=|iframe|<form|<input|<button|javascript:|target=/i)
    expect(html).toContain('hi')
  })

  it('keeps the fence class highlighting needs, and task-list checkboxes, disabled', () => {
    const html = sanitizeHtml('<pre><code class="language-ts">x</code></pre><code class="fixed">y</code><input type="checkbox" checked>')
    expect(html).toContain('class="language-ts"')
    expect(html).not.toContain('class="fixed"')
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/)
  })

  it('does not load a remote image until asked, and leaves inline ones alone', () => {
    const html = prepareHtml('<p><img src="https://evil.example/t.png?d=secret" alt="chart"><img src="data:image/png;base64,AAAA"></p>')
    expect(html).not.toContain('<img src="https://')
    expect(html).toContain('data-remote-img="https://evil.example/t.png?d=secret"')
    expect(html).toContain('Load image from evil.example')
    expect(html).toContain('<img src="data:image/png;base64,AAAA"')

    const { container } = render(<ChatMarkdown markdown={'![chart](https://evil.example/t.png)'} tabId={TAB} />)
    expect(container.querySelector('img')).toBeNull()
    fireEvent.click(container.querySelector('[data-remote-img]')!)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://evil.example/t.png')
  })
})

describe('links', () => {
  it('opens a web link in an Orbital browser tab beside the chat, and externally with the modifier', async () => {
    const { container } = render(<ChatMarkdown markdown={'Read [the docs](https://example.com/docs).'} tabId={TAB} />)
    const link = container.querySelector('a')!
    fireEvent.click(link)
    // The chat's pane is the only one, so the tab opens in a split beside it.
    await waitFor(() => expect(createTab).toHaveBeenCalledWith('w1', 'p2', 'browser', { url: 'https://example.com/docs' }))
    expect(splitPane).toHaveBeenCalledWith('w1', 'p1', 'row', 'after')
    expect(openExternal).not.toHaveBeenCalled()

    fireEvent.click(link, { ctrlKey: true })
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
  })

  it('links file references that exist, in prose and in inline code, and opens them at the line', async () => {
    const md = 'Fixed in `src/main/status.ts:130`, see src/renderer/src/store.ts and `gone/missing.ts`.'
    const { container } = render(<ChatMarkdown markdown={md} tabId={TAB} />)
    await waitFor(() => expect(container.querySelectorAll('a[data-file-ref]')).toHaveLength(2))
    // One batched check for the whole block.
    expect(chatResolvePaths).toHaveBeenCalledTimes(1)
    expect(chatResolvePaths.mock.calls[0][1].sort()).toEqual(['gone/missing.ts', 'src/main/status.ts', 'src/renderer/src/store.ts'])

    fireEvent.click(container.querySelector('a[data-file-ref="src/main/status.ts"]')!)
    // No tab shows the file yet: one is created on it, away from the chat's pane.
    await waitFor(() =>
      expect(createTab).toHaveBeenCalledWith('w1', 'p2', 'file', {
        filePath: 'src/main/status.ts',
        diffStaged: false,
        preview: true
      })
    )
    await waitFor(() => expect(useStore.getState().fileOpen).toMatchObject({ path: 'src/main/status.ts', line: 130 }))
  })

  it('opens a file outside every checkout through main, which decides how', async () => {
    chatResolvePaths.mockImplementationOnce(async (_tab: string, paths: string[]) =>
      Object.fromEntries(paths.map((p) => [p, { external: 'D:\\notes\\plan.md' }]))
    )
    const { container } = render(<ChatMarkdown markdown={'Wrote `D:/notes/plan.md`.'} tabId={TAB} />)
    await waitFor(() => expect(container.querySelector('a[data-file-ref]')).not.toBeNull())
    fireEvent.click(container.querySelector('a[data-file-ref]')!)
    await waitFor(() => expect(chatOpenExternalFile).toHaveBeenCalledWith(TAB, 'D:\\notes\\plan.md'))
    expect(createTab).not.toHaveBeenCalled()
  })

  it('asks again on each click of a link to a missing file, since the agent may have just written it', async () => {
    const { container } = render(<ChatMarkdown markdown={'See [the plan](docs/new-plan.md).'} tabId={TAB} />)
    chatResolvePaths.mockImplementationOnce(async (_tab: string, paths: string[]) => Object.fromEntries(paths.map((p) => [p, null])))
    fireEvent.click(container.querySelector('a')!)
    await waitFor(() => expect(chatResolvePaths).toHaveBeenCalledTimes(1))
    expect(createTab).not.toHaveBeenCalled()
    // Written since: the next click finds it, from the top of the checkout.
    chatResolvePaths.mockImplementationOnce(async (_tab: string, paths: string[]) =>
      Object.fromEntries(paths.map((p) => [p, { worktreeId: 'w1', path: 'docs/new-plan.md' }]))
    )
    fireEvent.click(container.querySelector('a')!)
    await waitFor(() =>
      expect(createTab).toHaveBeenCalledWith('w1', 'p2', 'file', { filePath: 'docs/new-plan.md', diffStaged: false, preview: true })
    )
  })

  it('does not look for file references in a block that is still streaming', async () => {
    render(<ChatMarkdown markdown={'See src/main/sta'} tabId={TAB} streaming />)
    await new Promise((r) => setTimeout(r, 60))
    expect(chatResolvePaths).not.toHaveBeenCalled()
  })

  it('copies a code block', () => {
    const { container } = render(<ChatMarkdown markdown={'```\nnpm test\n```'} tabId={TAB} />)
    fireEvent.click(container.querySelector('[data-copy]')!)
    expect(writeClipboard).toHaveBeenCalledWith('npm test\n')
  })
})
