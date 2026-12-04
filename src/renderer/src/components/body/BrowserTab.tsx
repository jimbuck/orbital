import { useEffect, useRef, useState } from 'react'
import type { FC, HTMLAttributes, Ref } from 'react'
import { ArrowLeft, ArrowRight, RotateCw, ExternalLink } from 'lucide-react'
import type { Tab } from '@shared/types'
import { fireAndForget } from '@renderer/lib/bridge'
import { BrowserContextMenu, type BrowserMenuParams } from './BrowserContextMenu'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

// `webview` is a built-in Electron tag with no JSX typings — cast it loosely.
const WebView = 'webview' as unknown as FC<
  HTMLAttributes<HTMLElement> & { src?: string; ref?: Ref<HTMLElement>; allowpopups?: string }
>

/** Add a scheme if the user typed a bare host/path. */
function normalizeUrl(value: string): string {
  const v = value.trim()
  if (!v) return v
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || v.startsWith('about:')) return v
  return `https://${v}`
}

/**
 * An embedded Electron <webview> with a minimal navigation toolbar:
 * back / forward / reload, an editable address bar, and "open externally".
 */
export default function BrowserTab({ tab }: { tab: Tab }): JSX.Element {
  const initial = tab.config.url ?? ''
  const [url, setUrl] = useState(initial)
  const [input, setInput] = useState(initial)
  // Electron's <webview> exposes goBack/goForward/reload at runtime; type loosely.
  const webviewRef = useRef<any>(null)

  // Keep the address bar in sync as the webview navigates on its own, and
  // remember each page that actually loads: the tab strip titles the tab by
  // it (plain "Browser" until then) and a restart reopens it.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const onNav = (e: { url?: string }): void => {
      if (e.url) setInput(e.url)
    }
    const onLoaded = (e: { url?: string }): void => {
      onNav(e)
      if (e.url && e.url !== tab.config.url && !e.url.startsWith('about:')) {
        fireAndForget(window.orbital.updateTabConfig(tab.id, { url: e.url }))
      }
    }
    wv.addEventListener('did-navigate', onLoaded)
    wv.addEventListener('did-navigate-in-page', onNav)
    return () => {
      wv.removeEventListener('did-navigate', onLoaded)
      wv.removeEventListener('did-navigate-in-page', onNav)
    }
    // Re-bind when the webview first mounts (url goes '' -> non-empty).
  }, [url, tab.id, tab.config.url])

  // Once the guest is ready, register it with main so its popups (Ctrl/Cmd-click,
  // target=_blank, window.open) open a new internal browser tab instead of a real
  // OS window — the window-open handler can only be attached on the guest in main.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const onReady = (): void => {
      void window.orbital.registerBrowserView(wv.getWebContentsId(), tab.worktreeId, tab.paneId)
    }
    wv.addEventListener('dom-ready', onReady)
    return () => {
      wv.removeEventListener('dom-ready', onReady)
    }
  }, [url, tab.worktreeId, tab.paneId])

  // The page's right-click menu: Electron gives a <webview> none of its own.
  const [menu, setMenu] = useState<{ params: BrowserMenuParams; at: { left: number; top: number } } | null>(null)
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const onMenu = (e: { params: BrowserMenuParams }): void => {
      const box = (wv as HTMLElement).getBoundingClientRect()
      setMenu({ params: e.params, at: { left: box.left, top: box.top } })
    }
    wv.addEventListener('context-menu', onMenu)
    return () => wv.removeEventListener('context-menu', onMenu)
  }, [url])

  const navigate = (): void => {
    const next = normalizeUrl(input)
    if (!next) return
    setInput(next)
    setUrl(next)
  }

  const btn = `flex size-7 items-center justify-center rounded text-text-3 hover:bg-hover hover:text-text ${FOCUS}`

  return (
    <div className="flex h-full w-full flex-col bg-pane">
      <div className="flex h-9 flex-none items-center gap-1.5 border-b border-line bg-bar px-2">
        <button onClick={() => webviewRef.current?.goBack()} aria-label="Back" className={btn}>
          <ArrowLeft size={15} strokeWidth={1.5} />
        </button>
        <button onClick={() => webviewRef.current?.goForward()} aria-label="Forward" className={btn}>
          <ArrowRight size={15} strokeWidth={1.5} />
        </button>
        <button onClick={() => webviewRef.current?.reload()} aria-label="Reload" className={btn}>
          <RotateCw size={14} strokeWidth={1.5} />
        </button>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') navigate()
          }}
          spellCheck={false}
          placeholder="Enter a URL…"
          className={`mx-1 h-6 flex-1 rounded-btn border border-line-2 bg-bg px-2.5 font-mono text-[11.5px] text-text-2 placeholder:text-faint ${FOCUS}`}
        />
        <button
          onClick={() => {
            // Open the live page URL, not the stale `url` state (which only tracks
            // manual address-bar navigation, not in-page navigation).
            const current = webviewRef.current?.getURL?.() || input || url
            // A refused scheme (main allow-lists them) has no line here to land on.
            if (current) fireAndForget(window.orbital.openExternal(current))
          }}
          aria-label="Open in External Browser"
          title="Open in External Browser"
          className={btn}
        >
          <ExternalLink size={14} strokeWidth={1.5} />
        </button>
      </div>
      {url ? (
        // allowpopups: without it the page's new windows (target=_blank, window.open)
        // are refused before main's handler sees them, and the click does nothing.
        // Main turns each into a browser tab (see registerBrowserView).
        <WebView ref={webviewRef} src={url} allowpopups="true" className="min-h-0 w-full flex-1" />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-faint">
          Enter a URL to start browsing
        </div>
      )}
      {menu && webviewRef.current && (
        <BrowserContextMenu tab={tab} webview={webviewRef.current} params={menu.params} at={menu.at} onClose={() => setMenu(null)} />
      )}
    </div>
  )
}
