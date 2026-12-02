/**
 * File references in a reply: `src/main/index.ts`, `src/main/index.ts:42`,
 * `src/main/index.ts:42:7`, in running text and in inline code.
 *
 * Anything shaped like a path is only a CANDIDATE. `e.g.`, `Node.js` and
 * `v2.config` are shaped like paths too, so nothing is linked on shape alone:
 * candidates are sent to main in one batched `chatResolvePaths` call and only the
 * ones that resolve to a real file become links. That is also why a wrong
 * guess here costs a little IPC and never a dead link. Main also says WHERE
 * each one is (see main's chat/file-refs.ts), so a click opens exactly the
 * file that was linked.
 *
 * Three parts: recognising candidates (pure), the batched existence check, and
 * rewriting rendered markdown in place.
 */

import type { ChatPathTarget } from '@shared/chat'

export interface FileRef {
  /** The path as written: relative to the session's cwd, or absolute. */
  path: string
  line?: number
  col?: number
}

/* ---- Recognising --------------------------------------------------------- */

const SEG = String.raw`[\w.@+~()\[\]-]+`
const PATH = String.raw`(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\\/])?(?:${SEG}[\\/])*${SEG}\.[A-Za-z0-9]{1,12}`
/** `:12`, `:12:7`, `:12-20` (a range opens at its first line) or GitHub's `#L12`. */
const SUFFIX = String.raw`(?::(\d+)(?:[:-](\d+))?|#L(\d+))?`

const WHOLE_RE = new RegExp(`^(${PATH})${SUFFIX}$`)
const TEXT_RE = new RegExp(String.raw`(?<![\w@/\\.:-])(${PATH})${SUFFIX}(?![\w/\\])`, 'g')

/** Whether a path-shaped token is worth asking main about. */
function plausible(path: string): boolean {
  if (path.length > 260) return false
  // `me@example.com`. An `@` inside a real path sits under a directory (`node_modules/@scope/…`).
  if (path.includes('@') && !/[\\/]/.test(path)) return false
  const ext = path.slice(path.lastIndexOf('.') + 1)
  // `1.5`, `v2.0`: a real extension has a letter in it.
  return /[A-Za-z]/.test(ext)
}

function toRef(path: string, line?: string, second?: string, hashLine?: string, ranged = false): FileRef {
  const ref: FileRef = { path }
  const l = line ?? hashLine
  if (l) ref.line = Number(l)
  if (second && !ranged) ref.col = Number(second)
  return ref
}

/** A whole string as a reference (the text of an inline code span), or null. */
export function parseFileRef(text: string): FileRef | null {
  const t = text.trim()
  const m = WHOLE_RE.exec(t)
  if (!m || !plausible(m[1])) return null
  return toRef(m[1], m[2], m[3], m[4], t.slice(m[1].length).includes('-'))
}

/** Every reference in a stretch of running text, with where it sits. */
export function findFileRefs(text: string): { start: number; end: number; ref: FileRef }[] {
  const out: { start: number; end: number; ref: FileRef }[] = []
  TEXT_RE.lastIndex = 0
  for (let m = TEXT_RE.exec(text); m; m = TEXT_RE.exec(text)) {
    let path = m[1]
    let start = m.index
    // "(see src/a.ts)" — the bracket opened in the prose, not in the path.
    while (/^[([]/.test(path) && !balanced(path)) {
      path = path.slice(1)
      start++
    }
    if (!path || !plausible(path)) continue
    const suffix = m[0].slice(m[1].length)
    out.push({ start, end: m.index + m[0].length, ref: toRef(path, m[2], m[3], m[4], suffix.includes('-')) })
  }
  return out
}

function balanced(s: string): boolean {
  let round = 0
  let square = 0
  for (const ch of s) {
    if (ch === '(') round++
    else if (ch === ')') round--
    else if (ch === '[') square++
    else if (ch === ']') square--
    if (round < 0 || square < 0) return false
  }
  return round === 0 && square === 0
}

/* ---- Resolving ----------------------------------------------------------- */

const slashes = (p: string): string => p.replace(/\\/g, '/')
const isAbsolute = (p: string): boolean => /^[A-Za-z]:\//.test(p) || p.startsWith('/')

/** `path` under `root` → the part below it; null when it is not under it. Drive letters compare caselessly. */
function below(root: string, path: string): string | null {
  const r = slashes(root).replace(/\/+$/, '')
  const p = slashes(path)
  const fold = /^[A-Za-z]:/.test(r)
  const [rc, pc] = fold ? [r.toLowerCase(), p.toLowerCase()] : [r, p]
  if (pc === rc) return ''
  return pc.startsWith(`${rc}/`) ? p.slice(r.length + 1) : null
}

/**
 * A reference as a path relative to the Worktree's root, which is what the
 * editor opens. Relative references are relative to the session's cwd. Null
 * when it points outside the Worktree: the editor has no way to show that.
 */
export function toWorktreePath(ref: string, cwd: string | undefined, worktreeRoot: string): string | null {
  const p = slashes(ref)
  let rel: string
  if (isAbsolute(p)) {
    const under = below(worktreeRoot, p)
    if (under === null) return null
    rel = under
  } else {
    const base = cwd ? (below(worktreeRoot, cwd) ?? '') : ''
    rel = base ? `${base}/${p}` : p
  }
  const stack: string[] = []
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
    } else stack.push(part)
  }
  return stack.length > 0 ? stack.join('/') : null
}

/* ---- Checking ------------------------------------------------------------ */

interface Known {
  /** Where main resolved the path to; null when it is not a file. */
  target: ChatPathTarget | null
  at: number
}

/** A file the agent just wrote should link soon after, so "not there" is not remembered for long. */
const MISSING_TTL_MS = 15_000
const PRESENT_TTL_MS = 5 * 60_000
/** How long candidates are gathered before one call goes to main. */
const BATCH_MS = 30

const known = new Map<string, Map<string, Known>>()
const batches = new Map<string, { paths: Set<string>; waiters: (() => void)[]; timer: ReturnType<typeof setTimeout> }>()

/** Where a path is already known to point: a target, null for "not a file", undefined when main has to be asked. */
export function knownTarget(tabId: string, path: string, now: number = Date.now()): ChatPathTarget | null | undefined {
  const hit = known.get(tabId)?.get(path)
  if (!hit) return undefined
  return now - hit.at < (hit.target ? PRESENT_TTL_MS : MISSING_TTL_MS) ? hit.target : undefined
}

/** Whether a path is known to be a file, or undefined when main has to be asked. */
export function knownPath(tabId: string, path: string, now: number = Date.now()): boolean | undefined {
  const target = knownTarget(tabId, path, now)
  return target === undefined ? undefined : target !== null
}

/** Forget a "not a file" answer, so the next check asks again: the agent may have written it since. */
export function forgetMissing(tabId: string, path: string): void {
  const map = known.get(tabId)
  if (map?.get(path)?.target === null) map.delete(path)
}

/**
 * Make sure every path has a fresh answer, asking main for the ones that do
 * not. Calls made within a few milliseconds of each other for the same tab
 * (a long reply's blocks all rendering at once) go out as ONE request.
 */
export function checkPaths(tabId: string, paths: readonly string[]): Promise<void> {
  const unknown = paths.filter((p) => knownTarget(tabId, p) === undefined)
  if (unknown.length === 0) return Promise.resolve()
  return new Promise((resolve) => {
    let batch = batches.get(tabId)
    if (!batch) {
      const created = {
        paths: new Set<string>(),
        waiters: [] as (() => void)[],
        timer: setTimeout(() => {
          batches.delete(tabId)
          const asked = [...created.paths]
          const done = (result: Record<string, ChatPathTarget | null>): void => {
            let map = known.get(tabId)
            if (!map) {
              map = new Map()
              known.set(tabId, map)
            }
            const at = Date.now()
            for (const p of asked) map.set(p, { target: result[p] ?? null, at })
            for (const w of created.waiters) w()
          }
          // A failed check links nothing, and is asked again next time.
          window.orbital.chatResolvePaths(tabId, asked).then(done, () => {
            for (const w of created.waiters) w()
          })
        }, BATCH_MS)
      }
      batch = created
      batches.set(tabId, batch)
    }
    for (const p of unknown) batch.paths.add(p)
    batch.waiters.push(resolve)
  })
}

/** Test hook: forget every answer and drop pending batches. */
export function __resetFileRefs(): void {
  for (const b of batches.values()) clearTimeout(b.timer)
  batches.clear()
  known.clear()
}

/* ---- Rewriting rendered markdown ----------------------------------------- */

/** Text inside these is never a reference: it is already a link, or it is code to be read as code. */
const SKIP = 'a, pre, button, [data-file-ref]'
/** Bounds the IPC for a reply that is one long list of dotted names. */
const MAX_CANDIDATES = 60

type Site =
  | { kind: 'code'; el: HTMLElement; ref: FileRef }
  | { kind: 'text'; node: Text; hits: { start: number; end: number; ref: FileRef }[] }

function sites(root: HTMLElement): Site[] {
  const out: Site[] = []
  let budget = MAX_CANDIDATES
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('code'))) {
    if (budget <= 0) break
    if (el.closest(SKIP)) continue
    const ref = parseFileRef(el.textContent ?? '')
    if (ref) {
      out.push({ kind: 'code', el, ref })
      budget--
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node && budget > 0; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!parent || parent.closest(`${SKIP}, code`)) continue
    const hits = findFileRefs(node.nodeValue ?? '')
    if (hits.length > 0) {
      out.push({ kind: 'text', node: node as Text, hits })
      budget -= hits.length
    }
  }
  return out
}

/** The paths under `root` that look like references. */
export function fileRefCandidates(root: HTMLElement): string[] {
  const paths = new Set<string>()
  for (const site of sites(root)) {
    if (site.kind === 'code') paths.add(site.ref.path)
    else for (const h of site.hits) paths.add(h.ref.path)
  }
  return [...paths]
}

function anchor(ref: FileRef): HTMLAnchorElement {
  const a = document.createElement('a')
  a.href = '#'
  a.className = 'chat-file-ref'
  a.dataset.fileRef = ref.path
  if (ref.line !== undefined) a.dataset.line = String(ref.line)
  if (ref.col !== undefined) a.dataset.col = String(ref.col)
  a.title = `Open ${ref.path}${ref.line !== undefined ? ` at line ${ref.line}` : ''}`
  return a
}

/** Turn every reference under `root` that `exists` says is real into a link. Safe to run twice. */
export function applyFileRefs(root: HTMLElement, exists: (path: string) => boolean | undefined): void {
  for (const site of sites(root)) {
    if (site.kind === 'code') {
      if (!exists(site.ref.path)) continue
      const a = anchor(site.ref)
      site.el.replaceWith(a)
      a.append(site.el)
      continue
    }
    const text = site.node.nodeValue ?? ''
    const real = site.hits.filter((h) => exists(h.ref.path))
    if (real.length === 0) continue
    const frag = document.createDocumentFragment()
    let at = 0
    for (const hit of real) {
      if (hit.start > at) frag.append(text.slice(at, hit.start))
      const a = anchor(hit.ref)
      a.textContent = text.slice(hit.start, hit.end)
      frag.append(a)
      at = hit.end
    }
    if (at < text.length) frag.append(text.slice(at))
    site.node.replaceWith(frag)
  }
}
