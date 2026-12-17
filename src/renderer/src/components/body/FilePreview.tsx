import { useEffect, useRef, useState } from 'react'
import { marked } from 'marked'
import { useTheme } from '@renderer/lib/theme'
import { themeTokens, type ThemeSpec } from '@shared/themes'
import { extOf, resolveMarkdownAssetPath, resolveMarkdownImages } from '@renderer/lib/markdownAssets'
import { enhanceMarkdownCode, hasTaggedFences } from '@renderer/lib/markdownCode'

/**
 * How a file is shown other than as text: a rendered preview (markdown, HTML,
 * SVG) and the image view, for the file tab.
 */

/* ---- View modes ---------------------------------------------------------- */

export type PreviewKind = 'markdown' | 'html' | 'svg' | null

/** Files that get a rendered Preview mode. */
export function previewKind(path: string): PreviewKind {
  const ext = extOf(path)
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'svg') return 'svg'
  return null
}

/* ---- Preview (markdown / html) ------------------------------------------- */

/**
 * Styles injected into the markdown preview iframe to match the app theme.
 *
 * The iframe is sandboxed — no app CSS and no custom properties reach it — so
 * the palette is inlined. It is read off the SAME derived token set the chrome
 * uses (shared/themes.ts) rather than a second hand-written pair, which is what
 * keeps a preview from sitting in the pane as a GitHub-dark rectangle while the
 * window around it is Solarized Light.
 */
function mdCss(theme: ThemeSpec): string {
  const t = themeTokens(theme)
  const c = {
    scheme: theme.appearance,
    text: t['--color-text-2'],
    heading: t['--color-text'],
    line1: t['--color-line-strong'],
    line2: t['--color-line'],
    link: t['--color-accent'],
    codeBg: t['--color-soft'],
    preBg: t['--color-panel-2'],
    preLine: t['--color-line-2'],
    quote: t['--color-muted'],
    quoteBar: t['--color-line-strong'],
    cellLine: t['--color-line-strong'],
    thBg: t['--color-hover'],
    error: t['--color-red']
  }
  return `
  :root { color-scheme: ${c.scheme}; }
  body { margin: 18px 22px; font: 13px/1.65 'Hanken Grotesk', system-ui, sans-serif;
         color: ${c.text}; background: transparent; }
  h1, h2, h3, h4, h5 { color: ${c.heading}; line-height: 1.3; }
  h1 { font-size: 1.55em; border-bottom: 1px solid ${c.line1}; padding-bottom: .3em; }
  h2 { font-size: 1.25em; border-bottom: 1px solid ${c.line2}; padding-bottom: .25em; }
  a { color: ${c.link}; }
  code { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: .9em;
         background: ${c.codeBg}; padding: .12em .35em; border-radius: 4px; }
  pre { background: ${c.preBg}; border: 1px solid ${c.preLine}; border-radius: 8px;
        padding: 12px 14px; overflow: auto; }
  pre code { background: transparent; padding: 0; }
  /* shiki paints its theme's page background inline; keep the app's block chrome. */
  pre.shiki { background: ${c.preBg} !important; }
  .mermaid-diagram { margin: 1em 0; text-align: center; overflow: auto; }
  .mermaid-diagram svg { max-width: 100%; height: auto; }
  .mermaid-error { margin: 1em 0; border: 1px solid ${c.error}; border-radius: 8px; overflow: hidden; }
  .mermaid-error-title { padding: 6px 14px; color: ${c.error}; font-weight: 600; }
  .mermaid-error pre { margin: 0; border: 0; border-radius: 0; }
  blockquote { margin: 0; padding: 0 1em; color: ${c.quote}; border-left: 3px solid ${c.quoteBar}; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid ${c.cellLine}; padding: 5px 10px; }
  th { background: ${c.thBg}; }
  img { max-width: 100%; }
  hr { border: 0; border-top: 1px solid ${c.line1}; }
`
}

/**
 * Rendered preview in a sandboxed iframe. Scripts stay disabled (no allow-scripts),
 * so arbitrary repo content still can't reach the window.orbital bridge. For the
 * markdown case we add allow-same-origin — with no scripts this is safe, and it's
 * needed so the PARENT can read the frame's DOM to intercept anchor clicks (per
 * the link-handling spec: plain click → internal browser tab, Ctrl/Cmd → external).
 *
 * A srcDoc frame has no usable base URL, so relative image references would all
 * break; lib/markdownAssets inlines them as data: URLs before the document is
 * written. That happens outside the frame, on parsed DOM, and adds no sandbox
 * permissions — the frame stays script-free.
 */
/**
 * How long typing has to pause before the preview re-renders.
 *
 * Every keystroke used to rebuild the whole document: `marked.parse`, a
 * template parse/serialise that re-inlines every image's base64 into a fresh
 * `srcDoc`, and then the iframe re-decoding every one of those images. Measured
 * at roughly 1 ms of main-thread JS per MiB of `srcDoc` per keystroke before the
 * frame does anything — and nobody reads the preview mid-word. Waiting for a
 * pause collapses a burst of keystrokes into one render; a file switch or a
 * theme flip is not typing and still renders at once.
 */
export const PREVIEW_TYPING_DEBOUNCE_MS = 150

export function Preview({
  kind,
  source,
  path,
  worktreeId,
  onLink,
  onFileLink
}: {
  kind: Exclude<PreviewKind, null>
  source: string
  /** Repo-relative path of the previewed file (absolute outside the checkout) — the base for relative images and links. */
  path: string
  worktreeId: string | undefined
  onLink: (href: string, external: boolean) => void
  /** A relative link clicked in a markdown preview, resolved like an image source. */
  onFileLink?: (path: string) => void
}): JSX.Element {
  const theme = useTheme()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState('')
  // Same request-id guard FileTab uses for its loads: image resolution is
  // async, so a slow render of the previous file must never land on top of a
  // newer one after a fast file switch or another keystroke.
  const reqRef = useRef(0)
  // Identifies the *document* currently in the frame — see the staleness note in
  // the effect below. Null while nothing trustworthy is on screen.
  const shownRef = useRef<string | null>(null)
  // The theme that document was rendered with, so a theme flip is told apart
  // from a keystroke (see the debounce below).
  const shownThemeRef = useRef<string | null>(null)

  useEffect(() => {
    // Identity of the thing being previewed: a file (or worktree) switch changes
    // it, a keystroke or a theme flip does not.
    const docId = JSON.stringify([worktreeId ?? '', kind, path])

    const render = (): void => {
      const id = ++reqRef.current
      const show = (html: string): void => {
        if (reqRef.current !== id) return
        shownRef.current = docId
        shownThemeRef.current = theme.id
        setDoc(html)
      }

      if (kind !== 'markdown') {
        show(source)
        return
      }
      const body = marked.parse(source, { async: false }) as string
      const wrap = (b: string): string =>
        `<!doctype html><meta charset="utf-8"><style>${mdCss(theme)}</style><body>${b}</body>`
      const fenced = hasTaggedFences(body)
      if (!worktreeId && !fenced) {
        show(wrap(body))
        return
      }

      // Local images become data: URLs *before* the frame is written, so the
      // preview never flashes broken images and is only rebuilt once. Cached
      // images resolve in a microtask, which keeps typing and theme flips smooth.
      // Tagged code fences are rewritten first, on the same parsed-fragment
      // terms: mermaid diagrams rendered to SVG here (the frame runs no scripts),
      // other fences syntax-coloured.
      //
      // That still leaves a window (first render of a file, cold cache, slow IPC)
      // in which the frame holds the previous render. Whether that is acceptable
      // depends entirely on *what changed*, which is what shownRef tracks:
      //
      //  - A different file (or worktree) is now selected. What's on screen is
      //    another document entirely, and showing it under this file's header is
      //    simply false — blank the frame and let the new render fill it.
      //  - The same file re-rendered after a keystroke or a theme flip. The last
      //    good render is still an honest picture of that file, only a beat
      //    behind, so holding it is the correct behaviour. Blanking here would
      //    strobe the preview on every keypress — a far worse regression than the
      //    momentary lag it would "fix".
      if (shownRef.current !== docId) {
        shownRef.current = null
        setDoc('')
      }

      const finish = (html: string): void => {
        if (!worktreeId) {
          show(wrap(html))
          return
        }
        void resolveMarkdownImages(html, { worktreeId, mdPath: path })
          .then((resolved) => show(wrap(resolved)))
          .catch(() => {
            // Resolution as a whole failed (it shouldn't — individual images already
            // degrade on their own). Show the unresolved markdown rather than nothing.
            show(wrap(html))
          })
      }
      // A document without tagged fences stays on the synchronous path: its
      // image reads are issued in this very call, which the typing debounce
      // and the staleness guard above both rely on.
      if (fenced) void enhanceMarkdownCode(body, theme.id).then(finish, () => finish(body))
      else finish(body)
    }

    // The same document, in the same theme, is already on screen: the only
    // thing that can have changed is the source, i.e. the user is typing.
    // Hold the last good render (see above) and re-render once typing pauses;
    // a further keystroke inside the window restarts it via the cleanup.
    // Anything else — first render, file switch, theme flip — shows at once.
    const typing = shownRef.current === docId && shownThemeRef.current === theme.id
    if (!typing) {
      render()
      return
    }
    const timer = setTimeout(render, PREVIEW_TYPING_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [kind, source, theme, path, worktreeId])

  // Intercept anchor clicks inside the (same-origin, script-free) markdown frame:
  // the sandbox would otherwise navigate the tiny iframe itself. Reattach on each
  // `load` because a srcDoc rebuild (theme/source change) replaces contentDocument.
  useEffect(() => {
    if (kind !== 'markdown') return
    const iframe = iframeRef.current
    if (!iframe) return

    const onClick = (e: MouseEvent): void => {
      const anchor = (e.target as HTMLElement)?.closest?.('a')
      const href = anchor?.getAttribute('href')
      if (!anchor || !href) return
      e.preventDefault() // stop the sandboxed frame from navigating itself
      // Pure in-page fragment (#heading) — nothing to open.
      if (href.startsWith('#')) return
      // A relative link (`./setup.md`, `../docs/api.md#auth`) names a file beside
      // this one: open it in a file tab. A srcDoc frame has no base to resolve it
      // against, so anchor.href would hand the OS a meaningless URL.
      if (onFileLink && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[/\\]{2}/.test(href)) {
        const target = resolveMarkdownAssetPath(path, href)
        if (target) onFileLink(target)
        return
      }
      const resolved = anchor.href // absolute URL resolved by the browser
      if (/^https?:\/\//i.test(resolved)) {
        onLink(resolved, e.ctrlKey || e.metaKey)
      } else {
        // mailto:, tel:, etc. — hand off to the OS.
        onLink(resolved, true)
      }
    }

    const attach = (): void => {
      const cdoc = iframe.contentDocument
      if (cdoc) cdoc.addEventListener('click', onClick)
    }
    const detach = (): void => {
      const cdoc = iframe.contentDocument
      if (cdoc) cdoc.removeEventListener('click', onClick)
    }

    iframe.addEventListener('load', attach)
    // The frame may already be loaded (effect re-run without a fresh load).
    attach()
    return () => {
      iframe.removeEventListener('load', attach)
      detach()
    }
  }, [kind, doc, onLink, onFileLink, path])

  // SVG renders via an <img> data URL — script-safe, like the iframe sandbox.
  if (kind === 'svg') {
    return <ImageView src={`data:image/svg+xml;utf8,${encodeURIComponent(source)}`} alt="SVG preview" />
  }

  return (
    <iframe
      ref={iframeRef}
      title="preview"
      // allow-same-origin (no allow-scripts) lets the parent read the frame's DOM
      // to intercept link clicks; scripts stay disabled so repo content is inert.
      sandbox={kind === 'markdown' ? 'allow-same-origin' : ''}
      srcDoc={doc}
      className={`h-full w-full border-0 ${kind === 'html' ? 'bg-white' : ''}`}
    />
  )
}

/* ---- Image view ----------------------------------------------------------- */

/** Centered image on a checkerboard (so transparency reads), with natural size. */
export function ImageView({ src, alt }: { src: string; alt: string }): JSX.Element {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)

  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2.5 p-6">
      <img
        src={src}
        alt={alt}
        onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        className="min-h-0 max-h-full max-w-full rounded border border-line-2 object-contain [background:repeating-conic-gradient(var(--checker-a)_0%_25%,var(--checker-b)_0%_50%)_0_0/16px_16px]"
      />
      {dims && (
        <span className="flex-none font-mono text-[10px] text-faint">
          {dims.w} × {dims.h}
        </span>
      )}
    </div>
  )
}
