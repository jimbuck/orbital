import { useDeferredValue, useEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react'
import { ArrowDown, ArrowUp, CaseSensitive, X } from 'lucide-react'
import type { TurnItem } from '@shared/chat'
import { useChat } from '@renderer/lib/chatStore'
import type { ConversationHandle } from './Conversation'
import { clearFindHighlights, findHits, openPathFor, paintFindHighlights } from './find'
import { FOCUS } from './ui'

/**
 * Find within the conversation (Ctrl/Cmd+F while the chat has focus).
 *
 * Looks and behaves like the editor's find widget, minus what a transcript has
 * no use for (replace, whole-word, regex): the same floating bar in the same
 * corner, Enter and Shift+Enter to step, Escape to close.
 *
 * Mounted only while open, so a closed find costs a conversation nothing: no
 * subscription to its items, no observer on its DOM.
 */

const BTN = `flex size-[22px] flex-none items-center justify-center rounded-[6px] text-muted hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted ${FOCUS}`
const NO_ITEMS: TurnItem[] = []

export function ChatFind({
  tabId,
  conversation,
  focusSeq,
  seed,
  onForcedOpen,
  onClose
}: {
  tabId: string
  conversation: RefObject<ConversationHandle | null>
  /** Bumped by each Ctrl+F: a second press re-selects the query. */
  focusSeq: number
  /** Text to search for, set with this `focusSeq` (Find from the right-click menu). */
  seed?: string
  /** The rows the current hit needs open. */
  onForcedOpen: (ids: ReadonlySet<string>) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const items = useChat(tabId, (s) => s?.items ?? NO_ITEMS)
  // Typing stays instant in a conversation of thousands of items; the count catches up.
  const needle = useDeferredValue(query)

  const hits = useMemo(() => findHits(items, needle, caseSensitive), [items, needle, caseSensitive])
  const at = hits.length === 0 ? -1 : Math.min(index, hits.length - 1)
  const current = at === -1 ? null : hits[at]
  const currentKey = current ? `${current.itemId}#${current.nth}` : null
  /** Set when the current hit changes; cleared once the view has been brought to it. */
  const wantsReveal = useRef(false)

  useEffect(() => {
    if (seed) {
      setQuery(seed)
      setIndex(0)
    }
    inputRef.current?.focus()
    inputRef.current?.select()
    // A seed only counts with the press that brought it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSeq])

  // Open whatever the hit is folded inside, and mount it if it is above the window.
  const openPath = useMemo(() => openPathFor(items, current?.itemId ?? null), [items, current?.itemId])
  useEffect(() => {
    onForcedOpen(openPath)
    if (current) conversation.current?.ensureRendered(current.itemId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPath])

  // Paint now, and again whenever the transcript's DOM changes under the
  // highlights: a row opening, markdown being re-injected after highlighting,
  // a reply still streaming.
  useEffect(() => {
    const root = conversation.current?.root()
    if (!root) return
    wantsReveal.current = current !== null
    let frame: number | null = null
    const paint = (): void => {
      frame = null
      const target = paintFindHighlights(root, needle, caseSensitive, current)
      if (target && wantsReveal.current) {
        wantsReveal.current = false
        conversation.current?.reveal(target)
        if (target instanceof HTMLElement) {
          // The page could not show the occurrence itself: point at its row.
          target.classList.remove('chat-row-flash')
          void target.offsetWidth
          target.classList.add('chat-row-flash')
        }
      }
    }
    paint()
    const schedule = (): void => {
      if (frame === null) frame = requestAnimationFrame(paint)
    }
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(schedule)
    observer?.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer?.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
    }
    // `current` is tracked by its key; the object is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needle, caseSensitive, currentKey])

  useEffect(
    () => () => {
      clearFindHighlights()
      onForcedOpen(new Set())
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const step = (forward: boolean): void => {
    if (hits.length === 0) return
    setIndex((at + (forward ? 1 : -1) + hits.length) % hits.length)
  }

  const status = !query ? '' : hits.length === 0 ? 'no results' : `${at + 1} of ${hits.length}`

  return (
    <div
      role="search"
      data-find-skip
      onMouseDown={(e) => e.stopPropagation()}
      className="absolute right-3 top-2 z-20 flex items-center gap-1.5 rounded-[9px] border border-line-strong bg-elev py-1 pl-1.5 pr-1.5 elev-menu"
    >
      <div className="flex w-[210px] items-center gap-0.5 rounded-[6px] border border-line-strong bg-pane py-[1px] pl-1.5 pr-[2px] focus-within:border-accent/60">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              onClose()
            } else if (e.key === 'Enter') {
              e.preventDefault()
              step(!e.shiftKey)
            } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyC') {
              e.preventDefault()
              setCaseSensitive((v) => !v)
            }
          }}
          placeholder="Find in conversation"
          aria-label="Find in conversation"
          spellCheck={false}
          className="allow-select min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-text-2 outline-none placeholder:text-faint"
        />
        <button
          type="button"
          role="switch"
          aria-checked={caseSensitive}
          aria-label="Match case"
          title="Match case (Alt+C)"
          onClick={() => setCaseSensitive((v) => !v)}
          className={`flex size-[20px] flex-none items-center justify-center rounded-[5px] ${
            caseSensitive ? 'bg-accent/15 text-blue ring-1 ring-accent/50' : 'text-muted hover:bg-hover hover:text-text'
          } ${FOCUS}`}
        >
          <CaseSensitive size={14} strokeWidth={1.5} />
        </button>
      </div>
      <span
        aria-live="polite"
        data-testid="chat-find-count"
        className={`w-[64px] flex-none text-right font-mono text-[10.5px] ${query && hits.length === 0 ? 'text-red-2' : 'text-faint'}`}
      >
        {status}
      </span>
      <button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={hits.length === 0} onClick={() => step(false)} className={BTN}>
        <ArrowUp size={13} strokeWidth={1.5} />
      </button>
      <button type="button" aria-label="Next match" title="Next match (Enter)" disabled={hits.length === 0} onClick={() => step(true)} className={BTN}>
        <ArrowDown size={13} strokeWidth={1.5} />
      </button>
      <button type="button" aria-label="Close find" title="Close (Esc)" onClick={onClose} className={BTN}>
        <X size={13} strokeWidth={1.5} />
      </button>
    </div>
  )
}
