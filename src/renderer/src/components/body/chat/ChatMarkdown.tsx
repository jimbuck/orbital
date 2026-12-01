import { memo, useLayoutEffect, useMemo, useRef, type JSX, type MouseEvent } from 'react'
import type { ThemeId } from '@shared/themes'
import { useThemeId } from '@renderer/lib/theme'
import { enhanceMarkdownCode, hasTaggedFences } from '@renderer/lib/markdownCode'
import { resolveMarkdownImages } from '@renderer/lib/markdownAssets'
import { fireAndForget } from '@renderer/lib/bridge'
import { installChatStyles } from './chatStyles'
import { hasLocalImages, renderBlocks, withoutPendingImages } from './markdown'
import { applyFileRefs, checkPaths, fileRefCandidates, knownPath, parseFileRef } from './fileRefs'
import { locateTab, openFileRef, openUrl, worktreePathFor } from './tabContext'

/**
 * A message's markdown, rendered.
 *
 * The source is cut into top-level blocks (see ./markdown) and each block is
 * its own memoized element, keyed by position and compared by its HTML. While
 * a reply streams, every block but the last is byte-for-byte what it was a
 * moment ago, so React skips it: its highlighted code, its links and any
 * selection the user made in it are left alone. The last block re-renders
 * plain; highlighting, diagrams, images and file links are applied once it
 * stops changing.
 *
 * The HTML is written by hand (`innerHTML` in a layout effect) rather than
 * through `dangerouslySetInnerHTML` because it is rewritten in place afterwards,
 * and React must not believe it still owns those nodes.
 */
export function ChatMarkdown(props: { markdown: string; tabId: string; streaming?: boolean }): JSX.Element {
  const { markdown, tabId, streaming = false } = props
  installChatStyles()
  const themeId = useThemeId()
  const blocks = useMemo(() => renderBlocks(markdown), [markdown])

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement

    const copy = target.closest<HTMLElement>('[data-copy]')
    if (copy) {
      const code = copy.closest('.chat-md-code')?.querySelector('pre')
      if (!code) return
      window.orbital.writeClipboard(code.textContent ?? '')
      copy.textContent = 'Copied'
      setTimeout(() => {
        copy.textContent = 'Copy'
      }, 1200)
      return
    }

    const gate = target.closest<HTMLElement>('[data-remote-img]')
    if (gate) {
      const img = document.createElement('img')
      img.src = gate.getAttribute('data-remote-img') ?? ''
      img.alt = gate.getAttribute('data-alt') ?? ''
      gate.replaceWith(img)
      return
    }

    const link = target.closest<HTMLAnchorElement>('a')
    if (!link) return
    // Never let a link navigate the app's own window.
    e.preventDefault()
    if (link.dataset.fileRef) {
      openFileRef(tabId, {
        path: link.dataset.fileRef,
        line: link.dataset.line ? Number(link.dataset.line) : undefined,
        col: link.dataset.col ? Number(link.dataset.col) : undefined
      })
      return
    }
    const href = link.getAttribute('href') ?? ''
    if (/^https?:\/\//i.test(href)) {
      openUrl(tabId, href, e.ctrlKey || e.metaKey || e.button === 1)
    } else if (/^mailto:/i.test(href)) {
      fireAndForget(window.orbital.openExternal(href))
    } else {
      // `[the store](src/store.ts#L40)`: a link whose target is a file.
      let path = href
      try {
        path = decodeURI(href)
      } catch {
        // A stray % — use it as written.
      }
      const ref = parseFileRef(path)
      if (ref) openFileRef(tabId, ref)
    }
  }

  return (
    <div
      className="chat-md"
      data-streaming={streaming ? 'true' : undefined}
      onClick={onClick}
      onAuxClick={(e) => {
        // Middle-click is "open elsewhere": the system browser, as with the modifier.
        if (e.button === 1) onClick(e)
      }}
    >
      {blocks.map((block, i) => (
        <Block
          // By position: a block's source changes only while it is the last
          // one, and the ones before it never move.
          key={i}
          html={block.html}
          live={streaming && i === blocks.length - 1}
          tabId={tabId}
          themeId={themeId}
        />
      ))}
    </div>
  )
}

/** Image sources as the asset resolver wants them: rooted at the Worktree, wherever the agent pointed. */
function rootImageSources(html: string, tabId: string): string {
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  for (const img of Array.from(tpl.content.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? ''
    if (!src || src.startsWith('data:')) continue
    let path = src
    try {
      path = decodeURI(src)
    } catch {
      // Use it as written.
    }
    const rel = worktreePathFor(tabId, path)
    if (rel) img.setAttribute('src', `/${rel.split('/').map(encodeURIComponent).join('/')}`)
  }
  return tpl.innerHTML
}

async function linkFiles(el: HTMLElement, tabId: string, alive: () => boolean): Promise<void> {
  const candidates = fileRefCandidates(el)
  if (candidates.length === 0) return
  await checkPaths(tabId, candidates)
  if (!alive()) return
  // Only what the editor can actually open becomes a link.
  applyFileRefs(el, (path) => knownPath(tabId, path) === true && worktreePathFor(tabId, path) !== null)
}

const Block = memo(function Block({
  html,
  live,
  tabId,
  themeId
}: {
  html: string
  live: boolean
  tabId: string
  themeId: ThemeId
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let alive = true
    const isAlive = (): boolean => alive
    el.innerHTML = withoutPendingImages(html)
    // Still being written: a half-typed fence would be highlighted and thrown
    // away on every token, and half a path is not a path.
    if (live) return

    const fenced = hasTaggedFences(html)
    const images = hasLocalImages(html)
    if (!fenced && !images) {
      void linkFiles(el, tabId, isAlive)
    } else {
      void (async () => {
        let out = html
        try {
          if (fenced) out = await enhanceMarkdownCode(out, themeId)
          const place = images ? locateTab(tabId) : null
          if (place) {
            out = await resolveMarkdownImages(rootImageSources(out, tabId), {
              worktreeId: place.worktreeId,
              mdPath: 'chat.md'
            })
          }
        } catch {
          // One block that fails to enhance stays as plain, safe HTML.
        }
        if (!alive) return
        el.innerHTML = withoutPendingImages(out, true)
        void linkFiles(el, tabId, isAlive)
      })()
    }
    return () => {
      alive = false
    }
  }, [html, live, tabId, themeId])

  return <div ref={ref} />
})
