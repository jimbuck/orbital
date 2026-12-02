import { useCallback, useState, type JSX, type MouseEvent } from 'react'
import { Copy, ExternalLink, FileText, Link, Quote, Search, TextSelect } from 'lucide-react'
import { chatState } from '@renderer/lib/chatStore'
import { shortcutLabel } from '@renderer/lib/platform'
import { ContextMenu, MenuItem, clampMenuPos, type MenuPos } from '../../rail/menu'
import { addToComposer } from './Composer'
import { parseFileRef } from './fileRefs'
import { openFileRef, openUrl } from './tabContext'

/**
 * The conversation's right-click menu: what can be done with the text the
 * user selected, the link or file under the pointer, and the message it is in.
 * Rows that do not apply are left out rather than greyed, except Copy, which
 * stays put (disabled) so the menu's first row is always where the hand expects.
 */

const WIDTH = 236

/** What a right-click landed on. */
export interface ChatMenuTarget {
  /** The selected text, when the selection is inside the conversation. */
  selection: string
  /** An http(s) link under the pointer. */
  url?: string
  /** A file reference under the pointer: a linked path, or a markdown link to a file. */
  file?: { path: string; line?: number }
  /** The message (user or agent) under the pointer, as markdown. */
  message?: string
  /** The element that holds the message, for "select all of it". */
  messageEl?: HTMLElement
}

/** Read the target of a right-click inside `root`. Pure apart from reading the DOM and the chat store. */
export function chatMenuTarget(tabId: string, target: Element, root: Element): ChatMenuTarget {
  const sel = window.getSelection()
  const inside = !!sel && sel.rangeCount > 0 && !sel.isCollapsed && root.contains(sel.getRangeAt(0).commonAncestorContainer)
  const out: ChatMenuTarget = { selection: inside ? sel!.toString() : '' }

  const link = target.closest<HTMLAnchorElement>('a')
  if (link && root.contains(link)) {
    if (link.dataset.fileRef) {
      out.file = { path: link.dataset.fileRef, line: link.dataset.line ? Number(link.dataset.line) : undefined }
    } else {
      const href = link.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) out.url = href
      else if (href && !href.startsWith('#') && !/^[a-z][\w+.-]*:/i.test(href)) {
        let path = href
        try {
          path = decodeURI(href)
        } catch {
          // As written.
        }
        const ref = parseFileRef(path)
        if (ref) out.file = { path: ref.path, line: ref.line }
      }
    }
  }

  const holder = target.closest<HTMLElement>('[data-item-id]')
  const id = holder?.dataset.itemId
  const item = id ? chatState(tabId)?.items.find((i) => i.id === id) : undefined
  if (holder && item?.kind === 'assistant' && item.markdown.trim()) {
    out.message = item.markdown
    out.messageEl = holder
  } else if (holder && item?.kind === 'user' && item.text.trim()) {
    out.message = item.text
    out.messageEl = holder
  }
  return out
}

/** Selected text as a markdown quote, ready to reply under. */
export function asQuote(text: string): string {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/)
  return lines.map((l) => (l.trim() ? `> ${l}` : '>')).join('\n')
}

/** The menu's state and its opener, for the element that holds the conversation. */
export function useChatContextMenu(tabId: string, onFind: (query: string) => void): {
  onContextMenu: (e: MouseEvent<HTMLElement>) => void
  menu: JSX.Element | null
} {
  const [open, setOpen] = useState<{ pos: MenuPos; target: ChatMenuTarget } | null>(null)
  const close = useCallback(() => setOpen(null), [])

  const onContextMenu = (e: MouseEvent<HTMLElement>): void => {
    const el = e.target as Element
    // The composer, find bar and form fields keep the system's own menu.
    if (el.closest('textarea, input, [contenteditable="true"]')) return
    e.preventDefault()
    const target = chatMenuTarget(tabId, el, e.currentTarget)
    const rows = 2 + (target.url ? 2 : 0) + (target.file ? 2 : 0) + (target.message ? 2 : 0) + (target.selection ? 2 : 0)
    setOpen({ pos: clampMenuPos(e, WIDTH, rows * 30 + 24), target })
  }

  let menu: JSX.Element | null = null
  if (open) {
    const t = open.target
    const run = (fn: () => void) => () => {
      fn()
      close()
    }
    const short = t.selection.trim().replace(/\s+/g, ' ')
    const label = short.length > 24 ? `${short.slice(0, 24)}…` : short
    menu = (
      <ContextMenu pos={open.pos} width={WIDTH} onClose={close}>
        {/* Keep the selection: a mousedown on a row would otherwise clear it before the click. */}
        <div onMouseDown={(e) => e.preventDefault()}>
          <MenuItem
            icon={<Copy size={13} strokeWidth={1.5} />}
            label="Copy"
            hint={shortcutLabel('Ctrl+C')}
            disabled={!t.selection}
            onClick={run(() => window.orbital.writeClipboard(t.selection))}
          />
          {t.selection && (
            <>
              <MenuItem
                icon={<Quote size={13} strokeWidth={1.5} />}
                label="Quote in reply"
                onClick={run(() => addToComposer(tabId, `${asQuote(t.selection)}\n\n`))}
              />
              <MenuItem
                icon={<Search size={13} strokeWidth={1.5} />}
                label={`Find “${label}”`}
                onClick={run(() => onFind(short))}
              />
            </>
          )}

          {t.url && (
            <>
              <div className="my-1 h-px bg-soft" />
              <MenuItem
                icon={<ExternalLink size={13} strokeWidth={1.5} />}
                label="Open link"
                onClick={run(() => openUrl(tabId, t.url!, false))}
              />
              <MenuItem
                icon={<Link size={13} strokeWidth={1.5} />}
                label="Copy link address"
                onClick={run(() => window.orbital.writeClipboard(t.url!))}
              />
            </>
          )}

          {t.file && (
            <>
              <div className="my-1 h-px bg-soft" />
              <MenuItem
                icon={<FileText size={13} strokeWidth={1.5} />}
                label="Open file"
                onClick={run(() => void openFileRef(tabId, t.file!))}
              />
              <MenuItem
                icon={<Copy size={13} strokeWidth={1.5} />}
                label="Copy path"
                onClick={run(() => window.orbital.writeClipboard(t.file!.path))}
              />
            </>
          )}

          {t.message && (
            <>
              <div className="my-1 h-px bg-soft" />
              <MenuItem
                icon={<Copy size={13} strokeWidth={1.5} />}
                label="Copy message"
                hint="markdown"
                onClick={run(() => window.orbital.writeClipboard(t.message!))}
              />
              <MenuItem
                icon={<TextSelect size={13} strokeWidth={1.5} />}
                label="Select message"
                onClick={run(() => {
                  const sel = window.getSelection()
                  if (!sel || !t.messageEl) return
                  sel.removeAllRanges()
                  const range = document.createRange()
                  range.selectNodeContents(t.messageEl)
                  sel.addRange(range)
                })}
              />
            </>
          )}
        </div>
      </ContextMenu>
    )
  }
  return { onContextMenu, menu }
}
