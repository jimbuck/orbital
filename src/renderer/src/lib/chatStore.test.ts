import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatEvent, ChatEventEnvelope, ChatInput, ChatSnapshot } from '@shared/chat'
import { envelopes, fixtureItems, fixtureSnapshot, permissionRequest, streamingEvents } from '@renderer/components/body/chat/fixtures'
import {
  __flushChat,
  __resetChatStore,
  applyEnvelopes,
  applyEvent,
  chatState,
  connectChat,
  coreFromSnapshot,
  editQueued,
  queueHeld,
  removeQueued,
  saveQueued,
  sendChat,
  sendQueuedNow
} from './chatStore'

const TAB = 'tab-chat'

/* ---- The fold -------------------------------------------------------------- */

describe('the fold', () => {
  const base = coreFromSnapshot(fixtureSnapshot())

  it('upserts an item by id, leaving every other item the same object', () => {
    const edited = { ...fixtureItems[4], markdown: 'Rewritten.' } as (typeof fixtureItems)[number]
    const next = applyEvent(base, { t: 'item', item: edited })
    expect(next.items).toHaveLength(base.items.length)
    expect(next.items[4]).toBe(edited)
    expect(next.items[3]).toBe(base.items[3])
    expect(next.items[5]).toBe(base.items[5])

    const added = applyEvent(base, { t: 'item', item: { kind: 'notice', id: 'new', level: 'info', text: 'hi' } })
    expect(added.items).toHaveLength(base.items.length + 1)
    expect(added.items.at(-1)?.id).toBe('new')
  })

  it('creates an item from its first delta, appends the rest, and lets the whole item replace it', () => {
    let core = base
    core = applyEvent(core, { t: 'delta', itemId: 'd1', kind: 'assistant', text: 'Hel', parentId: 't-task' })
    core = applyEvent(core, { t: 'delta', itemId: 'd1', kind: 'assistant', text: 'lo' })
    expect(core.items.at(-1)).toEqual({ kind: 'assistant', id: 'd1', markdown: 'Hello', final: false, parentId: 't-task' })

    core = applyEvent(core, { t: 'delta', itemId: 'd2', kind: 'thinking', text: 'hm' })
    expect(core.items.at(-1)).toMatchObject({ kind: 'thinking', id: 'd2', text: 'hm', final: false })

    core = applyEvent(core, { t: 'item', item: { kind: 'assistant', id: 'd1', markdown: 'Hello.', final: true } })
    expect(core.items.find((i) => i.id === 'd1')).toEqual({ kind: 'assistant', id: 'd1', markdown: 'Hello.', final: true })
    // Upserted in place, not moved to the end.
    expect(core.items.at(-1)?.id).toBe('d2')
  })

  it('ignores a delta aimed at an item of another kind', () => {
    expect(applyEvent(base, { t: 'delta', itemId: 'u1', kind: 'assistant', text: 'x' })).toBe(base)
  })

  it('tracks requests: added, replaced by id, removed when done', () => {
    let core = applyEvent(base, { t: 'request', req: permissionRequest })
    expect(core.requests).toEqual([permissionRequest])
    core = applyEvent(core, { t: 'request', req: { ...permissionRequest, title: 'Again' } })
    expect(core.requests).toHaveLength(1)
    expect(core.requests[0]).toMatchObject({ title: 'Again' })
    core = applyEvent(core, { t: 'request-done', id: permissionRequest.id })
    expect(core.requests).toEqual([])
    expect(applyEvent(core, { t: 'request-done', id: 'nope' })).toBe(core)
  })

  it('follows the turn, stamps when it started, and copies its usage to the session', () => {
    let core = applyEvent(base, { t: 'turn', turnId: 't2', state: 'running' }, 5000)
    expect(core.turn).toMatchObject({ turnId: 't2', state: 'running', startedAt: 5000 })
    core = applyEvent(core, { t: 'turn', turnId: 't2', state: 'done', usage: { costUsd: 0.5 } }, 9000)
    expect(core.turn).toMatchObject({ state: 'done', startedAt: 5000, usage: { costUsd: 0.5 } })
    expect(core.session.lastTurnUsage).toEqual({ costUsd: 0.5 })
  })

  it('merges session facts and empties the items on a reset', () => {
    const core = applyEvent(base, { t: 'session', info: { model: 'haiku', permissionMode: 'plan' } })
    expect(core.session).toMatchObject({ model: 'haiku', permissionMode: 'plan', agentId: 'claude' })
    expect(applyEvent(core, { t: 'reset' }).items).toEqual([])
    expect(applyEvent(core, { t: 'reset', items: [fixtureItems[0]] }).items).toEqual([fixtureItems[0]])
  })

  it('skips envelopes the snapshot already holds and stops at a gap', () => {
    const noop: ChatEvent = { t: 'session', info: { model: 'x' } }
    const stale = applyEnvelopes(base, [{ tabId: TAB, seq: 100, event: noop }])
    expect(stale.core).toBe(base)

    const gap = applyEnvelopes(base, [
      { tabId: TAB, seq: 101, event: noop },
      { tabId: TAB, seq: 103, event: { t: 'session', info: { model: 'y' } } }
    ])
    expect(gap.gapAt).toBe(1)
    expect(gap.core.seq).toBe(101)
    expect(gap.core.session.model).toBe('x')

    const tolerant = applyEnvelopes(base, [{ tabId: TAB, seq: 140, event: noop }], { tolerateGaps: true })
    expect(tolerant.gapAt).toBeNull()
    expect(tolerant.core.seq).toBe(140)
  })

  it('folds a whole streamed turn into the items a snapshot of it would hold', () => {
    const { core, gapAt } = applyEnvelopes(base, envelopes(streamingEvents, 100))
    expect(gapAt).toBeNull()
    expect(core.seq).toBe(100 + streamingEvents.length)
    const tail = core.items.slice(base.items.length)
    expect(tail.map((i) => `${i.kind}:${i.id}`)).toEqual(['user:u2', 'thinking:th2', 'tool:t-run2', 'assistant:a3'])
    expect(tail[2]).toMatchObject({ status: 'ok' })
    expect(tail[3]).toMatchObject({ final: true, markdown: expect.stringContaining('src/main/status.test.ts') })
    expect(core.turn).toMatchObject({ turnId: 'turn-2', state: 'done' })
  })
})

/* ---- The connection -------------------------------------------------------- */

let bridge: ((env: ChatEventEnvelope) => void) | null
let snapshots: ChatSnapshot[]
let pendingSnapshot: ((s: ChatSnapshot) => void) | null
let sent: ChatInput[]
let sendFails: boolean
/** chatSend and chatSetQueued calls, in the order main would get them. */
let calls: string[]
const chatSnapshot = vi.fn()

const emit = (events: ChatEvent[], after: number): void => {
  for (const env of envelopes(events, after)) bridge?.(env)
}
const settle = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  __resetChatStore()
  bridge = null
  snapshots = [fixtureSnapshot()]
  pendingSnapshot = null
  sent = []
  sendFails = false
  calls = []
  chatSnapshot.mockReset()
  chatSnapshot.mockImplementation(() => {
    const next = snapshots.shift()
    if (next) return Promise.resolve(next)
    return new Promise<ChatSnapshot>((resolve) => {
      pendingSnapshot = resolve
    })
  })
  vi.stubGlobal('orbital', {
    onChatEvent: (cb: (env: ChatEventEnvelope) => void) => {
      bridge = cb
      return () => {
        bridge = null
      }
    },
    chatSnapshot,
    chatSend: vi.fn(async (_tabId: string, input: ChatInput) => {
      calls.push(`send ${input.text}`)
      if (sendFails) throw new Error('no session')
      sent.push(input)
    }),
    chatSetQueued: vi.fn(async (_tabId: string, queued: boolean) => {
      calls.push(`queued ${queued}`)
    })
  })
})

afterEach(() => {
  __resetChatStore()
  vi.unstubAllGlobals()
})

describe('connectChat', () => {
  it('loads the snapshot, then folds what arrives after it', async () => {
    const off = connectChat(TAB)
    expect(chatState(TAB)?.phase).toBe('loading')
    await settle()
    expect(chatState(TAB)).toMatchObject({ phase: 'live', seq: 100 })
    expect(chatState(TAB)?.items).toHaveLength(fixtureItems.length)

    emit(streamingEvents.slice(0, 3), 100)
    // Not folded until the frame.
    expect(chatState(TAB)?.seq).toBe(100)
    __flushChat(TAB)
    expect(chatState(TAB)).toMatchObject({ seq: 103, turn: { state: 'running' } })
    off()
  })

  it('holds envelopes that arrive during the snapshot fetch, and drops the ones it already covers', async () => {
    snapshots = []
    const off = connectChat(TAB)
    // 100 is inside the snapshot; 101 is news.
    bridge?.({ tabId: TAB, seq: 100, event: { t: 'session', info: { model: 'stale' } } })
    bridge?.({ tabId: TAB, seq: 101, event: { t: 'session', info: { permissionMode: 'plan' } } })
    pendingSnapshot?.(fixtureSnapshot())
    await settle()
    expect(chatState(TAB)).toMatchObject({ seq: 101, session: { model: 'opus', permissionMode: 'plan' } })
    off()
  })

  it('resyncs from a fresh snapshot when an envelope is missing', async () => {
    const off = connectChat(TAB)
    await settle()
    snapshots = [fixtureSnapshot({ seq: 104, items: [fixtureItems[0]] })]
    // 101 never arrives.
    bridge?.({ tabId: TAB, seq: 102, event: { t: 'session', info: { model: 'lost' } } })
    bridge?.({ tabId: TAB, seq: 105, event: { t: 'session', info: { model: 'haiku' } } })
    __flushChat(TAB)
    expect(chatSnapshot).toHaveBeenCalledTimes(2)
    // The conversation stays up while the snapshot is fetched.
    expect(chatState(TAB)?.phase).toBe('live')
    await settle()
    expect(chatState(TAB)).toMatchObject({ seq: 105, items: [fixtureItems[0]], session: { model: 'haiku' } })
    off()
  })

  it('stops resyncing when a fresh snapshot does not close the gap', async () => {
    const off = connectChat(TAB)
    await settle()
    // Main numbers sparsely: the snapshot is current and the hole is still there.
    snapshots = [fixtureSnapshot({ seq: 100 })]
    bridge?.({ tabId: TAB, seq: 110, event: { t: 'session', info: { model: 'a' } } })
    __flushChat(TAB)
    await settle()
    expect(chatState(TAB)).toMatchObject({ seq: 110, session: { model: 'a' } })
    bridge?.({ tabId: TAB, seq: 120, event: { t: 'session', info: { model: 'b' } } })
    __flushChat(TAB)
    expect(chatState(TAB)).toMatchObject({ seq: 120, session: { model: 'b' } })
    expect(chatSnapshot).toHaveBeenCalledTimes(2)
    off()
  })

  it('reports a snapshot that cannot be fetched', async () => {
    chatSnapshot.mockImplementation(() => Promise.reject(new Error('no such tab')))
    const off = connectChat(TAB)
    await settle()
    expect(chatState(TAB)).toMatchObject({ phase: 'failed', loadError: 'no such tab' })
    off()
  })

  it('shares one connection between two views and drops the state with the last', async () => {
    const off1 = connectChat(TAB)
    const off2 = connectChat(TAB)
    await settle()
    expect(chatSnapshot).toHaveBeenCalledTimes(1)
    off1()
    expect(chatState(TAB)).toBeDefined()
    expect(bridge).not.toBeNull()
    off2()
    expect(chatState(TAB)).toBeUndefined()
    expect(bridge).toBeNull()
  })
})

describe('sending and the queue', () => {
  const connect = async (overrides: Partial<ChatSnapshot> = {}): Promise<() => void> => {
    snapshots = [fixtureSnapshot(overrides)]
    const off = connectChat(TAB)
    await settle()
    return off
  }

  it('sends straight away when nothing is running', async () => {
    const off = await connect()
    await expect(sendChat(TAB, { text: 'hello' })).resolves.toBe('sent')
    expect(sent).toEqual([{ text: 'hello' }])
    off()
  })

  it('queues during a turn and sends one message per finished turn', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await expect(sendChat(TAB, { text: 'first' })).resolves.toBe('queued')
    await expect(sendChat(TAB, { text: 'second' })).resolves.toBe('queued')
    expect(sent).toEqual([])
    expect(chatState(TAB)?.queue.map((q) => q.text)).toEqual(['first', 'second'])

    emit([{ t: 'turn', turnId: 'turn-1', state: 'done' }], 100)
    __flushChat(TAB)
    await settle()
    expect(sent).toEqual([{ text: 'first', images: undefined }])
    expect(chatState(TAB)?.queue.map((q) => q.text)).toEqual(['second'])

    // Nothing more goes until the turn that message started has itself finished.
    emit([{ t: 'session', info: { model: 'opus' } }], 101)
    __flushChat(TAB)
    expect(sent).toHaveLength(1)

    emit(
      [
        { t: 'turn', turnId: 'turn-2', state: 'running' },
        { t: 'turn', turnId: 'turn-2', state: 'done' }
      ],
      102
    )
    __flushChat(TAB)
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['first', 'second'])
    expect(chatState(TAB)?.queue).toEqual([])
    off()
  })

  it('holds the queue at a message being edited, and lets it go on save', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await sendChat(TAB, { text: 'one' })
    await sendChat(TAB, { text: 'two' })
    await sendChat(TAB, { text: 'three' })
    const second = chatState(TAB)!.queue[1].id
    editQueued(TAB, second)

    // The first goes as usual.
    emit([{ t: 'turn', turnId: 'turn-1', state: 'done' }], 100)
    __flushChat(TAB)
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['one'])

    // Its turn ends while the second is still open: nothing goes.
    emit(
      [
        { t: 'turn', turnId: 'turn-2', state: 'running' },
        { t: 'turn', turnId: 'turn-2', state: 'done' }
      ],
      101
    )
    __flushChat(TAB)
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['one'])
    expect(chatState(TAB)?.queue.map((q) => q.text)).toEqual(['two', 'three'])

    // Saving sends the edited text; the third still waits on its turn.
    saveQueued(TAB, second, '  two, edited  ')
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['one', 'two, edited'])
    expect(chatState(TAB)?.queue.map((q) => q.text)).toEqual(['three'])
    off()
  })

  it('keeps the text on a cancelled edit, and drops a message edited to nothing', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await sendChat(TAB, { text: 'keep' })
    await sendChat(TAB, { text: 'drop' })
    const [a, b] = chatState(TAB)!.queue.map((q) => q.id)
    editQueued(TAB, a)
    saveQueued(TAB, a)
    editQueued(TAB, b)
    saveQueued(TAB, b, '   ')
    expect(chatState(TAB)?.queue).toEqual([{ id: a, text: 'keep' }])
    off()
  })

  it('holds the queue after an interrupt until the user sends it', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await sendChat(TAB, { text: 'next' })
    emit([{ t: 'turn', turnId: 'turn-1', state: 'interrupted' }], 100)
    __flushChat(TAB)
    await settle()
    expect(sent).toEqual([])
    expect(queueHeld(chatState(TAB))).toBe(true)

    sendQueuedNow(TAB)
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['next'])
    expect(chatState(TAB)?.queue).toEqual([])
    off()
  })

  it('does not send a queued message while a request is waiting', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await sendChat(TAB, { text: 'later' })
    emit(
      [
        { t: 'request', req: permissionRequest },
        { t: 'turn', turnId: 'turn-1', state: 'done' }
      ],
      100
    )
    __flushChat(TAB)
    await settle()
    expect(sent).toEqual([])
    emit([{ t: 'request-done', id: permissionRequest.id }], 102)
    __flushChat(TAB)
    await settle()
    expect(sent.map((s) => s.text)).toEqual(['later'])
    off()
  })

  it('lets a queued message be taken back', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    await sendChat(TAB, { text: 'oops' })
    const id = chatState(TAB)!.queue[0].id
    removeQueued(TAB, id)
    expect(chatState(TAB)?.queue).toEqual([])
    expect(calls).toEqual(['queued false', 'queued true', 'queued false'])
    off()
  })

  it('tells main while messages are queued, and only after the send that empties the queue', async () => {
    const off = await connect({ turn: { turnId: 'turn-1', state: 'running' } })
    // The first load tells main the (empty) queue as it stands.
    expect(calls).toEqual(['queued false'])
    await sendChat(TAB, { text: 'first' })
    await sendChat(TAB, { text: 'second' })
    expect(calls).toEqual(['queued false', 'queued true'])
    emit([{ t: 'turn', turnId: 'turn-1', state: 'done' }], 100)
    __flushChat(TAB)
    await settle()
    // Still one queued: nothing new to say.
    expect(calls).toEqual(['queued false', 'queued true', 'send first'])
    emit(
      [
        { t: 'turn', turnId: 'turn-2', state: 'running' },
        { t: 'turn', turnId: 'turn-2', state: 'done' }
      ],
      101
    )
    __flushChat(TAB)
    await settle()
    // The send is in line in main before main hears the queue is empty.
    expect(calls).toEqual(['queued false', 'queued true', 'send first', 'send second', 'queued false'])
    off()
  })

  it('rejects and records why when main refuses a send', async () => {
    const off = await connect()
    sendFails = true
    await expect(sendChat(TAB, { text: 'hello' })).rejects.toThrow('no session')
    expect(chatState(TAB)?.sendError).toBe('no session')
    sendFails = false
    await sendChat(TAB, { text: 'again' })
    expect(chatState(TAB)?.sendError).toBeNull()
    off()
  })
})
