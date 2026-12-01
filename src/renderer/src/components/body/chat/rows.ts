import type { TurnItem } from '@shared/chat'

/**
 * From the flat item list main sends to what the conversation draws.
 *
 * Three things the flat list does not say directly:
 *
 *  - NESTING. An item with a `parentId` ran under that tool call (a subagent's
 *    own reads and edits), and belongs inside its card, not in the main flow.
 *  - RUNS. The agent's tool calls and thinking between two pieces of prose are
 *    one stretch of work, drawn as one tight ledger rather than a card each.
 *  - SUPERSEDED PLANS. A driver may send a fresh plan item per update; only the
 *    last one in a turn is the plan, the rest are history.
 *
 * Everything here is pure, and `reconcile` hands back the previous block object
 * wherever nothing under it changed, so a streaming reply re-renders its own
 * row and not the thousand above it.
 */

export type ItemOf<K extends TurnItem['kind']> = Extract<TurnItem, { kind: K }>
export type ToolItem = ItemOf<'tool'>
export type ThinkingItem = ItemOf<'thinking'>

/** One line of a work ledger: a tool call (with whatever ran under it) or a thinking block. */
export type WorkEntry = { item: ToolItem; children: Block[] } | { item: ThinkingItem; children?: undefined }

export type Block =
  | { type: 'user'; key: string; item: ItemOf<'user'> }
  | { type: 'assistant'; key: string; item: ItemOf<'assistant'> }
  | { type: 'work'; key: string; entries: WorkEntry[] }
  | { type: 'plan'; key: string; item: ItemOf<'plan'>; superseded: boolean }
  | { type: 'artifact'; key: string; item: ItemOf<'artifact'> }
  | { type: 'notice'; key: string; item: ItemOf<'notice'> }

function toBlocks(items: readonly TurnItem[], childrenOf: Map<string, TurnItem[]>): Block[] {
  const out: Block[] = []
  let run: WorkEntry[] | null = null

  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'thinking') {
      const entry: WorkEntry =
        item.kind === 'tool' ? { item, children: toBlocks(childrenOf.get(item.id) ?? [], childrenOf) } : { item }
      if (run) run.push(entry)
      else {
        run = [entry]
        out.push({ type: 'work', key: `work:${item.id}`, entries: run })
      }
      continue
    }
    run = null
    switch (item.kind) {
      case 'user':
        out.push({ type: 'user', key: item.id, item })
        break
      case 'assistant':
        out.push({ type: 'assistant', key: item.id, item })
        break
      case 'plan':
        out.push({ type: 'plan', key: item.id, item, superseded: false })
        break
      case 'artifact':
        out.push({ type: 'artifact', key: item.id, item })
        break
      case 'notice':
        out.push({ type: 'notice', key: item.id, item })
        break
    }
  }

  // Within a turn (the stretch up to the next user message), only the last plan stands.
  let later = false
  for (let i = out.length - 1; i >= 0; i--) {
    const b = out[i]
    if (b.type === 'user') later = false
    else if (b.type === 'plan') {
      if (later) out[i] = { ...b, superseded: true }
      later = true
    }
  }
  return out
}

/** The conversation's top-level blocks, in order. */
export function buildBlocks(items: readonly TurnItem[]): Block[] {
  const toolIds = new Set<string>()
  for (const item of items) if (item.kind === 'tool') toolIds.add(item.id)

  const childrenOf = new Map<string, TurnItem[]>()
  const top: TurnItem[] = []
  for (const item of items) {
    // A parent that is not here (not sent yet, or trimmed from a rebuilt
    // history) must not swallow its children: they show in the main flow.
    if (item.parentId && item.parentId !== item.id && toolIds.has(item.parentId)) {
      const list = childrenOf.get(item.parentId)
      if (list) list.push(item)
      else childrenOf.set(item.parentId, [item])
    } else {
      top.push(item)
    }
  }
  return toBlocks(top, childrenOf)
}

function sameBlocks(a: readonly Block[], b: readonly Block[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function reconcileBlock(prev: Block | undefined, next: Block): Block {
  if (!prev || prev.type !== next.type) {
    if (next.type !== 'work') return next
    // Nothing to reuse at this level, but nothing below it was reconciled either.
    return { ...next, entries: next.entries.map((e) => (e.children ? { ...e, children: reconcile([], e.children) } : e)) }
  }
  if (next.type === 'work' && prev.type === 'work') {
    const prevById = new Map(prev.entries.map((e) => [e.item.id, e]))
    let same = prev.entries.length === next.entries.length
    const entries = next.entries.map((entry, i): WorkEntry => {
      const before = prevById.get(entry.item.id)
      if (!entry.children) {
        if (before && before.item === entry.item) {
          if (prev.entries[i] !== before) same = false
          return before
        }
        same = false
        return entry
      }
      const children = reconcile(before?.children ?? [], entry.children)
      if (before && before.item === entry.item && before.children && sameBlocks(before.children, children)) {
        if (prev.entries[i] !== before) same = false
        return before
      }
      same = false
      return { item: entry.item, children }
    })
    return same ? prev : { ...next, entries }
  }
  if (next.type === 'plan' && prev.type === 'plan') {
    return prev.item === next.item && prev.superseded === next.superseded ? prev : next
  }
  return 'item' in prev && 'item' in next && prev.item === next.item ? prev : next
}

/**
 * `next`, with every block that is unchanged since `prev` replaced by the
 * `prev` object itself, and the `prev` array itself when all of them are.
 */
export function reconcile(prev: readonly Block[], next: Block[]): Block[] {
  if (prev.length === 0) return next.map((b) => reconcileBlock(undefined, b))
  const prevByKey = new Map(prev.map((b) => [b.key, b]))
  const out = next.map((b) => reconcileBlock(prevByKey.get(b.key), b))
  return sameBlocks(prev, out) ? (prev as Block[]) : out
}

/** Every item id a block holds, itself and everything nested under it. */
export function blockItemIds(block: Block): string[] {
  if (block.type !== 'work') return [block.item.id]
  const out: string[] = []
  for (const entry of block.entries) {
    out.push(entry.item.id)
    if (entry.children) for (const child of entry.children) out.push(...blockItemIds(child))
  }
  return out
}

/** Short counts for a ledger's fold line: "12 steps: 3 edits, 5 reads, 1 failed". */
export function summarizeWork(entries: readonly WorkEntry[]): { total: number; parts: string[]; failed: number } {
  const counts = new Map<string, number>()
  let failed = 0
  let total = 0
  const label: Record<string, [string, string]> = {
    edit: ['edit', 'edits'],
    read: ['read', 'reads'],
    exec: ['command', 'commands'],
    search: ['search', 'searches'],
    fetch: ['fetch', 'fetches'],
    task: ['subagent', 'subagents']
  }
  for (const entry of entries) {
    if (entry.item.kind !== 'tool') continue
    total++
    if (entry.item.status === 'error') failed++
    if (label[entry.item.toolKind]) counts.set(entry.item.toolKind, (counts.get(entry.item.toolKind) ?? 0) + 1)
  }
  const parts: string[] = []
  for (const [kind, n] of counts) parts.push(`${n} ${label[kind][n === 1 ? 0 : 1]}`)
  return { total, parts, failed }
}
