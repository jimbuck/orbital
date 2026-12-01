import DOMPurify from 'dompurify'
import { Marked, type Token, type TokensList } from 'marked'

/**
 * Markdown → HTML for the conversation, with model output treated as what it
 * is: untrusted text that happens to be mostly well-behaved.
 *
 * Two things shape this module.
 *
 * STREAMING. A reply arrives a few characters at a time, and re-rendering the
 * whole message per token would re-run syntax highlighting, re-create every
 * code block and lose a text selection made anywhere in it. So the source is
 * cut into its top-level blocks (marked's own lexer decides where), each block
 * is rendered and cached by its exact source text, and only the last, still
 * growing block ever changes.
 *
 * TRUST. Everything goes through DOMPurify before it is injected, and on top
 * of DOMPurify's defaults:
 *
 *  - no `style`, `class` or `id` from the model. The page is styled with
 *    utility classes, so `class="fixed inset-0"` on a raw `<div>` would let a
 *    reply draw over the app's own controls. The one class kept is
 *    `language-*` on a code fence, which is how highlighting finds it.
 *  - no remote images until the user asks. An image URL is a request to a
 *    server someone else chose, with whatever they put in the query string:
 *    the classic way an injected instruction walks data out of a session.
 *  - no forms or embedded content.
 */

const md = new Marked({ gfm: true, breaks: false })

/* ---- Blocks -------------------------------------------------------------- */

export interface MdBlock {
  /** The block's exact markdown source: its identity, and its cache key. */
  raw: string
  /** Sanitized, decorated HTML. */
  html: string
}

const CACHE_MAX = 1500
const htmlCache = new Map<string, string>()

function remember(raw: string, html: string): void {
  if (htmlCache.size >= CACHE_MAX) {
    // Oldest first: a Map iterates in insertion order.
    const drop = htmlCache.keys().next().value
    if (drop !== undefined) htmlCache.delete(drop)
  }
  htmlCache.set(raw, html)
}

function renderToken(token: Token, links: TokensList['links']): string {
  const cached = htmlCache.get(token.raw)
  if (cached !== undefined) return cached
  // The parser reads reference-style link targets off the list it is given.
  const list = Object.assign([token], { links }) as TokensList
  const html = prepareHtml(md.parser(list))
  remember(token.raw, html)
  return html
}

/** Cut markdown into its top-level blocks, each rendered to safe HTML. */
export function renderBlocks(markdown: string): MdBlock[] {
  if (!markdown) return []
  const tokens = md.lexer(markdown)
  const out: MdBlock[] = []
  for (const token of tokens) {
    if (token.type === 'space') continue
    out.push({ raw: token.raw, html: renderToken(token, tokens.links) })
  }
  return out
}

/* ---- Sanitizing ---------------------------------------------------------- */

type Purifier = ReturnType<typeof DOMPurify>
let purifier: Purifier | null = null

const FENCE_CLASS = /^language-[\w+#.-]+$/

/** Our own instance, so these hooks never apply to anyone else's DOMPurify. */
function purify(): Purifier {
  if (purifier) return purifier
  const p = DOMPurify(window)
  p.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return
    const cls = node.getAttribute('class')
    if (cls !== null && !(node.tagName === 'CODE' && FENCE_CLASS.test(cls))) node.removeAttribute('class')
    if (node.tagName === 'A') {
      node.removeAttribute('target')
      node.setAttribute('rel', 'noreferrer noopener')
    }
    // GFM task lists are the one input a reply legitimately contains.
    if (node.tagName === 'INPUT') {
      if (node.getAttribute('type') !== 'checkbox') node.remove()
      else node.setAttribute('disabled', '')
    }
  })
  purifier = p
  return p
}

export function sanitizeHtml(html: string): string {
  return purify().sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'style',
      'form',
      'button',
      'textarea',
      'select',
      'option',
      'video',
      'audio',
      'source',
      'picture',
      'dialog',
      'nav'
    ],
    FORBID_ATTR: ['style', 'id', 'name', 'srcset', 'tabindex', 'contenteditable', 'draggable', 'autofocus']
  })
}

/* ---- Decorating ---------------------------------------------------------- */

const REMOTE_SRC = /^(?:https?:)?\/\//i

function hostOf(url: string): string {
  try {
    return new URL(url, 'https://x').host
  } catch {
    return 'remote host'
  }
}

/**
 * Sanitize marked's HTML, then add what the chat puts around it: a copy
 * control on code blocks, a scroll box around tables, a click-to-load stand-in
 * for remote images. Runs on an inert `<template>`, so nothing here loads or
 * executes.
 */
export function prepareHtml(html: string): string {
  const safe = sanitizeHtml(html)
  const tpl = document.createElement('template')
  tpl.innerHTML = safe
  const frag = tpl.content

  for (const pre of Array.from(frag.querySelectorAll('pre'))) {
    const code = pre.querySelector('code')
    const lang = /(?:^|\s)language-(\S+)/.exec(code?.className ?? '')?.[1] ?? ''
    const box = document.createElement('div')
    box.className = 'chat-md-code'
    const tools = document.createElement('div')
    tools.className = 'chat-md-code-tools'
    // Outside the find walk and the selection: this is chrome, not content.
    tools.setAttribute('data-find-skip', '')
    if (lang) {
      const label = document.createElement('span')
      label.textContent = lang
      tools.append(label)
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.setAttribute('data-copy', '')
    copy.textContent = 'Copy'
    tools.append(copy)
    pre.replaceWith(box)
    box.append(tools, pre)
  }

  for (const table of Array.from(frag.querySelectorAll('table'))) {
    const box = document.createElement('div')
    box.className = 'chat-md-table'
    table.replaceWith(box)
    box.append(table)
  }

  for (const img of Array.from(frag.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? ''
    if (!REMOTE_SRC.test(src)) continue
    const gate = document.createElement('button')
    gate.type = 'button'
    gate.className = 'chat-md-remote-img'
    gate.setAttribute('data-remote-img', src)
    gate.setAttribute('data-alt', img.getAttribute('alt') ?? '')
    gate.title = src
    gate.textContent = `Load image from ${hostOf(src)}`
    img.replaceWith(gate)
  }

  for (const a of Array.from(frag.querySelectorAll('a[href]'))) {
    if (!a.getAttribute('title')) a.setAttribute('title', a.getAttribute('href') ?? '')
  }

  return tpl.innerHTML
}

/**
 * The same HTML with every not-yet-inlined image's `src` set aside. Injected
 * as written, `<img src="docs/shot.png">` would ask the APP's origin for that
 * path the moment it hit the page; this is what goes in while the real bytes
 * are being read (lib/markdownAssets). With `settled`, the read is over and
 * whatever is still not inlined never will be (outside the Worktree, missing,
 * not an image), so it is named instead of left as a hole.
 */
export function withoutPendingImages(html: string, settled = false): string {
  if (!/<img[\s/>]/i.test(html)) return html
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  for (const img of Array.from(tpl.content.querySelectorAll('img'))) {
    const src = img.getAttribute('src') ?? ''
    if (src.startsWith('data:')) continue
    if (settled) {
      const note = document.createElement('code')
      note.textContent = img.getAttribute('alt') || src
      note.title = `Image not available: ${src}`
      img.replaceWith(note)
      continue
    }
    img.removeAttribute('src')
    img.setAttribute('data-pending-src', src)
  }
  return tpl.innerHTML
}

/** Whether `html` has an image that still needs its bytes read from the Worktree. */
export function hasLocalImages(html: string): boolean {
  return /<img[\s/>]/i.test(html)
}

/** Test hook: forget rendered blocks. */
export function __resetMarkdownCache(): void {
  htmlCache.clear()
}
