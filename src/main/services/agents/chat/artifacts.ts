/**
 * Artifact plumbing for the chat view's Orbital MCP server (orbital-mcp.ts):
 * turning a `show_artifact` call into an `artifact` TurnItem, the path rules for
 * `open_file`, and the fixed prompt texts.
 *
 * Main never renders, executes or fetches artifact content. It only reads local
 * files the agent names (inside the tab's cwd, size-capped) and hands the text to
 * the renderer, which frames HTML sandboxed. URL artifacts are passed through
 * untouched for the renderer to open in a browser tab.
 *
 * Publishing (PROPOSAL.md Decisions §3): Orbital never talks to claude.ai. The
 * "Publish" action sends `publishInstruction(item)` as a user turn, and Claude
 * Code publishes the file with its own tooling and login. So every html or
 * markdown artifact needs a file on disk: a `file` artifact already has one, and
 * inline content is persisted under Orbital's app data (`persistDir`) with that
 * path recorded as `source.file`. Only if that write fails does the instruction
 * fall back to asking the session to write the file itself first.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ArtifactSource, TurnItem } from '@shared/chat'

export type ArtifactItem = Extract<TurnItem, { kind: 'artifact' }>

/** Largest file or inline body show_artifact accepts. The renderer frames it whole. */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024
export const MAX_TITLE_LENGTH = 200

/** Appended to the session's system prompt, so it costs tokens every turn: keep it short. */
export const ARTIFACT_GUIDANCE = [
  'Orbital tools (MCP server "orbital"):',
  '- show_artifact: show the user something they would rather look at than read as text, such as a visual, diagram, chart, rich report or HTML page. Pass exactly one of html, file (a .html, .htm, .md or .svg path in the workspace), url or markdown. Write HTML as one self-contained document with inline CSS and JS. It renders locally in a sandboxed frame with no access to the app, so do not rely on remote assets. The user sees it, so do not repeat its content in your reply. It is themed to match the app: color-scheme is set and CSS variables such as --color-pane, --color-text, --color-muted, --color-line, --color-accent, --font-sans and --font-mono are defined, so use them instead of hard-coded colors.',
  '- open_file: open a file in front of the user, in the workspace or anywhere else on disk.',
  '- open_wizard: walk the user through steps only they can do (dashboards, credentials, CI secrets) in a tab that keeps their progress.'
].join('\n')

/**
 * The user turn that asks the session to publish an artifact to claude.ai with
 * Claude Code's own artifact tool. The reply is asked to carry the link on its
 * own line so the caller can pick it out.
 */
export function publishInstruction(item: ArtifactItem): string {
  const title = JSON.stringify(item.title)
  const reply = 'Reply with only the artifact link on its own line, or one line saying why it could not be published.'
  if (item.source.file) {
    return [
      `Publish the artifact ${title} to claude.ai with your own artifact publishing tool.`,
      `The content is in this file: ${item.source.file}`,
      'Read the file first and publish it unchanged as a private artifact.',
      reply
    ].join('\n')
  }
  if (item.source.url) {
    return [
      `Publish the artifact ${title} to claude.ai with your own artifact publishing tool.`,
      `It is the page at ${item.source.url}. If you cannot publish a URL directly, say so instead of recreating the page.`,
      reply
    ].join('\n')
  }
  const ext = item.source.markdown !== undefined && item.source.html === undefined ? 'md' : 'html'
  return [
    `Publish the artifact ${title} (the one you showed with show_artifact) to claude.ai with your own artifact publishing tool.`,
    `First write its exact content to .orbital/artifacts/${item.id}.${ext} under the working directory, then publish that file unchanged as a private artifact.`,
    reply
  ].join('\n')
}

export interface ShowArtifactArgs {
  /** Optional: a call made before the tool's schema was loaded often leaves it out. */
  title?: string
  html?: string
  file?: string
  url?: string
  markdown?: string
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** realpath when the path exists, else the plain resolved path (so a missing file still gets an inside/outside answer). */
function real(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return resolve(p)
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))
}

/**
 * Resolve `p` against `cwd` and confirm it stays inside it, following symlinks
 * so a link inside the worktree can't point the agent's read outside it.
 */
export function resolveInside(cwd: string, p: string): Result<string> {
  if (!p || p.includes('\0')) return { ok: false, error: 'Invalid path.' }
  const abs = resolve(cwd, p)
  if (!isInside(real(cwd), real(abs))) {
    return { ok: false, error: `Path is outside the workspace (${cwd}): ${p}` }
  }
  return { ok: true, value: abs }
}

function wrapSvg(svg: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}svg{max-width:100%;height:auto;display:block}</style></head><body>${svg}</body></html>`
}

/** Read a workspace file into an artifact source. Reads once; the renderer gets the text, never the path to open itself. */
export function loadArtifactFile(cwd: string, file: string): Result<ArtifactSource> {
  const inside = resolveInside(cwd, file)
  if (!inside.ok) return inside
  return readArtifactFile(inside.value, file)
}

/**
 * Read an artifact file at an absolute path, with no workspace check: the
 * caller has already decided it may be read (an `artifact` tab names the file
 * its artifact came from). Same types and size cap as show_artifact's.
 */
export function readArtifactFile(abs: string, file = abs): Result<ArtifactSource> {
  const ext = extname(abs).toLowerCase()
  if (!['.html', '.htm', '.md', '.markdown', '.svg'].includes(ext)) {
    return { ok: false, error: `Unsupported file type "${ext || '(none)'}". Use .html, .htm, .md or .svg.` }
  }
  let size: number
  try {
    const st = statSync(abs)
    if (!st.isFile()) return { ok: false, error: `Not a file: ${file}` }
    size = st.size
  } catch {
    return { ok: false, error: `File not found: ${file}` }
  }
  if (size > MAX_ARTIFACT_BYTES) {
    return { ok: false, error: `File is too large (${size} bytes; the limit is ${MAX_ARTIFACT_BYTES}).` }
  }
  const text = readFileSync(abs, 'utf8')
  if (ext === '.md' || ext === '.markdown') return { ok: true, value: { markdown: text, file: abs } }
  if (ext === '.svg') return { ok: true, value: { html: wrapSvg(text), file: abs } }
  return { ok: true, value: { html: text, file: abs } }
}

export interface BuildContext {
  cwd: string
  /** Where inline html/markdown is persisted so publish always has a file. Omit to skip persisting. */
  persistDir?: string
  newId?: () => string
  now?: () => number
  /** Reports a failed persist; the artifact is still shown. */
  warn?: (msg: string) => void
}

/** A title for an artifact the agent didn't name: the page's own <title>, the file name, the host. */
function fallbackTitle(args: ShowArtifactArgs): string {
  const fromHtml = args.html && /<title[^>]*>([^<]*)<\/title>/i.exec(args.html)?.[1].trim()
  if (fromHtml) return fromHtml.slice(0, MAX_TITLE_LENGTH)
  if (args.file) return basename(args.file).slice(0, MAX_TITLE_LENGTH)
  if (args.url) {
    try {
      return new URL(args.url).host || 'Artifact'
    } catch {
      return 'Artifact'
    }
  }
  return 'Artifact'
}

/** Validate a show_artifact call and build the item it shows. */
export function buildArtifact(args: ShowArtifactArgs, ctx: BuildContext): Result<ArtifactItem> {
  const title = (args.title ?? '').trim() || fallbackTitle(args)
  if (title.length > MAX_TITLE_LENGTH) return { ok: false, error: `title is longer than ${MAX_TITLE_LENGTH} characters.` }

  const given = (['html', 'file', 'url', 'markdown'] as const).filter((k) => args[k] !== undefined && args[k] !== '')
  if (given.length !== 1) {
    return { ok: false, error: `Pass exactly one of html, file, url or markdown (got ${given.length ? given.join(', ') : 'none'}).` }
  }

  const id = (ctx.newId ?? (() => `artifact-${randomUUID()}`))()
  let source: ArtifactSource
  switch (given[0]) {
    case 'file': {
      const loaded = loadArtifactFile(ctx.cwd, args.file!)
      if (!loaded.ok) return loaded
      source = loaded.value
      break
    }
    case 'url': {
      let u: URL
      try {
        u = new URL(args.url!)
      } catch {
        return { ok: false, error: `Invalid URL: ${args.url}` }
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'url must be http or https.' }
      source = { url: u.toString() }
      break
    }
    case 'html':
    case 'markdown': {
      const kind = given[0]
      const text = args[kind]!
      const bytes = Buffer.byteLength(text, 'utf8')
      if (bytes > MAX_ARTIFACT_BYTES) {
        return { ok: false, error: `${kind} is too large (${bytes} bytes; the limit is ${MAX_ARTIFACT_BYTES}). Write it to a file instead? Files have the same limit.` }
      }
      source = kind === 'html' ? { html: text } : { markdown: text }
      if (ctx.persistDir) {
        const path = join(ctx.persistDir, `${id}.${kind === 'html' ? 'html' : 'md'}`)
        try {
          mkdirSync(ctx.persistDir, { recursive: true })
          writeFileSync(path, text, 'utf8')
          source.file = path
        } catch (err) {
          ctx.warn?.(`could not persist artifact ${id}: ${(err as Error).message}`)
        }
      }
      break
    }
  }

  return { ok: true, value: { id, kind: 'artifact', title, source, createdAt: (ctx.now ?? Date.now)() } }
}

/** Startup sweep: persisted inline artifacts older than this are dropped. */
const PERSIST_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export function prunePersistedArtifacts(dir: string, now = Date.now()): void {
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return
  }
  for (const f of files) {
    const p = join(dir, f)
    try {
      if (statSync(p).mtimeMs < now - PERSIST_MAX_AGE_MS) rmSync(p, { force: true })
    } catch {}
  }
}
