import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import {
  __resetMarkdownAssetCache,
  __setMarkdownAssetBridge,
  __setMarkdownAssetCacheTtl
} from '@renderer/lib/markdownAssets'
import { PREVIEW_TYPING_DEBOUNCE_MS, Preview } from './FilePreview'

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

/**
 * A readFileBase64 bridge whose reads stay in flight until the test settles
 * them. Image resolution is what makes the preview's `srcDoc` update async, so
 * holding it open is the only way to observe what the frame shows *during* that
 * window — which is exactly the behaviour under test.
 */
function makeDeferredBridge(): {
  bridge: { readFileBase64: (worktreeId: string, path: string) => Promise<string> }
  settle: () => Promise<void>
  /** Every read issued so far, in order — a render that never started reads nothing. */
  reads: string[]
} {
  const pending: (() => void)[] = []
  const reads: string[] = []
  return {
    reads,
    bridge: {
      readFileBase64: (_worktreeId: string, path: string): Promise<string> =>
        new Promise<string>((resolve) => {
          reads.push(path)
          pending.push(() => resolve(Buffer.from(path).toString('base64')))
        })
    },
    settle: async (): Promise<void> => {
      const jobs = pending.splice(0)
      await act(async () => {
        for (const job of jobs) job()
        // A macrotask turn: enough for Promise.all + the .then that calls setDoc.
        await new Promise((r) => setTimeout(r, 0))
      })
    }
  }
}

/**
 * The same idea, but settleable *per path*. `makeDeferredBridge` releases every
 * pending read at once, which can only ever produce in-order resolutions — so it
 * cannot express the race the request-id guard exists for: a slow read for the
 * previously selected file landing *after* a newer file has already rendered.
 */
function makePerPathBridge(): {
  bridge: { readFileBase64: (worktreeId: string, path: string) => Promise<string> }
  settle: (path: string) => Promise<void>
} {
  const pending = new Map<string, (() => void)[]>()
  return {
    bridge: {
      readFileBase64: (_worktreeId: string, path: string): Promise<string> =>
        new Promise<string>((resolve) => {
          const waiting = pending.get(path) ?? []
          waiting.push(() => resolve(Buffer.from(path).toString('base64')))
          pending.set(path, waiting)
        })
    },
    settle: async (path: string): Promise<void> => {
      const jobs = pending.get(path) ?? []
      pending.delete(path)
      await act(async () => {
        for (const job of jobs) job()
        await new Promise((r) => setTimeout(r, 0))
      })
    }
  }
}

const b64 = (s: string): string => Buffer.from(s).toString('base64')

/** Whatever document the preview iframe is currently holding. */
function frameDoc(container: HTMLElement): string {
  return container.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
}

const noop = (): void => {}

/** Let the preview's typing debounce elapse, inside act(). */
async function typingPause(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, PREVIEW_TYPING_DEBOUNCE_MS + 20))
  })
}

/** A Preview of one.md in w1 with the given markdown. */
function md(source: string, path = 'one.md'): JSX.Element {
  return <Preview kind="markdown" source={source} path={path} worktreeId="w1" onLink={noop} />
}

describe('Preview markdown staleness', () => {
  beforeEach(() => {
    // jsdom has no matchMedia; useResolvedTheme seeds from it on every mount.
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    __resetMarkdownAssetCache()
    // Every render re-reads, so each one has an observable in-flight window.
    __setMarkdownAssetCacheTtl(0)
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    __setMarkdownAssetBridge(null)
    __setMarkdownAssetCacheTtl(30_000)
    __resetMarkdownAssetCache()
  })

  it('blanks the frame while a different file resolves', async () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(
      <Preview kind="markdown" source="![a](a.png)" path="one.md" worktreeId="w1" onLink={noop} />
    )
    await d.settle()
    expect(frameDoc(container)).toContain(`data:image/png;base64,${b64('a.png')}`)

    // Switching files: the old document belongs to one.md and must not sit under
    // two.md's header while two.md's images are still being read.
    rerender(
      <Preview kind="markdown" source="![b](b.png)" path="two.md" worktreeId="w1" onLink={noop} />
    )
    expect(frameDoc(container)).toBe('')

    await d.settle()
    expect(frameDoc(container)).toContain(`data:image/png;base64,${b64('b.png')}`)
  })

  it('blanks the frame when the worktree changes under the same path', async () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(
      <Preview kind="markdown" source="![a](a.png)" path="one.md" worktreeId="w1" onLink={noop} />
    )
    await d.settle()
    expect(frameDoc(container)).not.toBe('')

    rerender(
      <Preview kind="markdown" source="![a](a.png)" path="one.md" worktreeId="w2" onLink={noop} />
    )
    expect(frameDoc(container)).toBe('')
  })

  it('holds the last good render while the same file re-resolves', async () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(
      <Preview kind="markdown" source="![a](a.png)" path="one.md" worktreeId="w1" onLink={noop} />
    )
    await d.settle()
    const first = frameDoc(container)
    expect(first).toContain(`data:image/png;base64,${b64('a.png')}`)

    // A keystroke in the editor. The file is the same, so the previous render is
    // still an honest picture of it — blanking here would strobe on every key.
    rerender(
      <Preview
        kind="markdown"
        source="![a](a.png) typing"
        path="one.md"
        worktreeId="w1"
        onLink={noop}
      />
    )
    expect(frameDoc(container)).toBe(first)

    await typingPause()
    await d.settle()
    expect(frameDoc(container)).toContain('typing')
  })

  it('coalesces a burst of keystrokes into one render after typing pauses', async () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(md('![a](a.png)'))
    await d.settle()
    expect(d.reads).toEqual(['a.png'])

    // Three keystrokes in quick succession. None of them starts a render —
    // the old behaviour re-parsed and re-inlined every image on each one.
    rerender(md('![a](a.png) burst-one'))
    rerender(md('![a](a.png) burst-two'))
    rerender(md('![a](a.png) burst-three'))
    expect(d.reads).toEqual(['a.png'])
    expect(frameDoc(container)).not.toContain('burst-')

    // Typing pauses: exactly one render, of the latest source.
    await typingPause()
    expect(d.reads).toEqual(['a.png', 'a.png'])
    await d.settle()
    expect(frameDoc(container)).toContain('burst-three')
    expect(frameDoc(container)).not.toContain('burst-two')
  })

  it('renders a file switch at once, without waiting out the debounce', async () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(md('![a](a.png)'))
    await d.settle()

    rerender(md('![b](b.png)', 'two.md'))
    // The read for the new file is already in flight and the stale frame is
    // blanked — neither waited 150 ms.
    expect(d.reads).toEqual(['a.png', 'b.png'])
    expect(frameDoc(container)).toBe('')
  })

  it('renders the first keystroke at once while nothing is on screen yet', async () => {
    // Before the first render lands there is no "last good render" to hold,
    // so typing during a cold load must not be held back behind the debounce.
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { rerender } = render(md('![a](a.png)'))
    rerender(md('![a](a.png) t'))
    expect(d.reads).toEqual(['a.png', 'a.png'])
  })

  it('drops a resolve that lands after a newer file was selected', async () => {
    const d = makePerPathBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container, rerender } = render(
      <Preview kind="markdown" source="![a](a.png)" path="one.md" worktreeId="w1" onLink={noop} />
    )

    // one.md's image is still being read when the user clicks two.md.
    rerender(
      <Preview kind="markdown" source="![b](b.png)" path="two.md" worktreeId="w1" onLink={noop} />
    )
    await d.settle('b.png')
    expect(frameDoc(container)).toContain(`data:image/png;base64,${b64('b.png')}`)

    // one.md's read finally comes back — for a render that is a whole file out
    // of date. Without the request-id guard its `setDoc` wins purely by
    // arriving last, replacing two.md's preview with one.md's content under
    // two.md's header.
    await d.settle('a.png')
    expect(frameDoc(container)).toContain(`data:image/png;base64,${b64('b.png')}`)
    expect(frameDoc(container)).not.toContain(b64('a.png'))
  })

  it('renders non-markdown sources synchronously', () => {
    const d = makeDeferredBridge()
    __setMarkdownAssetBridge(d.bridge)

    const { container } = render(
      <Preview kind="html" source="<p>hi</p>" path="a.html" worktreeId="w1" onLink={noop} />
    )
    expect(frameDoc(container)).toBe('<p>hi</p>')
  })
})
