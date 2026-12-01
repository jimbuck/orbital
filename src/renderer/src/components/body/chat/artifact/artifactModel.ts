import type { TurnItem } from '@shared/chat'

/**
 * What an artifact item IS, read off its source: which of the four ways it is
 * shown, what to call it, and where it came from. Pure, so the card and the
 * side pane cannot disagree about the same item.
 */

export type ArtifactItem = Extract<TurnItem, { kind: 'artifact' }>

/**
 * How an artifact is shown. `html` is framed, `markdown` is rendered like a
 * message, `url` is never framed (it opens a browser tab), and `empty` is a
 * source with nothing showable in it, which main should never send.
 */
export type ArtifactKind = 'html' | 'markdown' | 'url' | 'empty'

export function artifactKind(item: ArtifactItem): ArtifactKind {
  const { html, markdown, url } = item.source
  // Presence, not truthiness: an empty HTML document is still an HTML artifact.
  if (html !== undefined) return 'html'
  if (markdown !== undefined) return 'markdown'
  if (url) return 'url'
  return 'empty'
}

/** The short name shown in the kind chip. */
export function kindLabel(item: ArtifactItem): string {
  const kind = artifactKind(item)
  if (kind === 'markdown') return 'Markdown'
  if (kind === 'url') return 'Link'
  if (kind === 'empty') return 'Empty'
  // Main wraps an .svg file as an HTML document; it is still an SVG to the user.
  return /\.svg$/i.test(item.source.file ?? '') ? 'SVG' : 'HTML'
}

/** The text "Copy" puts on the clipboard, and what the button calls it. */
export function copyPayload(item: ArtifactItem): { label: string; text: string } | null {
  const { html, markdown, url } = item.source
  if (html !== undefined) return { label: 'Copy HTML', text: html }
  if (markdown !== undefined) return { label: 'Copy Markdown', text: markdown }
  if (url) return { label: 'Copy link', text: url }
  return null
}

const slashes = (p: string): string => p.replace(/\\/g, '/')
const isAbsolute = (p: string): boolean => /^([a-z]:)?\//i.test(slashes(p))

/**
 * `file` as a path relative to the Worktree at `root`, or null when it is not
 * inside it.
 *
 * Only a file in the Worktree is an origin worth showing: it is something the
 * editor can open. Inline artifacts are persisted under Orbital's app data so
 * that publishing has a file to name, and that path means nothing to the user.
 */
export function worktreeRelative(root: string | undefined, file: string | undefined): string | null {
  if (!file) return null
  const path = slashes(file)
  if (!isAbsolute(path)) return path.startsWith('../') ? null : path.replace(/^\.\//, '')
  if (!root) return null
  const base = slashes(root).replace(/\/+$/, '')
  // Drive-letter paths are compared without case, as Windows does.
  const fold = (s: string): string => (/^[a-z]:/i.test(base) ? s.toLowerCase() : s)
  if (!fold(path).startsWith(`${fold(base)}/`)) return null
  return path.slice(base.length + 1) || null
}

/** Only web links are ever opened; main validates the same on the way in. */
export function isWebUrl(url: string | undefined): url is string {
  return !!url && /^https?:\/\//i.test(url)
}

/** A URL without its scheme, for display. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
}
