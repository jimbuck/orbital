import { useRef, useState, type KeyboardEvent } from 'react'
import { RotateCw, X } from 'lucide-react'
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

/**
 * An artifact docked beside the conversation: the same content as its card,
 * given the whole height. The toolbar follows the browser tab's (a 36px bar
 * of 28px buttons), since this is the same kind of surface: a page, with a
 * few things to do to it.
 *
 * Keyboard: Escape pressed in the pane's own chrome closes it. Inside the
 * frame, keys belong to the artifact, so the first Escape only brings focus
 * back out to the pane (see ArtifactFrame); a second one closes.
 */
export function ArtifactPane({
  tabId,
  item,
  canPublish,
  onClose,
  onReload
}: {
  /** The tab the pane is in: a chat tab, or an `artifact` tab of its own. */
  tabId: string
  item: ArtifactItem
  /** The session can publish to claude.ai (ChatCapabilities.publish). */
  canPublish: boolean
  /** Docked beside a chat: how to undock. A tab of its own has its strip's close instead. */
  onClose?(): void
  /** Read the content afresh too (a tab re-reads its file); Reload then shows for markdown as well. */
  onReload?(): void
}): JSX.Element {
  const kind = artifactKind(item)
  const place = useTabPlace(tabId)
  const { state: publishState, publish } = usePublish(tabId, item)
  const rootRef = useRef<HTMLElement>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const showable = kind === 'html' || kind === 'markdown'
  const origin = worktreeRelative(place?.root, item.source.file)
  const hasFooter = hasArtifactMeta(item, origin, publishState)

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key !== 'Escape' || e.defaultPrevented || !onClose) return
    e.stopPropagation()
    onClose()
  }

  return (
    <section
      ref={rootRef}
      // Focusable from script only: where focus lands when Escape leaves the frame.
      tabIndex={-1}
      aria-label={`Artifact: ${item.title}`}
      onKeyDown={onKeyDown}
      className={`flex h-full min-h-0 w-full flex-col bg-pane ${FOCUS}`}
    >
      <header className="flex h-9 flex-none items-center gap-2 border-b border-line bg-bar pl-3 pr-2">
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-text-2" title={item.title}>
          {item.title}
        </span>
        <KindChip item={item} />
        <div className="ml-auto flex flex-none items-center gap-1">
          {canPublish && showable && !item.publishedUrl && <PublishAction state={publishState} onPublish={publish} />}
          {(kind === 'html' || (onReload && kind === 'markdown')) && (
            <IconAction
              label="Reload"
              onClick={() => {
                onReload?.()
                setReloadNonce((n) => n + 1)
              }}
              size="md"
            >
              <RotateCw size={14} strokeWidth={1.5} />
            </IconAction>
          )}
          <CopyAction item={item} size="md" />
          {onClose && (
            <IconAction label="Close artifact" onClick={onClose} size="md">
              <X size={15} strokeWidth={1.5} />
            </IconAction>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1">
        {kind === 'html' && (
          <ArtifactFrame
            html={item.source.html ?? ''}
            title={item.title}
            fit="fill"
            reloadNonce={reloadNonce}
            onEscape={() => rootRef.current?.focus()}
          />
        )}
        {kind === 'markdown' && (
          <div className="h-full overflow-y-auto px-5 py-4">
            <ChatMarkdown markdown={item.source.markdown ?? ''} tabId={tabId} />
          </div>
        )}
        {kind === 'url' && <LinkBody url={item.source.url} place={place} />}
        {kind === 'empty' && <div className="px-3 py-3 text-[12px] text-dim">There is nothing in this artifact to show.</div>}
      </div>

      {hasFooter && (
        <footer className="flex flex-none items-start border-t border-line px-3">
          <ArtifactMeta item={item} origin={origin} place={place} publish={publishState} />
        </footer>
      )}
    </section>
  )
}
