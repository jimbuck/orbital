import type { TurnItem } from '@shared/chat'

/**
 * Find within a conversation.
 *
 * The search runs over the ITEMS, not the page. A long conversation only has
 * its tail on screen, a tool's output sits behind a collapsed row, and a
 * thinking block is folded by default, so the page holds a fraction of what
 * was said. Counting over the items means "17 results" is 17 in the
 * conversation, and stepping to one can open whatever it is folded inside.
 *
 * What is painted is a second pass over the rendered text (`paintFindHighlights`),
 * using the CSS Custom Highlight API so nothing is inserted into markdown that
 * was injected as HTML. The two can disagree at the edges: the items hold
 * markdown source, the page holds its rendering, so a query made of markdown
 * punctuation counts hits the page cannot show. The current hit then falls back
 * to its row.
 */

export interface FindHit {
  itemId: string
  /** Which occurrence within the item's text, 0-based. */
  nth: number
}

/** The text of an item that a search can land in. */
export function itemSearchText(item: TurnItem): string {
  switch (item.kind) {
    case 'user':
      return item.text
    case 'assistant':
      return item.markdown
    case 'thinking':
      return item.text
    case 'tool':
      return [item.title ?? '', item.output?.text ?? ''].filter(Boolean).join('\n')
    case 'plan':
      return item.entries.map((e) => e.text).join('\n')
    case 'artifact':
      return item.title
    case 'notice':
      return item.text
  }
}

function countIn(haystack: string, needle: string): number {
  let n = 0
  let at = haystack.indexOf(needle)
  while (at !== -1) {
    n++
    at = haystack.indexOf(needle, at + needle.length)
  }
  return n
}

/**
 * Each item's text, case-folded, remembered against the item object. Items are
 * immutable and nearly all of them are the same objects from one fold to the
 * next, so a search re-run on every streamed frame folds only the row that grew.
 */
const folded = new WeakMap<TurnItem, string>()

function foldedText(item: TurnItem): string {
  let text = folded.get(item)
  if (text === undefined) {
    text = itemSearchText(item).toLowerCase()
    folded.set(item, text)
  }
  return text
}

/** Every occurrence of `query` across the conversation, in reading order. */
export function findHits(items: readonly TurnItem[], query: string, caseSensitive: boolean): FindHit[] {
  if (!query) return []
  const needle = caseSensitive ? query : query.toLowerCase()
  const hits: FindHit[] = []
  for (const item of items) {
    const text = caseSensitive ? itemSearchText(item) : foldedText(item)
    if (text.length < needle.length) continue
    const n = countIn(text, needle)
    for (let k = 0; k < n; k++) hits.push({ itemId: item.id, nth: k })
  }
  return hits
}

/** The item, and every tool call it is nested under: what has to be open for the hit to be visible. */
export function openPathFor(items: readonly TurnItem[], itemId: string | null): ReadonlySet<string> {
  const path = new Set<string>()
  if (!itemId) return path
  const byId = new Map(items.map((i) => [i.id, i]))
  let cur = byId.get(itemId)
  while (cur && !path.has(cur.id)) {
    path.add(cur.id)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return path
}

const HIGHLIGHT_ALL = 'chat-find'
const HIGHLIGHT_CURRENT = 'chat-find-current'

interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

function registry(): { highlights: HighlightRegistry; make: (ranges: Range[]) => unknown } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const Ctor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!css?.highlights || !Ctor) return null
  return { highlights: css.highlights, make: (ranges) => new Ctor(...ranges) }
}

/** The rendered row of an item, if it is on the page. */
export function rowOf(root: ParentNode, itemId: string): HTMLElement | null {
  // Ids come from the agent; quote them rather than trust them in a selector.
  const quoted = itemId.replace(/["\\]/g, (ch) => `\\${ch}`)
  return root.querySelector<HTMLElement>(`[data-item-id="${quoted}"]`)
}

export function clearFindHighlights(): void {
  const reg = registry()
  reg?.highlights.delete(HIGHLIGHT_ALL)
  reg?.highlights.delete(HIGHLIGHT_CURRENT)
}

/** Ranges for every occurrence of `query` in the text under `root`. */
export function textRanges(root: Node, query: string, caseSensitive: boolean): Range[] {
  const ranges: Range[] = []
  if (!query) return ranges
  const needle = caseSensitive ? query : query.toLowerCase()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const raw = node.nodeValue ?? ''
    if (raw.length < needle.length) continue
    // Find's own controls are inside the chat too.
    if (node.parentElement?.closest('[data-find-skip]')) continue
    const text = caseSensitive ? raw : raw.toLowerCase()
    let at = text.indexOf(needle)
    while (at !== -1) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      ranges.push(range)
      at = text.indexOf(needle, at + needle.length)
    }
  }
  return ranges
}

/**
 * Paint every rendered occurrence, and the current hit in the stronger colour.
 * Returns where to scroll: the current occurrence's range when the page has
 * it, else the hit's row, else null (the row is not rendered yet).
 */
export function paintFindHighlights(
  root: HTMLElement,
  query: string,
  caseSensitive: boolean,
  current: FindHit | null
): Range | HTMLElement | null {
  const reg = registry()
  const all = textRanges(root, query, caseSensitive)
  const row = current ? rowOf(root, current.itemId) : null

  let currentRange: Range | null = null
  if (current && row) {
    // Occurrences inside rows nested under this one belong to those items.
    const own = all.filter((r) => {
      const host = (r.startContainer.parentElement ?? null)?.closest('[data-item-id]')
      return host === row
    })
    currentRange = own[current.nth] ?? own[0] ?? null
  }

  if (reg) {
    if (all.length > 0) reg.highlights.set(HIGHLIGHT_ALL, reg.make(all))
    else reg.highlights.delete(HIGHLIGHT_ALL)
    if (currentRange) reg.highlights.set(HIGHLIGHT_CURRENT, reg.make([currentRange]))
    else reg.highlights.delete(HIGHLIGHT_CURRENT)
  }
  return currentRange ?? row
}
