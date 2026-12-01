import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import shellUrl from './artifact-shell.html?url'
import {
  ARTIFACT_SANDBOX,
  buildArtifactDocument,
  documentMessage,
  frameHeight,
  parseFrameMessage,
  themeMessage
} from './artifactDocument'
import { useArtifactTheme } from './artifactHooks'

/**
 * How long the shell page gets to announce itself before the frame falls back
 * to `srcdoc`. The page is a few hundred bytes off the local disk, so a healthy
 * load answers in milliseconds; the margin is for a machine that is busy.
 */
export const SHELL_TIMEOUT_MS = 4000

/**
 * An HTML artifact, live, in its sandbox. The one place in the chat view that
 * runs model-written code, and the only component that creates the frame; the
 * containment itself is described in artifactDocument.ts.
 *
 * Two ways the document gets in:
 *
 *  - **shell** (normal): the frame loads artifact-shell.html, which says it is
 *    ready and is sent the document. Scripts run, the document reports its
 *    height, and a theme change is pushed in without a reload.
 *  - **static** (fallback): if the shell never answers — a build that lost the
 *    file, a tightened CSP — the same document goes in as `srcdoc`. The app's
 *    CSP is inherited there and refuses its scripts, so the frame drops
 *    `allow-scripts` too and says so, instead of showing nothing.
 *
 * Keyboard: a frame is its own document, so keys typed in it go to the
 * artifact and never reach Orbital's renderer shortcuts, exactly as in a
 * browser tab. The shortcuts main handles before the page (command palette,
 * zoom, reload) still work. Tab moves in and out in document order, and Escape
 * hands focus back through `onEscape` unless the artifact used the key itself.
 */
export function ArtifactFrame({
  html,
  title,
  fit,
  maxHeight = Infinity,
  scrollable = true,
  reloadNonce = 0,
  onContentHeight,
  onEscape,
  className = ''
}: {
  /** The artifact's HTML, as the agent wrote it. */
  html: string
  /** Names the frame for assistive tech. */
  title: string
  /** `content`: as tall as the document, up to `maxHeight`. `fill`: the height of its container. */
  fit: 'content' | 'fill'
  maxHeight?: number
  /**
   * Whether the frame scrolls its own document. An inline card turns this off
   * while it clips, so a wheel over it keeps scrolling the conversation
   * instead of being caught by every artifact it passes.
   */
  scrollable?: boolean
  /** Change to load the document afresh. */
  reloadNonce?: number
  /** The document's own height in px, whenever it changes (shell mode only). */
  onContentHeight?: (height: number) => void
  onEscape?: () => void
  className?: string
}): JSX.Element {
  const theme = useArtifactTheme()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [mode, setMode] = useState<'shell' | 'static'>('shell')
  const [reported, setReported] = useState<number | null>(null)

  // A new document needs a new frame: the shell takes exactly one. Counted
  // during render, React's pattern for state derived from a prop.
  const [shownHtml, setShownHtml] = useState(html)
  const [generation, setGeneration] = useState(0)
  if (shownHtml !== html) {
    setShownHtml(html)
    setGeneration((g) => g + 1)
  }
  const frameKey = `${generation}:${reloadNonce}`
  // A reload is also another try at the interactive view after a fallback.
  const [shownNonce, setShownNonce] = useState(reloadNonce)
  if (shownNonce !== reloadNonce) {
    setShownNonce(reloadNonce)
    setMode('shell')
  }

  // Read through refs so a re-render (a new callback, a theme flip) never
  // re-runs the effect below, which would re-arm its timeout mid-load.
  const themeRef = useRef(theme)
  themeRef.current = theme
  const callbacks = useRef({ onContentHeight, onEscape })
  callbacks.current = { onContentHeight, onEscape }

  // Layout effect: the listener has to exist before the frame can possibly
  // have loaded and spoken.
  useLayoutEffect(() => {
    if (mode !== 'shell') return
    setReported(null)
    let answered = false
    const onMessage = (event: MessageEvent): void => {
      const frame = frameRef.current
      // Only this frame's window. The payload is untrusted either way.
      if (!frame?.contentWindow || event.source !== frame.contentWindow) return
      const message = parseFrameMessage(event.data)
      if (!message) return
      if (message.type === 'shell-ready') {
        answered = true
        // '*' because a sandboxed frame's origin is opaque: there is no origin to name.
        frame.contentWindow.postMessage(documentMessage(buildArtifactDocument(html, themeRef.current)), '*')
      } else if (message.type === 'size') {
        // A frame that is not being laid out (its tab is hidden) can report
        // zero. Keeping the last real height stops the conversation jumping
        // when the tab comes back.
        if (message.height < 1) return
        setReported(message.height)
        callbacks.current.onContentHeight?.(message.height)
      } else {
        callbacks.current.onEscape?.()
      }
    }
    window.addEventListener('message', onMessage)
    const timer = setTimeout(() => {
      if (!answered) setMode('static')
    }, SHELL_TIMEOUT_MS)
    return () => {
      window.removeEventListener('message', onMessage)
      clearTimeout(timer)
    }
  }, [mode, frameKey, html])

  // Re-theme in place. Before the document is in, this reaches the shell,
  // which ignores it; the document it is then sent is built with the theme
  // current at that moment.
  useEffect(() => {
    if (mode === 'shell') frameRef.current?.contentWindow?.postMessage(themeMessage(theme), '*')
  }, [theme, mode])

  const fill = fit === 'fill'
  const style = fill ? undefined : { height: frameHeight(mode === 'shell' ? reported : null, maxHeight) }
  const frameClass = `block w-full border-0 bg-pane ${fill ? 'min-h-0 flex-1' : ''}`

  return (
    <div className={`flex flex-col ${fill ? 'h-full min-h-0' : ''} ${className}`}>
      {mode === 'shell' ? (
        <iframe
          key={frameKey}
          ref={frameRef}
          title={title}
          src={shellUrl}
          sandbox={ARTIFACT_SANDBOX}
          referrerPolicy="no-referrer"
          scrolling={scrollable ? undefined : 'no'}
          style={style}
          className={frameClass}
        />
      ) : (
        <>
          <iframe
            key={frameKey}
            ref={frameRef}
            title={title}
            srcDoc={buildArtifactDocument(html, theme)}
            // Scripts cannot run here whatever this says (see above), so it says so.
            sandbox=""
            referrerPolicy="no-referrer"
            style={style}
            className={frameClass}
          />
          <div role="note" className="flex-none border-t border-line px-2.5 py-1 text-[11px] text-dim">
            Shown without scripts. The interactive view couldn&apos;t load.
          </div>
        </>
      )}
    </div>
  )
}
