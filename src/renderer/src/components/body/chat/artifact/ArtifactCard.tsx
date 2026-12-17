import { useLayoutEffect, useRef, useState } from 'react'
import { AppWindow } from 'lucide-react'
import { ChatMarkdown } from '../ChatMarkdown'
import { ArtifactFrame } from './ArtifactFrame'
import {
  ArtifactMeta,
  CopyAction,
  FOCUS,
  IconAction,
  KindChip,
  LinkBody,
  PublishAction,
  hasArtifactMeta
} from './ArtifactChrome'
import { usePublish, useTabPlace } from './artifactHooks'
import { artifactKind, worktreeRelative, type ArtifactItem } from './artifactModel'

/** Tallest an inline preview gets before it is clipped. Roughly a third of a pane: enough to read, not enough to bury the conversation. */
export const CARD_MAX_HEIGHT = 420
/** Tallest "Show all" makes it. Past this the frame scrolls, and the side pane is the better place. */
export const CARD_EXPANDED_MAX_HEIGHT = 2400

/**
 * An artifact, inline in the conversation: a strip naming it, then the thing
 * itself, live.
 *
 * The preview is the content, so it gets the room and the chrome stays one
 * 32px strip. An HTML artifact is drawn at its own height (the frame reports
 * it) up to {@link CARD_MAX_HEIGHT}; past that it is clipped under a fade, and
 * while clipped it does not scroll, so wheeling down the conversation is never
 * caught by an artifact on the way past. "Show all" and "Open in tab" are the
 * two ways to the rest.
 */
export function ArtifactCard({
  tabId,
  item,
  canPublish,
  onOpenArtifact
}: {
  tabId: string
  item: ArtifactItem
  /** The session can publish to claude.ai (ChatCapabilities.publish). */
  canPublish: boolean
  /** Show this artifact in a tab of its own. */
  onOpenArtifact(id: string): void
}): JSX.Element {
  const kind = artifactKind(item)
  const place = useTabPlace(tabId)
  const { state: publishState, publish } = usePublish(tabId, item)
  const rootRef = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  // How tall the content wants to be, whichever way it is measured.
  const [contentHeight, setContentHeight] = useState(0)

  const showable = kind === 'html' || kind === 'markdown'
  const overflowing = showable && contentHeight > CARD_MAX_HEIGHT
  const clipped = overflowing && !expanded
  const origin = worktreeRelative(place?.root, item.source.file)

  const hasFooter = overflowing || hasArtifactMeta(item, origin, publishState)

  return (
    <section
      ref={rootRef}
      // Focusable from script only: where focus lands when Escape leaves the frame.
      tabIndex={-1}
      aria-label={`Artifact: ${item.title}`}
      // shrink-0: clipping its corners makes this a flex item that may shrink
      // to nothing, and a conversation laid out as a flex column would crush it.
      className={`shrink-0 overflow-hidden rounded-card border border-line-2 bg-pane ${FOCUS}`}
    >
      <header className="flex h-8 items-center gap-2 border-b border-line bg-bar pl-3 pr-1.5">
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-text-2" title={item.title}>
          {item.title}
        </span>
        <KindChip item={item} />
        <div className="ml-auto flex flex-none items-center gap-0.5">
          {canPublish && showable && !item.publishedUrl && <PublishAction state={publishState} onPublish={publish} />}
          <CopyAction item={item} />
          {showable && (
            <IconAction label="Open in tab" onClick={() => onOpenArtifact(item.id)}>
              <AppWindow size={13} strokeWidth={1.5} />
            </IconAction>
          )}
        </div>
      </header>

      {kind === 'html' && (
        <div className="relative">
          <ArtifactFrame
            html={item.source.html ?? ''}
            title={item.title}
            fit="content"
            maxHeight={expanded ? CARD_EXPANDED_MAX_HEIGHT : CARD_MAX_HEIGHT}
            // Only while clipped: a card that fits may still be wider than its
            // column, and then it needs its horizontal scrollbar.
            scrollable={!clipped}
            onContentHeight={setContentHeight}
            onEscape={() => rootRef.current?.focus()}
          />
          {clipped && <Fade />}
        </div>
      )}
      {kind === 'markdown' && (
        <MarkdownPreview
          markdown={item.source.markdown ?? ''}
          tabId={tabId}
          clipped={clipped}
          onContentHeight={setContentHeight}
        />
      )}
      {kind === 'url' && <LinkBody url={item.source.url} place={place} />}
      {kind === 'empty' && <div className="px-3 py-3 text-[12px] text-dim">There is nothing in this artifact to show.</div>}

      {hasFooter && (
        <footer className="flex items-start gap-3 border-t border-line px-3">
          <ArtifactMeta item={item} origin={origin} place={place} publish={publishState} />
          {overflowing && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className={`ml-auto flex-none rounded-sm py-1.5 text-[11px] font-semibold text-text-3 hover:text-text ${FOCUS}`}
            >
              {expanded ? 'Show less' : 'Show all'}
            </button>
          )}
        </footer>
      )}
    </section>
  )
}

/**
 * The fade over a clipped preview's last lines. Inline style, not a gradient
 * utility: the colour has to follow the theme at runtime, and Tailwind bakes
 * some colour expressions at build time.
 */
function Fade(): JSX.Element {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
      style={{ background: 'linear-gradient(to top, var(--color-pane), transparent)' }}
    />
  )
}

/** A markdown artifact, rendered like a message and clipped like a frame. */
function MarkdownPreview({
  markdown,
  tabId,
  clipped,
  onContentHeight
}: {
  markdown: string
  tabId: string
  clipped: boolean
  onContentHeight: (height: number) => void
}): JSX.Element {
  const contentRef = useRef<HTMLDivElement>(null)

  // Here the content is in Orbital's own DOM, so its height is simply read.
  // It moves after the first paint too (code is highlighted and diagrams drawn
  // asynchronously), hence the observer where there is one.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const measure = (): void => onContentHeight(el.scrollHeight)
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [markdown, onContentHeight])

  return (
    <div className="relative">
      <div className="overflow-hidden" style={clipped ? { maxHeight: CARD_MAX_HEIGHT } : undefined}>
        <div ref={contentRef} className="px-4 py-3">
          <ChatMarkdown markdown={markdown} tabId={tabId} />
        </div>
      </div>
      {clipped && <Fade />}
    </div>
  )
}
