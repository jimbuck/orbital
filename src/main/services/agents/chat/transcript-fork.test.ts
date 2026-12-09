import { describe, expect, it } from 'vitest'
import type { TurnItem } from '@shared/chat'
import { forkPoint, forkTranscript, itemsBefore, itemsThrough, parseTranscript, rewindPoint } from './transcript-fork'

/** A transcript: a first prompt and its reply, an abandoned branch, then a second prompt that was stopped. */
const LINES = [
  { type: 'summary', summary: 'Old summary', leafUuid: 'x' },
  { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'S', message: { role: 'user', content: 'Hello there' } },
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: 'S', message: { id: 'msg_1', content: [{ type: 'thinking', thinking: 'hm' }] } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: 'S', message: { id: 'msg_1', content: [{ type: 'text', text: 'Hi! How can I help?' }] } },
  { type: 'assistant', uuid: 'a3', parentUuid: 'a2', sessionId: 'S', message: { id: 'msg_1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
  { type: 'user', uuid: 'b1', parentUuid: 'a2', sessionId: 'S', message: { role: 'user', content: [{ type: 'text', text: 'a branch left behind' }] } },
  { type: 'file-history-snapshot', messageId: 'u2', snapshot: {} },
  { type: 'user', uuid: 'u2', parentUuid: 'a3', sessionId: 'S', message: { role: 'user', content: [{ type: 'text', text: 'Now do the big thing' }] } },
  { type: 'user', uuid: 'u3', parentUuid: 'u2', sessionId: 'S', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }
]
const TEXT = LINES.map((l) => JSON.stringify(l)).join('\n') + '\n{not json\n'
const lines = parseTranscript(TEXT)

const reply = (id: string, markdown: string, lineId?: string): TurnItem => ({ kind: 'assistant', id, markdown, final: true, ...(lineId ? { lineId } : {}) })
const prompt = (id: string, text: string, lineId?: string): TurnItem => ({ kind: 'user', id, text, ...(lineId ? { lineId } : {}) })

describe('forkPoint', () => {
  it('is the line the reply was written as', () => {
    expect(forkPoint(lines, reply('msg_1:1', 'Hi! How can I help?', 'a2'))).toBe('a2')
  })

  it('reads a history item’s line from its id', () => {
    expect(forkPoint(lines, reply('a2:0', 'Hi! How can I help?'))).toBe('a2')
  })

  it('finds a live reply without a line id by its message and text', () => {
    expect(forkPoint(lines, reply('msg_1:1', 'Hi! How can I help?'))).toBe('a2')
    // Text that no longer matches (trimmed differently, say): the message's last text line.
    expect(forkPoint(lines, reply('msg_1:1', 'something else'))).toBe('a2')
  })

  it('is undefined for what is not a reply, or not there', () => {
    expect(forkPoint(lines, prompt('u1', 'Hello there'))).toBeUndefined()
    expect(forkPoint(lines, reply('msg_9:0', 'nope'))).toBeUndefined()
  })
})

describe('rewindPoint', () => {
  it('is the entry before the message', () => {
    expect(rewindPoint(lines, prompt('user:x', 'Now do the big thing', 'u2'))).toBe('a3')
    expect(rewindPoint(lines, prompt('u2', 'Now do the big thing'))).toBe('a3')
  })

  it('finds a message without an id by its text, preamble and all', () => {
    expect(rewindPoint(lines, prompt('user:old', 'do the big thing'))).toBe('a3')
  })

  it('is null for the first message, and undefined for one the agent never got', () => {
    expect(rewindPoint(lines, prompt('user:x', 'Hello there', 'u1'))).toBeNull()
    expect(rewindPoint(lines, prompt('user:y', 'never sent', 'zz'))).toBeUndefined()
  })
})

describe('forkTranscript', () => {
  const parse = (text: string): Record<string, unknown>[] => text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)

  it('keeps the chain through the cut, under the new session id', () => {
    const out = parse(forkTranscript(lines, 'a3', 'NEW'))
    expect(out.map((o) => o.uuid ?? o.type)).toEqual(['summary', 'u1', 'a1', 'a2', 'a3'])
    expect(out.filter((o) => 'sessionId' in o).every((o) => o.sessionId === 'NEW')).toBe(true)
  })

  it('drops the branch it is not on and everything after the cut', () => {
    const out = parse(forkTranscript(lines, 'a2', 'NEW'))
    expect(out.map((o) => o.uuid ?? o.type)).toEqual(['summary', 'u1', 'a1', 'a2'])
  })

  it('crosses a compaction boundary', () => {
    const compacted = parseTranscript(
      [
        { type: 'user', uuid: 'p1', parentUuid: null, message: { content: 'before' } },
        { type: 'system', subtype: 'compact_boundary', uuid: 'cb', parentUuid: null, logicalParentUuid: 'p1' },
        { type: 'user', uuid: 'p2', parentUuid: 'cb', message: { content: 'after' } }
      ]
        .map((l) => JSON.stringify(l))
        .join('\n')
    )
    expect(parse(forkTranscript(compacted, 'p2', 'N')).map((o) => o.uuid)).toEqual(['p1', 'cb', 'p2'])
  })

  it('throws for an entry that is not there', () => {
    expect(() => forkTranscript(lines, 'missing', 'NEW')).toThrow(/not in the agent/)
  })
})

describe('cutting the chat log', () => {
  const items: TurnItem[] = [
    prompt('u1', 'Hello'),
    reply('r1', 'Hi'),
    { kind: 'user', id: 'up', text: '[Orbital] Updates', origin: 'agent-update', createdAt: 5 },
    { kind: 'user', id: 'u2', text: 'Go', createdAt: 5 },
    { kind: 'tool', id: 't1', tool: 'Bash', toolKind: 'exec', status: 'running', input: {} }
  ]

  it('takes a message back with the agent updates sent with it', () => {
    expect(itemsBefore(items, 3).map((i) => i.id)).toEqual(['u1', 'r1'])
    expect(itemsBefore(items, 0)).toEqual([])
  })

  it('forks through an item, with tools left running shown as cut off', () => {
    expect(itemsThrough(items, 1).map((i) => i.id)).toEqual(['u1', 'r1'])
    const all = itemsThrough(items, 4)
    expect(all[4]).toMatchObject({ kind: 'tool', status: 'error' })
    expect(items[4]).toMatchObject({ status: 'running' })
  })
})
