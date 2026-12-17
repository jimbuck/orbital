import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useStore } from '@renderer/store'
import { ArtifactCard, CARD_EXPANDED_MAX_HEIGHT, CARD_MAX_HEIGHT } from './ArtifactCard'
import { ArtifactPane } from './ArtifactPane'
import { SHELL_TIMEOUT_MS } from './ArtifactFrame'
import { ARTIFACT_CSP, INITIAL_FRAME_HEIGHT } from './artifactDocument'
import { PUBLISH_TIMEOUT_MS, resetPublishStates } from './artifactHooks'
import type { ArtifactItem } from './artifactModel'

// The conversation's markdown renderer is another component's business; here it
// only has to show that the card handed it the right text.
vi.mock('../ChatMarkdown', () => ({
  ChatMarkdown: ({ markdown, tabId }: { markdown: string; tabId: string }) => (
    <div data-testid="markdown" data-tab={tabId}>
      {markdown}
    </div>
  )
}))

const orbital = {
  writeClipboard: vi.fn(),
  chatPublishArtifact: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => undefined),
  createTab: vi.fn(async () => ({ id: 'new-tab' })),
  splitPane: vi.fn(async () => ({ id: 'p2' })),
  setActiveTab: vi.fn(async () => undefined)
}

const HTML = '<h1>Report</h1><script>draw()</script>'

function item(over: Partial<ArtifactItem> = {}): ArtifactItem {
  return { kind: 'artifact', id: 'a1', title: 'Build report', source: { html: HTML }, ...over }
}

/** One Worktree with the chat tab `t1` alone in pane `p1`. */
function seed(): void {
  useStore.setState({
    settings: { theme: 'dark', accentColor: null, defaultOpenAction: 'right' },
    activeWorktreeId: 'w1',
    worktrees: [
      {
        id: 'w1',
        path: 'C:\\Projects\\demo',
        layout: { type: 'pane', paneId: 'p1' },
        panes: [
          {
            id: 'p1',
            worktreeId: 'w1',
            activeTabId: 't1',
            tabs: [{ id: 't1', worktreeId: 'w1', paneId: 'p1', type: 'agent', config: {} }]
          }
        ]
      }
    ]
  } as unknown as Parameters<typeof useStore.setState>[0])
}

/** The artifact's frame. By tag as well as title: the header repeats the title as a tooltip. */
function frame(title = 'Build report'): HTMLIFrameElement {
  const el = screen.getAllByTitle(title).find((e) => e.tagName === 'IFRAME')
  if (!el) throw new Error(`no frame titled ${title}`)
  return el as HTMLIFrameElement
}

/** Deliver a message as if `from` had posted it. */
function post(from: HTMLIFrameElement, data: unknown, source: unknown = from.contentWindow): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source: source as MessageEventSource }))
  })
}

beforeEach(() => {
  for (const fn of Object.values(orbital)) fn.mockClear()
  vi.stubGlobal('orbital', orbital)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  seed()
})

afterEach(() => {
  cleanup()
  resetPublishStates()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ArtifactCard: the frame', () => {
  it('sandboxes an HTML artifact with scripts only, and never writes it into the app DOM', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const el = frame()
    expect(el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(el.getAttribute('sandbox')).not.toContain('allow-same-origin')
    // The document goes in over postMessage, to a page with its own policy.
    expect(el.hasAttribute('srcdoc')).toBe(false)
    expect(el.getAttribute('src')).toMatch(/artifact-shell\.html/)
    expect(document.querySelector('h1')).toBeNull()
  })

  it('sends the shell the document, policy first, once it says it is ready', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const el = frame()
    const send = vi.spyOn(el.contentWindow!, 'postMessage')
    post(el, { type: 'orbital-artifact:shell-ready' })

    const sent = send.mock.calls.find(([m]) => (m as { type: string }).type === 'orbital-artifact:document')
    expect(sent).toBeTruthy()
    const [message, target] = sent as unknown as [{ html: string }, string]
    expect(target).toBe('*')
    expect(message.html).toContain(ARTIFACT_CSP)
    expect(message.html.indexOf(ARTIFACT_CSP)).toBeLessThan(message.html.indexOf(HTML))
    expect(message.html).toContain('color-scheme:dark')
    expect(message.html.endsWith(HTML)).toBe(true)
  })

  it('ignores a message that did not come from its own frame', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const el = frame()
    post(el, { type: 'orbital-artifact:size', height: 300 }, window)
    expect(el.style.height).toBe(`${INITIAL_FRAME_HEIGHT}px`)
  })

  it('grows and shrinks with the height the document reports', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const el = frame()
    expect(el.style.height).toBe(`${INITIAL_FRAME_HEIGHT}px`)
    post(el, { type: 'orbital-artifact:size', height: 311 })
    expect(el.style.height).toBe('311px')
    post(el, { type: 'orbital-artifact:size', height: 120 })
    expect(el.style.height).toBe('120px')
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('keeps its height when a hidden tab makes the document report zero', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    post(frame(), { type: 'orbital-artifact:size', height: 311 })
    post(frame(), { type: 'orbital-artifact:size', height: 0 })
    expect(frame().style.height).toBe('311px')
  })

  it('clips a tall document, stops it scrolling, and offers the rest', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    // A card that fits scrolls freely: it may be wider than its column.
    expect(frame().hasAttribute('scrolling')).toBe(false)
    post(frame(), { type: 'orbital-artifact:size', height: 1800 })
    expect(frame().style.height).toBe(`${CARD_MAX_HEIGHT}px`)
    // Not scrollable while clipped: a wheel over it belongs to the conversation.
    expect(frame().getAttribute('scrolling')).toBe('no')

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(frame().style.height).toBe('1800px')
    expect(frame().hasAttribute('scrolling')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(frame().style.height).toBe(`${CARD_MAX_HEIGHT}px`)
  })

  it('caps even the expanded height', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    post(frame(), { type: 'orbital-artifact:size', height: 90_000 })
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(frame().style.height).toBe(`${CARD_EXPANDED_MAX_HEIGHT}px`)
  })

  it('takes focus back when Escape comes out of the frame', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    post(frame(), { type: 'orbital-artifact:escape' })
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Artifact: Build report' }))
  })

  it('loads a fresh frame when the artifact’s HTML changes, and keeps it when only the link does', () => {
    const view = render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const first = frame()
    view.rerender(
      <ArtifactCard tabId="t1" item={item({ publishedUrl: 'https://claude.ai/artifact/x' })} canPublish={false} onOpenArtifact={() => {}} />
    )
    expect(frame()).toBe(first)
    view.rerender(
      <ArtifactCard tabId="t1" item={item({ source: { html: '<p>v2</p>' } })} canPublish={false} onOpenArtifact={() => {}} />
    )
    expect(frame()).not.toBe(first)
  })

  it('falls back to a script-less srcdoc, and says so, if the shell never answers', () => {
    vi.useFakeTimers()
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    act(() => {
      vi.advanceTimersByTime(SHELL_TIMEOUT_MS + 1)
    })
    const el = frame()
    expect(el.getAttribute('sandbox')).toBe('')
    expect(el.getAttribute('srcdoc')).toContain(ARTIFACT_CSP)
    expect(el.getAttribute('srcdoc')).toContain(HTML)
    expect(screen.getByRole('note').textContent).toMatch(/without scripts/i)
  })

  it('does not fall back once the shell has answered', () => {
    vi.useFakeTimers()
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    post(frame(), { type: 'orbital-artifact:shell-ready' })
    act(() => {
      vi.advanceTimersByTime(SHELL_TIMEOUT_MS * 2)
    })
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('ArtifactCard: actions', () => {
  it('names the artifact and its kind', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    const card = screen.getByRole('region', { name: 'Artifact: Build report' })
    expect(card.textContent).toContain('Build report')
    expect(card.textContent).toContain('HTML')
  })

  it('opens beside with the artifact’s id', () => {
    const onOpenArtifact = vi.fn()
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={onOpenArtifact} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    expect(onOpenArtifact).toHaveBeenCalledWith('a1')
  })

  it('copies the HTML as written', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy HTML' }))
    expect(orbital.writeClipboard).toHaveBeenCalledWith(HTML)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('hides Publish unless the session can publish', () => {
    render(<ArtifactCard tabId="t1" item={item()} canPublish={false} onOpenArtifact={() => {}} />)
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull()
  })

  it('asks the session to publish, waits, then shows the link the item comes back with', () => {
    const view = render(<ArtifactCard tabId="t1" item={item()} canPublish onOpenArtifact={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(orbital.chatPublishArtifact).toHaveBeenCalledWith('t1', 'a1')

    const pending = screen.getByRole('button', { name: 'Publishing…' }) as HTMLButtonElement
    expect(pending.disabled).toBe(true)
    fireEvent.click(pending)
    expect(orbital.chatPublishArtifact).toHaveBeenCalledTimes(1)

    const url = 'https://claude.ai/artifact/9d2f'
    view.rerender(<ArtifactCard tabId="t1" item={item({ publishedUrl: url })} canPublish onOpenArtifact={() => {}} />)
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'claude.ai/artifact/9d2f' }))
    // The OS browser, where the user is signed in. Never an Orbital tab.
    expect(orbital.openExternal).toHaveBeenCalledWith(url)
    expect(orbital.createTab).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Copy published link' }))
    expect(orbital.writeClipboard).toHaveBeenCalledWith(url)
  })

  it('shows one publish on the card and the pane of the same artifact', () => {
    render(
      <>
        <ArtifactCard tabId="t1" item={item()} canPublish onOpenArtifact={() => {}} />
        <ArtifactPane tabId="t1" item={item()} canPublish onClose={() => {}} />
      </>
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Publish' })[0])
    expect(screen.getAllByRole('button', { name: 'Publishing…' })).toHaveLength(2)
  })

  it('surfaces a refused publish and gives the button back', async () => {
    orbital.chatPublishArtifact.mockRejectedValueOnce(
      new Error("Error invoking remote method 'orbital:chatPublishArtifact': Error: A turn is already running.")
    )
    render(<ArtifactCard tabId="t1" item={item()} canPublish onOpenArtifact={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Not published. A turn is already running.')
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('stops waiting when no link ever comes back', () => {
    vi.useFakeTimers()
    render(<ArtifactCard tabId="t1" item={item()} canPublish onOpenArtifact={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    act(() => {
      vi.advanceTimersByTime(PUBLISH_TIMEOUT_MS + 1)
    })
    expect(screen.getByRole('alert').textContent).toMatch(/No link came back/)
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy()
  })
})

describe('ArtifactCard: origin', () => {
  it('shows a Worktree file as a relative path that opens in a file tab, beside the chat', async () => {
    render(
      <ArtifactCard
        tabId="t1"
        item={item({ source: { html: HTML, file: 'C:\\Projects\\demo\\docs\\report.html' } })}
        canPublish={false}
        onOpenArtifact={() => {}}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'docs/report.html' }))
    // No tab shows the file, so one is created; the chat's own pane is kept clear.
    await vi.waitFor(() =>
      expect(orbital.splitPane).toHaveBeenCalledWith('w1', 'p1', expect.anything(), expect.anything())
    )
  })

  it('says nothing about a file outside the Worktree', () => {
    render(
      <ArtifactCard
        tabId="t1"
        item={item({ source: { html: HTML, file: 'C:\\Users\\me\\AppData\\Roaming\\Orbital\\artifacts\\a1.html' } })}
        canPublish={false}
        onOpenArtifact={() => {}}
      />
    )
    expect(screen.queryByText(/a1\.html/)).toBeNull()
    expect(document.querySelector('footer')).toBeNull()
  })
})

describe('ArtifactCard: other kinds', () => {
  it('renders markdown through ChatMarkdown, with no frame', () => {
    render(
      <ArtifactCard tabId="t1" item={item({ source: { markdown: '# Notes' } })} canPublish onOpenArtifact={() => {}} />
    )
    const md = screen.getByTestId('markdown')
    expect(md.textContent).toBe('# Notes')
    expect(md.getAttribute('data-tab')).toBe('t1')
    expect(document.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy Markdown' }))
    expect(orbital.writeClipboard).toHaveBeenCalledWith('# Notes')
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('never frames a URL: it is a link that opens an Orbital browser tab beside the chat', async () => {
    const url = 'https://preview.example.dev/dashboard'
    render(<ArtifactCard tabId="t1" item={item({ source: { url } })} canPublish onOpenArtifact={() => {}} />)
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open in tab' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open in browser tab' }))
    await vi.waitFor(() => expect(orbital.createTab).toHaveBeenCalledWith('w1', 'p2', 'browser', { url }))
    expect(orbital.openExternal).not.toHaveBeenCalled()
  })

  it('sends a Ctrl-clicked URL to the OS browser', () => {
    const url = 'https://preview.example.dev/dashboard'
    render(<ArtifactCard tabId="t1" item={item({ source: { url } })} canPublish={false} onOpenArtifact={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser tab' }), { ctrlKey: true })
    expect(orbital.openExternal).toHaveBeenCalledWith(url)
    expect(orbital.createTab).not.toHaveBeenCalled()
  })

  it('will not open a URL that is not a web link', () => {
    render(
      <ArtifactCard tabId="t1" item={item({ source: { url: 'javascript:alert(1)' } })} canPublish={false} onOpenArtifact={() => {}} />
    )
    expect(screen.queryByRole('button', { name: 'Open in browser tab' })).toBeNull()
    expect(screen.getByText(/can’t be opened|can't be opened/)).toBeTruthy()
  })
})

describe('ArtifactPane', () => {
  it('fills its container with the same sandboxed frame', () => {
    render(<ArtifactPane tabId="t1" item={item()} canPublish={false} onClose={() => {}} />)
    const el = frame()
    expect(el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(el.style.height).toBe('')
    // Free to scroll: here the artifact has the pane to itself.
    expect(el.hasAttribute('scrolling')).toBe(false)
    post(el, { type: 'orbital-artifact:size', height: 5000 })
    expect(el.style.height).toBe('')
  })

  it('closes from its button', () => {
    const onClose = vi.fn()
    render(<ArtifactPane tabId="t1" item={item()} canPublish={false} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close artifact' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('reloads into a fresh frame', () => {
    render(<ArtifactPane tabId="t1" item={item()} canPublish={false} onClose={() => {}} />)
    const first = frame()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(frame()).not.toBe(first)
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('retries the interactive view on reload after a fallback', () => {
    vi.useFakeTimers()
    render(<ArtifactPane tabId="t1" item={item()} canPublish={false} onClose={() => {}} />)
    act(() => {
      vi.advanceTimersByTime(SHELL_TIMEOUT_MS + 1)
    })
    expect(frame().getAttribute('sandbox')).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('takes Escape in two steps: out of the frame first, then closed', () => {
    const onClose = vi.fn()
    render(<ArtifactPane tabId="t1" item={item()} canPublish={false} onClose={onClose} />)
    const pane = screen.getByRole('region', { name: 'Artifact: Build report' })
    post(frame(), { type: 'orbital-artifact:escape' })
    expect(document.activeElement).toBe(pane)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(pane, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('has no reload for markdown, which has nothing to reload', () => {
    render(<ArtifactPane tabId="t1" item={item({ source: { markdown: '# Notes' } })} canPublish={false} onClose={() => {}} />)
    expect(screen.getByTestId('markdown').textContent).toBe('# Notes')
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
  })
})
