import type { MouseEvent, ReactNode } from 'react'
import { Check, CloudUpload, Copy, ExternalLink, FileCode2, Globe, ShieldCheck } from 'lucide-react'
import { Spinner } from '@renderer/lib/status'
import { displayUrl, isWebUrl, kindLabel, artifactKind, copyPayload, type ArtifactItem } from './artifactModel'
import { openOrigin, openWebUrl, useCopy, type PublishState, type TabPlace } from './artifactHooks'

/**
 * The pieces the inline card and the side pane share, so an artifact has one
 * set of controls that look and read the same in both places.
 */

export const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** A square icon button, sized for a dense header strip. */
export function IconAction({
  label,
  onClick,
  children,
  size = 'sm'
}: {
  /** The accessible name, and the tooltip. */
  label: string
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
  size?: 'sm' | 'md'
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex ${size === 'md' ? 'size-7' : 'size-6'} flex-none items-center justify-center rounded text-text-3 hover:bg-hover hover:text-text ${FOCUS}`}
    >
      {children}
    </button>
  )
}

/**
 * What kind of thing this is. On a framed artifact it also carries the shield:
 * the one place the card says the content is contained, for anyone wondering
 * what a page written by an agent can reach.
 */
export function KindChip({ item }: { item: ArtifactItem }): JSX.Element {
  const framed = artifactKind(item) === 'html'
  return (
    <span
      title={framed ? 'Runs in a sandbox: no network, and no access to Orbital or your files.' : undefined}
      className="inline-flex flex-none items-center gap-1 rounded-chip bg-hover px-1.5 py-0.5 text-[10px] font-bold text-dim"
    >
      {framed && <ShieldCheck size={10} strokeWidth={2} aria-hidden />}
      {kindLabel(item)}
    </span>
  )
}

/** Copy the artifact's source (or its link). Shows a tick once it has. */
export function CopyAction({ item, size }: { item: ArtifactItem; size?: 'sm' | 'md' }): JSX.Element | null {
  const { copied, copy } = useCopy()
  const payload = copyPayload(item)
  if (!payload) return null
  return (
    <IconAction label={copied ? 'Copied' : payload.label} onClick={() => copy(payload.text)} size={size}>
      {copied ? (
        <Check size={13} strokeWidth={1.75} className="text-green-2" />
      ) : (
        <Copy size={13} strokeWidth={1.5} />
      )}
    </IconAction>
  )
}

/**
 * Publish to claude.ai. A labelled button, not an icon: unlike its neighbours
 * it leaves the machine, and it does so by sending the session a message, so
 * it should say what it is before it is pressed.
 */
export function PublishAction({ state, onPublish }: { state: PublishState; onPublish: () => void }): JSX.Element {
  const pending = state.status === 'pending'
  return (
    <button
      type="button"
      onClick={onPublish}
      disabled={pending}
      title="Asks this session to publish the artifact to claude.ai with its own login. The link comes back here."
      className={`inline-flex h-6 flex-none items-center gap-1.5 rounded px-2 text-[11px] font-semibold text-text-3 hover:bg-hover hover:text-text disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-text-3 ${FOCUS}`}
    >
      {pending ? (
        <Spinner className="text-[12px] text-working" />
      ) : (
        <CloudUpload size={13} strokeWidth={1.5} aria-hidden />
      )}
      {pending ? 'Publishing…' : 'Publish'}
    </button>
  )
}

/**
 * A web link shown as text: click for an Orbital browser tab, Ctrl/Cmd-click
 * for the OS browser. `external` sends every click to the OS browser.
 */
function WebLink({
  url,
  place,
  external = false,
  className = ''
}: {
  url: string
  place: TabPlace | null
  external?: boolean
  className?: string
}): JSX.Element {
  const hint = external ? 'Opens in your browser' : 'Click to open in a browser tab, Ctrl/Cmd-click for your browser'
  return (
    <button
      type="button"
      onClick={(e) => openWebUrl(url, place, external || e.ctrlKey || e.metaKey)}
      title={`${url}
${hint}`}
      className={`min-w-0 truncate rounded-sm font-mono text-blue hover:underline ${FOCUS} ${className}`}
    >
      {displayUrl(url)}
    </button>
  )
}

/** Whether {@link ArtifactMeta} has anything to say, for the caller deciding to draw a footer. */
export function hasArtifactMeta(item: ArtifactItem, origin: string | null, publish: PublishState): boolean {
  return !!origin || isWebUrl(item.publishedUrl) || publish.status === 'error'
}

/**
 * Where the artifact came from and where it went: the Worktree file it was
 * read from, the claude.ai link once published, and a publish that failed.
 * Null when there is none of those, so a card with nothing to add has no
 * footer at all.
 */
export function ArtifactMeta({
  item,
  origin,
  place,
  publish
}: {
  item: ArtifactItem
  /** Worktree-relative path of the source file, when it is one the editor can open. */
  origin: string | null
  place: TabPlace | null
  publish: PublishState
}): JSX.Element | null {
  const { copied, copy } = useCopy()
  const published = isWebUrl(item.publishedUrl) ? item.publishedUrl : null
  if (!hasArtifactMeta(item, origin, publish)) return null
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 py-1.5 text-[11px]">
      {origin && (
        <div className="flex min-w-0 items-center gap-1.5 text-dim">
          <FileCode2 size={12} strokeWidth={1.5} className="flex-none" aria-hidden />
          {place ? (
            <button
              type="button"
              onClick={() => openOrigin(origin, place)}
              title={`Open ${origin} in the editor`}
              className={`min-w-0 truncate rounded-sm font-mono text-text-3 hover:text-text hover:underline ${FOCUS}`}
            >
              {origin}
            </button>
          ) : (
            <span className="min-w-0 truncate font-mono text-text-3">{origin}</span>
          )}
        </div>
      )}
      {published && (
        <div className="flex min-w-0 items-center gap-1.5 text-dim">
          <Globe size={12} strokeWidth={1.5} className="flex-none text-green-2" aria-hidden />
          <span className="flex-none">Published</span>
          {/* The OS browser, always: a published artifact is private, so it only
              opens where the user is signed in to claude.ai, and Orbital must
              not become the place they sign in (PROPOSAL, the subscription question). */}
          <WebLink url={published} place={place} external />
          <button
            type="button"
            aria-label={copied ? 'Copied' : 'Copy published link'}
            title={copied ? 'Copied' : 'Copy published link'}
            onClick={() => copy(published)}
            className={`flex size-5 flex-none items-center justify-center rounded text-dim hover:bg-hover hover:text-text ${FOCUS}`}
          >
            {copied ? <Check size={11} strokeWidth={1.75} className="text-green-2" /> : <Copy size={11} strokeWidth={1.5} />}
          </button>
        </div>
      )}
      {publish.status === 'error' && (
        <div role="alert" className="text-red-2 text-pretty">
          Not published. {publish.message}
        </div>
      )}
    </div>
  )
}

/**
 * A URL artifact. Never framed: a remote page in the conversation would be a
 * network request the user did not make, inside a surface that promises none.
 * It is a link, with the one thing to do about it.
 */
export function LinkBody({ url, place }: { url: string | undefined; place: TabPlace | null }): JSX.Element {
  if (!isWebUrl(url)) {
    return <div className="px-3 py-3 text-[12px] text-dim">This link can&apos;t be opened here.</div>
  }
  return (
    <div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
      <WebLink url={url} place={place} className="flex-1 text-left text-[11.5px]" />
      <button
        type="button"
        onClick={(e) => openWebUrl(url, place, e.ctrlKey || e.metaKey)}
        className={`inline-flex h-7 flex-none items-center gap-1.5 rounded-btn border border-line-2 bg-hover px-2.5 text-[11.5px] font-semibold text-text-2 hover:bg-panel-2 ${FOCUS}`}
      >
        <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
        Open in browser tab
      </button>
    </div>
  )
}
