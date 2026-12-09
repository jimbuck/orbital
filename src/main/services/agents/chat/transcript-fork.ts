import type { TurnItem } from '@shared/chat'

/**
 * Cutting a conversation at a message, for "Fork from here" and for taking
 * back a stopped message (Edit, Delete). Pure: the file work is ./fork's.
 *
 * Two things are cut. The chat log (the items the tab shows) is sliced at the
 * item. Claude Code's transcript (JSONL, one entry per line) is cut at the
 * entry the item was written as: entries are chained by `parentUuid`, so the
 * kept conversation is the chain from that entry back to the start. Written
 * out under a new session id, that is a session the CLI resumes as if it had
 * ended there.
 *
 * The transcript format is Claude Code's own and undocumented, so every lookup
 * here degrades to "not found" rather than throwing on a shape it can't read.
 */

type Json = Record<string, unknown>

export interface TranscriptLine {
  obj: Json | null
}

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export function parseTranscript(text: string): TranscriptLine[] {
  const out: TranscriptLine[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const obj: unknown = JSON.parse(line)
      out.push({ obj: isObj(obj) ? obj : null })
    } catch {
      out.push({ obj: null })
    }
  }
  return out
}

function lineWithUuid(lines: TranscriptLine[], uuid: string | undefined): Json | undefined {
  if (!uuid) return undefined
  return lines.find((l) => l.obj && l.obj.uuid === uuid)?.obj ?? undefined
}

function blocksOf(obj: Json): unknown[] {
  const content = isObj(obj.message) ? obj.message.content : undefined
  return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
}

function textOf(obj: Json): string {
  return blocksOf(obj)
    .filter((b): b is Json => isObj(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n\n')
}

/** The entry an item id names: a transcript-built item's id is (or starts with) its line's uuid. */
function lineFromId(lines: TranscriptLine[], id: string): Json | undefined {
  return lineWithUuid(lines, id) ?? lineWithUuid(lines, id.slice(0, Math.max(0, id.lastIndexOf(':'))))
}

/**
 * The entry a fork from this assistant message keeps through: the line it was
 * written as. Undefined when it can't be found.
 */
export function forkPoint(lines: TranscriptLine[], item: TurnItem): string | undefined {
  if (item.kind !== 'assistant') return undefined
  const direct = lineWithUuid(lines, item.lineId) ?? lineFromId(lines, item.id)
  if (direct) return str(direct.uuid)
  // A live item from before line ids were kept: "<message id>:<block>". Claude
  // writes each content block of a message as its own line, so look for the
  // line of that message holding this text.
  const msgId = item.id.slice(0, Math.max(0, item.id.lastIndexOf(':')))
  if (!msgId) return undefined
  const ofMessage = lines
    .map((l) => l.obj)
    .filter((o): o is Json => !!o && o.type === 'assistant' && isObj(o.message) && o.message.id === msgId && !!str(o.uuid))
  const withText = ofMessage.filter((o) => textOf(o) !== '')
  const hit = withText.find((o) => textOf(o) === item.markdown) ?? withText.at(-1)
  return hit ? str(hit.uuid) : undefined
}

/** The line a user message was written as. */
function userLine(lines: TranscriptLine[], item: TurnItem & { kind: 'user' }): Json | undefined {
  const direct = lineWithUuid(lines, item.lineId) ?? lineWithUuid(lines, item.id)
  if (direct) return direct
  // No id to go on: the last prompt that ends with this text (agent updates
  // sent with it come first in the same message).
  const want = item.text.trim()
  if (!want) return undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    const o = lines[i].obj
    if (!o || o.type !== 'user' || o.isMeta === true || o.isSidechain === true) continue
    if (textOf(o).trim().endsWith(want)) return o
  }
  return undefined
}

/**
 * Where taking back this user message cuts the transcript: the entry before
 * it. `null` when it was the first thing in the session (nothing is kept);
 * undefined when it isn't in the transcript at all (it never reached the agent).
 */
export function rewindPoint(lines: TranscriptLine[], item: TurnItem): string | null | undefined {
  if (item.kind !== 'user') return undefined
  const line = userLine(lines, item)
  if (!line) return undefined
  return str(line.parentUuid) ?? null
}

/**
 * The transcript of a new session holding the conversation up to and
 * including entry `upTo`: the chain from it back to the start (crossing a
 * compaction's boundary through `logicalParentUuid`), plus the entries with no
 * place in the chain (summaries, file snapshots) written before it. Each line
 * is re-labelled with the new session id. Throws if `upTo` isn't there.
 */
export function forkTranscript(lines: TranscriptLine[], upTo: string, sessionId: string): string {
  const end = lines.findIndex((l) => l.obj?.uuid === upTo)
  if (end < 0) throw new Error('That message is not in the agent’s transcript.')
  const byUuid = new Map<string, Json>()
  for (const l of lines.slice(0, end + 1)) {
    const uuid = str(l.obj?.uuid)
    if (uuid && l.obj) byUuid.set(uuid, l.obj)
  }
  const chain = new Set<string>()
  let at: string | undefined = upTo
  while (at && !chain.has(at)) {
    chain.add(at)
    const o = byUuid.get(at)
    at = o ? (str(o.parentUuid) ?? str(o.logicalParentUuid)) : undefined
  }
  const out: string[] = []
  for (const l of lines.slice(0, end + 1)) {
    if (!l.obj) continue
    const uuid = str(l.obj.uuid)
    if (uuid && !chain.has(uuid)) continue
    out.push(JSON.stringify('sessionId' in l.obj ? { ...l.obj, sessionId } : l.obj))
  }
  return `${out.join('\n')}\n`
}

/* ---- the chat log --------------------------------------------------------- */

/**
 * What a rewind keeps of the chat log: everything before the user message at
 * `at`, less the agent updates that went with it (they were the same message).
 */
export function itemsBefore(items: readonly TurnItem[], at: number): TurnItem[] {
  const target = items[at]
  let start = at
  while (start > 0) {
    const prev = items[start - 1]
    if (prev.kind !== 'user' || prev.origin !== 'agent-update' || prev.createdAt !== target?.createdAt) break
    start--
  }
  return items.slice(0, start)
}

/**
 * What a fork from the item at `at` keeps of the chat log: everything up to
 * and including it. A tool still running then ran in the other conversation,
 * not this one, so it shows as cut off rather than spinning forever.
 */
export function itemsThrough(items: readonly TurnItem[], at: number): TurnItem[] {
  return items.slice(0, at + 1).map((item) =>
    item.kind === 'tool' && (item.status === 'running' || item.status === 'pending') ? { ...item, status: 'error' as const } : item
  )
}
