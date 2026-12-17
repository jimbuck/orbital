import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode
} from 'react'
import { ArrowDown } from 'lucide-react'
import type { TurnItem, TurnUsage } from '@shared/chat'
import { useChat, type ChatTurn } from '@renderer/lib/chatStore'
import { Spinner } from '@renderer/lib/status'
import { renderBlock, type BlockContext } from './Blocks'
import { blockItemIds, buildBlocks, reconcile, type Block } from './rows'
import { CHAT_COLUMN, CHAT_SCROLL_GUTTER, FOCUS, ForcedOpenContext } from './ui'

/**
 * The scrolling transcript.
 *
 * WINDOWING. A history rebuilt from a long session can be thousands of items.
 * Only a run of blocks is mounted: the tail to begin with, and a page more each
 * time the view nears an edge of what is there (holding the view still when the
 * page goes in above). There is no measuring of row heights and no recycling,
 * so what a conversation costs on screen is bounded by how far you have
 * actually read. Find reaches the rest through `ensureRendered`, which moves
 * the window to a far-off hit instead of mounting everything on the way.
 *
 * FOLLOWING. While the view is at the bottom it stays there as the reply
 * grows. Scrolling up lets go at once (the wheel is read directly, so a single
 * notch is enough and the next token does not yank the view back), and a
 * button brings it back.
 */

/** Blocks mounted to begin with, and how many more each trip to the top adds. */
const WINDOW = 60
const PAGE = 60
/** Blocks kept above a hit that find jumps to, so it does not land against the top edge. */
const JUMP_LEAD = 12
/** Distance from the top (px) at which earlier blocks are mounted. */
const LOAD_ABOVE_PX = 500
/** Within this of the bottom still counts as "at the bottom". */
const STICK_PX = 28

const NO_ITEMS: TurnItem[] = []

export interface ConversationHandle {
  /** Mount the block holding `itemId` if it is above the window. */
  ensureRendered: (itemId: string) => void
  /** Scroll so `target` sits comfortably in view, and stop following the tail. */
  reveal: (target: Range | HTMLElement) => void
  root: () => HTMLElement | null
  focus: () => void
}

function tokens(n: number | undefined): string | null {
  if (n === undefined) return null
  if (n < 1000) return String(n)
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** "est. $0.04" on a subscription, where the figure is what the turn WOULD cost at API prices. */
export function costLabel(usage: TurnUsage | undefined, billing: string | undefined): string | null {
  if (usage?.costUsd === undefined) return null
  const amount = usage.costUsd < 0.01 && usage.costUsd > 0 ? '<$0.01' : `$${usage.costUsd.toFixed(2)}`
  return billing === 'api-key' ? amount : `est. ${amount}`
}

function Elapsed({ since }: { since: number }): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return <span className="font-mono text-[10.5px] text-faint">{duration(now - since)}</span>
}

/** The line under the last block: what the turn is doing, or how it ended. */
function TurnStatus({ turn, waiting, billing }: { turn: ChatTurn | null; waiting: boolean; billing: string | undefined }): JSX.Element | null {
  if (!turn) return null
  if (turn.state === 'running') {
    return (
      <div className="flex min-h-[24px] items-center gap-2 pl-[2px] text-[11.5px]">
        {waiting ? (
          <span className="relative mx-[1px] inline-block size-[8px] flex-none rounded-full bg-amber" />
        ) : (
          <Spinner className="text-[10px] text-working" />
        )}
        {/* Baseline-aligned so the smaller mono timer sits on the label's text line. */}
        <span className={`flex items-baseline gap-2 ${waiting ? '' : 'ml-[6px]'}`}>
          {waiting ? (
            <span className="font-semibold text-amber-2">Waiting for your answer</span>
          ) : (
            <span className="font-semibold text-text-3">Working</span>
          )}
          {turn.startedAt !== undefined && <Elapsed since={turn.startedAt} />}
        </span>
      </div>
    )
  }
  if (turn.state === 'error') {
    return (
      <div role="alert" className="w-fit max-w-full rounded-btn border border-red/25 bg-red/[0.07] px-2.5 py-1.5 text-[12px] leading-[1.5] text-red-2">
        <span className="font-semibold">The turn failed.</span> <span className="allow-select">{turn.error ?? 'No reason was given.'}</span>
      </div>
    )
  }
  const u = turn.usage
  const parts: string[] = []
  if (u?.durationMs !== undefined) parts.push(duration(u.durationMs))
  const tin = tokens(u?.inputTokens)
  const tout = tokens(u?.outputTokens)
  // A turn stopped before the model answered reports zeros: nothing to say.
  if (tin && tout && (u?.inputTokens || u?.outputTokens)) parts.push(`${tin} in, ${tout} out`)
  const cost = costLabel(u, billing)
  if (cost) parts.push(cost)
  // A turn that ended cleanly with nothing known about it needs no epitaph.
  if (turn.state === 'done' && parts.length === 0) return null
  return (
    <div className="flex min-h-[20px] items-center gap-2 font-mono text-[10.5px] text-faint">
      <span className={turn.state === 'interrupted' ? 'font-sans text-[11.5px] font-semibold text-amber-2' : ''}>
        {turn.state === 'interrupted' ? 'Stopped' : 'Done'}
      </span>
      {parts.map((p) => (
        <span key={p}>{p}</span>
      ))}
    </div>
  )
}

/**
 * The message Edit and Delete can take back, if any: the last one the human
 * sent, once the turn it started was stopped or failed and nothing is waiting
 * on an answer. A finished turn's message stays put (Fork is the way to try
 * again from an earlier point).
 */
export function takeBackTarget(items: readonly TurnItem[], turn: ChatTurn | null, waiting: boolean, canFork: boolean): string | null {
  if (!canFork || waiting || !turn || (turn.state !== 'interrupted' && turn.state !== 'error')) return null
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'user' && !item.parentId && (!item.origin || item.origin === 'human')) return item.id
  }
  return null
}

export const Conversation = forwardRef<
  ConversationHandle,
  {
    tabId: string
    active: boolean
    /** Rows find needs open (see ForcedOpenContext). */
    forcedOpen: ReadonlySet<string>
    onOpenArtifact: (artifactId: string) => void
    /** Shown in place of the transcript while there is nothing in it. */
    empty: ReactNode
  }
>(function Conversation({ tabId, active, forcedOpen, onOpenArtifact, empty }, ref): JSX.Element {
  const items = useChat(tabId, (s) => s?.items ?? NO_ITEMS)
  const turn = useChat(tabId, (s) => s?.turn ?? null)
  const waiting = useChat(tabId, (s) => (s?.requests.length ?? 0) > 0)
  const canPublish = useChat(tabId, (s) => s?.session.capabilities.publish ?? false)
  const canFork = useChat(tabId, (s) => s?.session.capabilities.fork ?? false)
  const billing = useChat(tabId, (s) => s?.session.billing)

  const prevBlocks = useRef<Block[]>([])
  const blocks = useMemo(() => {
    prevBlocks.current = reconcile(prevBlocks.current, buildBlocks(items))
    return prevBlocks.current
  }, [items])

  /* ---- The window ---------------------------------------------------- */
  // Blocks `first` up to `end` are mounted. `last === null` means "through the
  // tail", the normal state: new blocks appear as they arrive. Find can move
  // the window somewhere else entirely, and then `last` pins its lower edge.
  // The window belongs to the conversation it was computed for (its first
  // block's key): a reset, or the first load, starts a new one at the tail.
  const anchor = blocks[0]?.key ?? null
  const [win, setWin] = useState<{ anchor: string | null; first: number; last: number | null }>({
    anchor: null,
    first: 0,
    last: null
  })
  let first = win.first
  let pinned = win.last
  if (win.anchor !== anchor) {
    first = Math.max(0, blocks.length - WINDOW)
    pinned = null
    setWin({ anchor, first, last: null })
  }
  first = Math.min(first, Math.max(0, blocks.length - 1))
  const end = pinned === null ? blocks.length : Math.min(blocks.length, Math.max(pinned, first + 1))
  const atTail = end === blocks.length

  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  // Set just before earlier blocks are mounted, so the layout effect can put
  // the view back where it was.
  const prepend = useRef<{ height: number; top: number } | null>(null)
  // Set by "Jump to latest" when the window itself has to move back to the tail.
  const landAtBottom = useRef(false)

  const showEarlier = (to?: number): void => {
    const el = scrollerRef.current
    if (first === 0) return
    if (el) prepend.current = { height: el.scrollHeight, top: el.scrollTop }
    setWin({ anchor, first: Math.max(0, Math.min(to ?? first - PAGE, first - 1)), last: pinned })
  }

  const showLater = (): void => {
    if (atTail) return
    const next = end + PAGE
    setWin({ anchor, first, last: next >= blocks.length ? null : next })
  }

  useLayoutEffect(() => {
    const el = scrollerRef.current
    const saved = prepend.current
    prepend.current = null
    if (el && saved) el.scrollTop = saved.top + (el.scrollHeight - saved.height)
    if (el && landAtBottom.current) {
      landAtBottom.current = false
      el.scrollTop = el.scrollHeight
    }
  }, [first, end])

  /* ---- Following the tail --------------------------------------------- */
  // The bottom of the page is only "the latest" while the window reaches the tail.
  const tailMounted = useRef(true)
  tailMounted.current = atTail
  const toBottom = (): void => {
    const el = scrollerRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  useEffect(() => {
    const content = contentRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // Hidden tabs report no size; there is nothing to follow until shown.
      if (stuck.current && tailMounted.current && (scrollerRef.current?.clientHeight ?? 0) > 0) toBottom()
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [])

  // A tab that comes back into view was laid out at zero height while hidden.
  useLayoutEffect(() => {
    if (active && stuck.current) toBottom()
  }, [active])

  const onScroll = (): void => {
    const el = scrollerRef.current
    if (!el || el.clientHeight === 0) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    const bottom = gap <= STICK_PX
    // Arriving at the bottom re-attaches; leaving it is the wheel's call (below)
    // or a jump far enough that it was plainly meant.
    if (bottom && atTail) stuck.current = true
    else if (gap > 160) stuck.current = false
    setAtBottom(bottom || stuck.current)
    if (el.scrollTop < LOAD_ABOVE_PX && first > 0 && !prepend.current) showEarlier()
    else if (gap < LOAD_ABOVE_PX && !atTail) showLater()
  }

  const letGo = (): void => {
    stuck.current = false
    const el = scrollerRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight > STICK_PX) setAtBottom(false)
  }

  /* ---- Reaching into it ------------------------------------------------ */
  const blockOfItem = useMemo(() => {
    const map = new Map<string, number>()
    blocks.forEach((b, i) => {
      for (const id of blockItemIds(b)) map.set(id, i)
    })
    return map
  }, [blocks])

  useImperativeHandle(
    ref,
    () => ({
      ensureRendered: (itemId) => {
        const at = blockOfItem.get(itemId)
        if (at === undefined || (at >= first && at < end)) return
        stuck.current = false
        // Close by: grow the window to it, holding the view still. Far away:
        // move the window there, rather than mount everything in between.
        if (at < first && first - at <= PAGE) showEarlier(Math.max(0, at - 4))
        else {
          const to = at + WINDOW
          setWin({ anchor, first: Math.max(0, at - JUMP_LEAD), last: to >= blocks.length ? null : to })
        }
      },
      reveal: (target) => {
        const el = scrollerRef.current
        // (A Range has no box to measure in a test DOM.)
        if (!el || typeof target.getBoundingClientRect !== 'function') return
        stuck.current = false
        const box = target.getBoundingClientRect()
        const view = el.getBoundingClientRect()
        // Already comfortably visible: leave the view alone.
        if (box.top >= view.top + 48 && box.bottom <= view.bottom - 48) return
        el.scrollTop += box.top - view.top - view.height / 3
        setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX)
      },
      root: () => scrollerRef.current,
      focus: () => scrollerRef.current?.focus()
    }),
    // `showEarlier` closes over the window, which is what it needs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blockOfItem, first, end, anchor]
  )

  const takeBackId = useMemo(() => takeBackTarget(items, turn, waiting, canFork), [items, turn, waiting, canFork])
  const ctx = useMemo<BlockContext>(
    () => ({ tabId, canPublish, onOpenArtifact, canFork, takeBackId }),
    [tabId, canPublish, onOpenArtifact, canFork, takeBackId]
  )
  const running = turn?.state === 'running'
  const lastIndex = blocks.length - 1

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={scrollerRef}
        // Focusable so a click in the transcript gives the chat keyboard focus
        // (Ctrl+F, PageUp/PageDown) without landing in the composer.
        tabIndex={0}
        role="log"
        aria-label="Conversation"
        aria-live="off"
        onScroll={onScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) letGo()
        }}
        onKeyDown={(e) => {
          if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') letGo()
        }}
        className={`h-full overflow-y-auto overflow-x-hidden outline-none [overflow-anchor:none] ${CHAT_SCROLL_GUTTER}`}
      >
        <div ref={contentRef} className={`flex flex-col gap-3 pb-6 pt-4 ${CHAT_COLUMN}`}>
          {blocks.length === 0 && !running ? (
            empty
          ) : (
            <ForcedOpenContext.Provider value={forcedOpen}>
              {first > 0 && (
                <button
                  type="button"
                  onClick={() => showEarlier()}
                  className={`self-start rounded-[6px] px-2 py-1 text-[11.5px] font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
                >
                  Show earlier messages ({first} more)
                </button>
              )}
              {blocks.slice(first, end).map((block, i) => renderBlock(block, ctx, first + i < lastIndex || !running))}
              {atTail ? (
                <TurnStatus turn={turn} waiting={waiting} billing={billing} />
              ) : (
                <button
                  type="button"
                  onClick={showLater}
                  className={`self-start rounded-[6px] px-2 py-1 text-[11.5px] font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
                >
                  Show later messages ({blocks.length - end} more)
                </button>
              )}
            </ForcedOpenContext.Provider>
          )}
        </div>
      </div>
      {(!atBottom || !atTail) && (
        <button
          type="button"
          onClick={() => {
            stuck.current = true
            setAtBottom(true)
            if (atTail) toBottom()
            else {
              // The tail is not mounted: bring the window back to it first.
              landAtBottom.current = true
              setWin({ anchor, first: Math.max(0, blocks.length - WINDOW), last: null })
            }
          }}
          className={`absolute bottom-3 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-elev pl-2.5 pr-3 text-[11.5px] font-semibold text-text-2 elev-menu hover:text-text ${FOCUS}`}
        >
          <ArrowDown size={13} strokeWidth={1.75} />
          {running ? 'Follow the reply' : 'Jump to latest'}
        </button>
      )}
    </div>
  )
})
