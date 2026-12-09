import { create } from 'zustand'
import type {
  ChatEvent,
  ChatEventEnvelope,
  ChatImage,
  ChatInput,
  ChatRequest,
  ChatSessionInfo,
  ChatSnapshot,
  TurnItem,
  TurnState,
  TurnUsage
} from '@shared/chat'
import { fireAndForget } from './bridge'
import { onChatEvent } from './chatStream'

/**
 * A chat tab's conversation, as the renderer holds it.
 *
 * Main owns the truth: an append-only, numbered event log per tab. This module
 * loads a `ChatSnapshot`, then folds every envelope numbered after it into the
 * same shape, so a remount, a reload or (later) a remote client all arrive at
 * one state by one route. Two halves:
 *
 *  - the fold (`coreFromSnapshot`, `applyEvent`, `applyEnvelopes`) is pure, and
 *    keeps the identity of every item an event did not touch, which is what
 *    lets a long conversation re-render only the row that changed;
 *  - the connection (`connectChat`) owns the subscription, the snapshot fetch,
 *    resync on a gap, and the queue of messages typed while a turn was running.
 */

/* ---- The fold ------------------------------------------------------------ */

export interface ChatTurn {
  turnId: string
  state: TurnState
  usage?: TurnUsage
  error?: string
  /**
   * When this renderer saw the turn start (epoch ms). Absent for a turn that
   * was already running in the snapshot: its real start is not known here, and
   * a timer counting from "when you opened the tab" would be a made-up number.
   */
  startedAt?: number
}

export interface ChatCore {
  /** The last envelope folded in (or the snapshot's cut-point). */
  seq: number
  session: ChatSessionInfo
  turn: ChatTurn | null
  items: TurnItem[]
  requests: ChatRequest[]
}

export function coreFromSnapshot(snapshot: ChatSnapshot): ChatCore {
  return {
    seq: snapshot.seq,
    session: snapshot.session,
    turn: snapshot.turn ? { ...snapshot.turn } : null,
    items: snapshot.items,
    requests: snapshot.requests
  }
}

/** Index of the item with `id`, searching from the end: events nearly always touch the newest rows. */
function indexOfItem(items: readonly TurnItem[], id: string): number {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].id === id) return i
  return -1
}

function withItem(items: TurnItem[], index: number, item: TurnItem): TurnItem[] {
  const next = items.slice()
  next[index] = item
  return next
}

/** Fold one event into the state. Returns the same object when nothing changed. */
export function applyEvent(core: ChatCore, event: ChatEvent, now: number = Date.now()): ChatCore {
  switch (event.t) {
    case 'session':
      return { ...core, session: { ...core.session, ...event.info } }

    case 'turn': {
      const prev = core.turn
      const sameTurn = prev?.turnId === event.turnId
      const turn: ChatTurn = {
        turnId: event.turnId,
        state: event.state,
        usage: event.usage ?? (sameTurn ? prev?.usage : undefined),
        error: event.error,
        startedAt: sameTurn ? prev?.startedAt : event.state === 'running' ? now : undefined
      }
      // The finished turn's usage is also what the header's meter reads.
      const session = event.usage ? { ...core.session, lastTurnUsage: event.usage } : core.session
      return { ...core, turn, session }
    }

    case 'item': {
      const at = indexOfItem(core.items, event.item.id)
      if (at === -1) return { ...core, items: [...core.items, event.item] }
      return { ...core, items: withItem(core.items, at, event.item) }
    }

    case 'delta': {
      if (!event.text) return core
      const at = indexOfItem(core.items, event.itemId)
      if (at === -1) {
        const fresh: TurnItem =
          event.kind === 'assistant'
            ? { kind: 'assistant', id: event.itemId, markdown: event.text, final: false, parentId: event.parentId }
            : { kind: 'thinking', id: event.itemId, text: event.text, final: false, parentId: event.parentId }
        return { ...core, items: [...core.items, fresh] }
      }
      const cur = core.items[at]
      if (cur.kind === 'assistant' && event.kind === 'assistant') {
        return { ...core, items: withItem(core.items, at, { ...cur, markdown: cur.markdown + event.text, final: false }) }
      }
      if (cur.kind === 'thinking' && event.kind === 'thinking') {
        return { ...core, items: withItem(core.items, at, { ...cur, text: cur.text + event.text, final: false }) }
      }
      // A delta for an item of another kind is a driver bug; the whole item
      // that follows every delta run will put it right.
      return core
    }

    case 'request': {
      const at = core.requests.findIndex((r) => r.id === event.req.id)
      if (at === -1) return { ...core, requests: [...core.requests, event.req] }
      const requests = core.requests.slice()
      requests[at] = event.req
      return { ...core, requests }
    }

    case 'request-done': {
      if (!core.requests.some((r) => r.id === event.id)) return core
      return { ...core, requests: core.requests.filter((r) => r.id !== event.id) }
    }

    case 'reset':
      // A finished turn's footer went with the items it ended (as main's fold does).
      return { ...core, items: event.items ?? [], turn: core.turn?.state === 'running' ? core.turn : null }
  }
}

/**
 * Fold a run of envelopes, in order. Ones at or below `core.seq` were already
 * part of the snapshot and are skipped. A jump of more than one stops the fold:
 * `gapAt` is the index of the first envelope NOT applied, and the caller
 * resyncs from a fresh snapshot before going on.
 */
export function applyEnvelopes(
  core: ChatCore,
  envelopes: readonly ChatEventEnvelope[],
  opts: { tolerateGaps?: boolean; now?: number } = {}
): { core: ChatCore; gapAt: number | null } {
  let next = core
  for (let i = 0; i < envelopes.length; i++) {
    const env = envelopes[i]
    if (env.seq <= next.seq) continue
    if (env.seq > next.seq + 1 && !opts.tolerateGaps) return { core: next, gapAt: i }
    next = { ...applyEvent(next, env.event, opts.now), seq: env.seq }
  }
  return { core: next, gapAt: null }
}

/* ---- The store ----------------------------------------------------------- */

/** A message typed while a turn was running, waiting for it to finish. */
export interface QueuedInput {
  id: string
  text: string
  images?: ChatImage[]
  /**
   * Open for editing. The queue stops at it: messages ahead of it still go,
   * and it (with everything behind it) waits until the edit is saved.
   */
  editing?: boolean
}

export interface ChatTabState extends ChatCore {
  /** `loading` until the first snapshot lands; `failed` when it could not be fetched. */
  phase: 'loading' | 'live' | 'failed'
  /** Why the snapshot could not be fetched. */
  loadError: string | null
  queue: QueuedInput[]
  /** Why the last send failed, until the next one succeeds. */
  sendError: string | null
}

interface ChatStore {
  tabs: Record<string, ChatTabState>
}

export const useChatStore = create<ChatStore>(() => ({ tabs: {} }))

/** One slice of one tab's chat state. `undefined` reaches the selector before the tab has connected. */
export function useChat<T>(tabId: string, selector: (state: ChatTabState | undefined) => T): T {
  return useChatStore((s) => selector(s.tabs[tabId]))
}

export function chatState(tabId: string): ChatTabState | undefined {
  return useChatStore.getState().tabs[tabId]
}

const EMPTY_SESSION = (tabId: string): ChatSessionInfo => ({
  tabId,
  agentId: '',
  provider: '',
  driver: 'claude-sdk',
  capabilities: {
    streaming: false,
    images: false,
    permissions: false,
    planMode: false,
    interrupt: false,
    resume: false,
    setModel: false,
    setPermissionMode: false,
    slashCommands: false,
    terminalView: false,
    artifacts: false,
    publish: false
  },
  state: 'idle'
})

function blank(tabId: string): ChatTabState {
  return {
    phase: 'loading',
    loadError: null,
    queue: [],
    sendError: null,
    seq: -1,
    session: EMPTY_SESSION(tabId),
    turn: null,
    items: [],
    requests: []
  }
}

function patchTab(tabId: string, patch: Partial<ChatTabState>): void {
  useChatStore.setState((s) => ({ tabs: { ...s.tabs, [tabId]: { ...(s.tabs[tabId] ?? blank(tabId)), ...patch } } }))
}

/* ---- The connection ------------------------------------------------------ */

interface Conn {
  refs: number
  unsub: () => void
  /** Envelopes not yet folded: everything during a snapshot fetch, one frame's worth otherwise. */
  pending: ChatEventEnvelope[]
  loading: boolean
  /** A fold is scheduled for the next frame. */
  cancelScheduled: (() => void) | null
  /**
   * Set when a gap was still there after a fresh snapshot. Then the numbering
   * itself is not contiguous, and resyncing on every event would loop forever
   * for nothing; the tab folds what it is given from there on.
   */
  tolerateGaps: boolean
  /** A send is on its way to main, or main has it and the turn has not been announced yet. */
  awaitingTurn: boolean
  awaitingTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
}

const conns = new Map<string, Conn>()

/** How long a send may go without a turn starting before the queue stops waiting on it. */
const AWAIT_TURN_MS = 15_000

/**
 * Fold at most once per frame. A streaming reply arrives as dozens of deltas a
 * second, each its own IPC message; one store write per message would mean one
 * React pass per token. The timer is the fallback for a window that is not
 * painting (minimised, occluded), where animation frames stop but a queued
 * message still has to be sent when its turn comes.
 */
function schedule(tabId: string, conn: Conn): void {
  if (conn.cancelScheduled || conn.loading) return
  let done = false
  const run = (): void => {
    if (done) return
    done = true
    conn.cancelScheduled?.()
    conn.cancelScheduled = null
    fold(tabId, conn)
  }
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : null
  const timer = setTimeout(run, 60)
  conn.cancelScheduled = () => {
    done = true
    if (raf !== null) cancelAnimationFrame(raf)
    clearTimeout(timer)
  }
}

function fold(tabId: string, conn: Conn): void {
  if (conn.disposed || conn.loading || conn.pending.length === 0) return
  const state = chatState(tabId)
  if (!state || state.phase !== 'live') return
  const envelopes = conn.pending
  conn.pending = []
  const { core, gapAt } = applyEnvelopes(state, envelopes, { tolerateGaps: conn.tolerateGaps })
  if (core !== state) patchTab(tabId, core)
  // Any word about a turn means main has taken the send up. Checked on the
  // batch, not the result: a short turn can start AND finish within one frame.
  if (envelopes.some((e) => e.seq > state.seq && e.event.t === 'turn')) settleAwaiting(conn)
  if (gapAt !== null) {
    // Events were lost between main and here. Keep what arrived after the hole
    // and start again from a fresh snapshot.
    conn.pending = envelopes.slice(gapAt)
    load(tabId, conn, true)
    return
  }
  drainQueue(tabId, conn)
}

function load(tabId: string, conn: Conn, resync = false): void {
  if (conn.loading) return
  conn.loading = true
  conn.cancelScheduled?.()
  conn.cancelScheduled = null
  // A resync keeps the conversation on screen while the snapshot is fetched.
  if (!resync) patchTab(tabId, { phase: 'loading', loadError: null })
  window.orbital
    .chatSnapshot(tabId)
    .then((snapshot) => {
      if (conn.disposed) return
      conn.loading = false
      const core = coreFromSnapshot(snapshot)
      const first = conn.pending.find((e) => e.seq > core.seq)
      if (resync && first && first.seq > core.seq + 1) conn.tolerateGaps = true
      patchTab(tabId, { ...core, phase: 'live', loadError: null })
      // A reloaded window starts with no queue: main may still think it has one.
      if (!resync) reportQueued(tabId, true)
      if (conn.pending.length > 0) fold(tabId, conn)
      else drainQueue(tabId, conn)
    })
    .catch((err: unknown) => {
      if (conn.disposed) return
      conn.loading = false
      // A failed resync leaves the conversation as it was; the next gap tries again.
      if (resync) return
      patchTab(tabId, { phase: 'failed', loadError: err instanceof Error ? err.message : String(err) })
    })
}

/**
 * Attach a view to a tab's conversation: subscribe, fetch the snapshot, keep
 * folding. Counted, so two views of one tab share one connection; the returned
 * function detaches. The state of a tab with nothing queued is dropped with its
 * last view, since a snapshot rebuilds all of it.
 */
export function connectChat(tabId: string): () => void {
  let conn = conns.get(tabId)
  if (!conn) {
    const created: Conn = {
      refs: 0,
      unsub: () => {},
      pending: [],
      loading: false,
      cancelScheduled: null,
      tolerateGaps: false,
      awaitingTurn: false,
      awaitingTimer: null,
      disposed: false
    }
    created.unsub = onChatEvent(tabId, (env) => {
      created.pending.push(env)
      schedule(tabId, created)
    })
    conns.set(tabId, created)
    conn = created
    load(tabId, created)
  }
  conn.refs++
  const held = conn
  let released = false
  return () => {
    if (released) return
    released = true
    held.refs--
    if (held.refs > 0) return
    held.disposed = true
    held.unsub()
    held.cancelScheduled?.()
    if (held.awaitingTimer) clearTimeout(held.awaitingTimer)
    if (conns.get(tabId) === held) conns.delete(tabId)
    const state = chatState(tabId)
    if (state && state.queue.length === 0) {
      useChatStore.setState((s) => {
        const tabs = { ...s.tabs }
        delete tabs[tabId]
        return { tabs }
      })
    }
  }
}

/** Fetch the snapshot again (the Retry button on a failed load). */
export function reloadChat(tabId: string): void {
  const conn = conns.get(tabId)
  if (conn) load(tabId, conn)
}

/* ---- Sending, and the queue ---------------------------------------------- */

/**
 * Why messages typed during a turn are QUEUED here rather than blocked or
 * passed straight through:
 *
 *  - blocking makes the user wait out a turn that can run for minutes before
 *    they may write down the next thing;
 *  - passing through means something different per driver (the Claude SDK
 *    takes input mid-turn, others reject it or interleave it), and the IPC
 *    contract promises none of those.
 *
 * A queue in the renderer behaves the same for every agent and stays visible
 * and cancellable until the moment it is sent. One message goes per finished
 * turn. After an interrupt or an error the queue HOLDS: the user stopped the
 * agent, or it fell over, and firing the next instruction into that without
 * being asked would be the wrong kind of helpful.
 */

function settleAwaiting(conn: Conn): void {
  conn.awaitingTurn = false
  if (conn.awaitingTimer) clearTimeout(conn.awaitingTimer)
  conn.awaitingTimer = null
}

/** Whether a message sent now would land in a running turn (or race one that is starting). */
export function isBusy(state: ChatTabState | undefined, tabId?: string): boolean {
  if (!state) return false
  if (state.turn?.state === 'running') return true
  return !!tabId && !!conns.get(tabId)?.awaitingTurn
}

let queueSeq = 0

/** What main was last told about each tab's queue (see reportQueued). */
const reportedQueued = new Map<string, boolean>()

/**
 * Tell main whether this tab has messages queued, when that changed (or
 * always, with `force`). Main holds agent updates back while it does, so the
 * human's message goes first when the turn ends. Called after any send that
 * emptied the queue, so main has that send in line before it hears.
 */
function reportQueued(tabId: string, force = false): void {
  const queued = (chatState(tabId)?.queue.length ?? 0) > 0
  if (!force && (reportedQueued.get(tabId) ?? false) === queued) return
  reportedQueued.set(tabId, queued)
  fireAndForget(window.orbital.chatSetQueued(tabId, queued))
}

function dispatch(tabId: string, input: ChatInput): Promise<void> {
  const conn = conns.get(tabId)
  if (conn) {
    conn.awaitingTurn = true
    if (conn.awaitingTimer) clearTimeout(conn.awaitingTimer)
    conn.awaitingTimer = setTimeout(() => {
      // No turn ever started (a slash command that only printed, say).
      settleAwaiting(conn)
      drainQueue(tabId, conn)
    }, AWAIT_TURN_MS)
  }
  return window.orbital.chatSend(tabId, input).then(
    () => {
      patchTab(tabId, { sendError: null })
    },
    (err: unknown) => {
      if (conn) settleAwaiting(conn)
      patchTab(tabId, { sendError: err instanceof Error ? err.message : String(err) })
      throw err
    }
  )
}

function drainQueue(tabId: string, conn: Conn): void {
  if (conn.disposed || conn.awaitingTurn) return
  const state = chatState(tabId)
  if (!state || state.phase !== 'live' || state.queue.length === 0 || state.requests.length > 0) return
  // Only a turn that finished cleanly lets the queue through — see the note above.
  if (state.turn !== null && state.turn.state !== 'done') return
  const [next, ...rest] = state.queue
  // Being edited: it waits for the save, and so does everything behind it.
  if (next.editing) return
  patchTab(tabId, { queue: rest })
  dispatch(tabId, { text: next.text, images: next.images }).catch(() => {
    // Put it back at the head, so a failed send loses nothing.
    const cur = chatState(tabId)
    if (cur) patchTab(tabId, { queue: [next, ...cur.queue] })
    reportQueued(tabId)
  })
  reportQueued(tabId)
}

/**
 * Send a message, or queue it when a turn is running. Resolves to which
 * happened; rejects (with the draft untouched by this module) when main
 * refused the send.
 */
export async function sendChat(tabId: string, input: ChatInput): Promise<'sent' | 'queued'> {
  const state = chatState(tabId)
  if (isBusy(state, tabId) || (state?.queue.length ?? 0) > 0) {
    const queued: QueuedInput = { id: `q${++queueSeq}`, text: input.text, images: input.images }
    patchTab(tabId, { queue: [...(state?.queue ?? []), queued] })
    reportQueued(tabId)
    return 'queued'
  }
  await dispatch(tabId, input)
  return 'sent'
}

export function removeQueued(tabId: string, id: string): void {
  const state = chatState(tabId)
  if (state) patchTab(tabId, { queue: state.queue.filter((q) => q.id !== id) })
  reportQueued(tabId)
}

/** Open a queued message for editing: it (and what is behind it) waits until saved. */
export function editQueued(tabId: string, id: string): void {
  const state = chatState(tabId)
  if (!state?.queue.some((q) => q.id === id)) return
  patchTab(tabId, { queue: state.queue.map((q) => (q.id === id ? { ...q, editing: true } : q)) })
}

/**
 * Save an edited queued message, or drop it when the edit left it empty. It
 * keeps its place; if the turn it waited on has already finished, it goes now.
 * `text` undefined keeps the text as it was (the edit was cancelled).
 */
export function saveQueued(tabId: string, id: string, text?: string): void {
  const state = chatState(tabId)
  const entry = state?.queue.find((q) => q.id === id)
  if (!state || !entry) return
  const next = text === undefined ? entry.text : text.trim()
  const queue =
    !next && !entry.images?.length
      ? state.queue.filter((q) => q.id !== id)
      : state.queue.map((q) => (q.id === id ? { id: q.id, text: next, ...(q.images ? { images: q.images } : {}) } : q))
  patchTab(tabId, { queue })
  reportQueued(tabId)
  const conn = conns.get(tabId)
  if (conn) drainQueue(tabId, conn)
}

/** Send the head of a held queue now (after an interrupt or an error). */
export function sendQueuedNow(tabId: string): void {
  const state = chatState(tabId)
  if (!state || state.queue.length === 0 || isBusy(state, tabId)) return
  const [next, ...rest] = state.queue
  if (next.editing) return
  patchTab(tabId, { queue: rest })
  dispatch(tabId, { text: next.text, images: next.images }).catch(() => {
    const cur = chatState(tabId)
    if (cur) patchTab(tabId, { queue: [next, ...cur.queue] })
    reportQueued(tabId)
  })
  reportQueued(tabId)
}

/** Whether the queue is waiting on the user rather than on a turn. */
export function queueHeld(state: ChatTabState | undefined): boolean {
  if (!state || state.queue.length === 0) return false
  return state.turn !== null && (state.turn.state === 'interrupted' || state.turn.state === 'error')
}

/* ---- Test hooks ---------------------------------------------------------- */

/** Fold whatever is pending for a tab now, instead of on the next frame. */
export function __flushChat(tabId: string): void {
  const conn = conns.get(tabId)
  if (!conn) return
  conn.cancelScheduled?.()
  conn.cancelScheduled = null
  fold(tabId, conn)
}

/** Drop every connection and all state. */
export function __resetChatStore(): void {
  for (const conn of conns.values()) {
    conn.disposed = true
    conn.unsub()
    conn.cancelScheduled?.()
    if (conn.awaitingTimer) clearTimeout(conn.awaitingTimer)
  }
  conns.clear()
  reportedQueued.clear()
  queueSeq = 0
  useChatStore.setState({ tabs: {} })
}
