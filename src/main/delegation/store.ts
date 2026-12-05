import type {
  Delegation,
  DelegationDirection,
  DelegationMessage,
  DelegationMessageKind,
  DelegationOutcome
} from '@shared/types'

export interface NewDelegation {
  projectId: string
  parentTabId: string
  rootTabId: string
  depth: number
  brief: string
}

export interface NewDelegationMessage {
  delegationId: string
  direction: DelegationDirection
  kind: DelegationMessageKind
  text: string
  auto?: boolean
}

/**
 * What delegation needs from storage. The SQLite tables implement it
 * (`tables.delegations`); tests use {@link memoryDelegationStore}.
 */
export interface DelegationStore {
  /** Numbered `@seq` within its project. */
  create(input: NewDelegation): Delegation
  get(id: string): Delegation | undefined
  bySeq(projectId: string, seq: number): Delegation | undefined
  byChildTab(tabId: string): Delegation | undefined
  /** A project's delegations, oldest first. */
  list(projectId: string): Delegation[]
  /** The child's tab, and the worktree delegation opened for it (null: it started in an existing one). */
  setChild(id: string, tabId: string, worktreeId?: string | null): void
  /** Hand an orphaned child to another living ancestor, or to nobody (null). */
  setParent(id: string, tabId: string | null): void
  setOutcome(id: string, outcome: DelegationOutcome | null, result?: string | null): void
  /** The child's last transcript lines, saved as its tab closes. */
  setTranscript(id: string, text: string): void
  addWake(id: string): void
  /** Automatic wakes across a tree (the sum of its delegations'). */
  rootWakes(rootTabId: string): number
  /** Zero the wake counters of every delegation in a tree (the human carried on in its root). */
  resetWakes(rootTabId: string): void
  /** Delegations under a root still open: no outcome yet, blocked, or orphaned (still running). */
  openUnderRoot(rootTabId: string): number
  /** Every open delegation, in every project, oldest first (restart reconciliation). */
  listOpen(): Delegation[]
  /** Tabs with undelivered messages waiting for them. */
  pendingReceivers(): string[]
  addMessage(input: NewDelegationMessage): DelegationMessage
  messages(delegationId: string): DelegationMessage[]
  /**
   * The tab's inbox, oldest first: undelivered reports from its children
   * (it is their parent) and undelivered steers to it (it is the child).
   */
  inbox(tabId: string): DelegationMessage[]
  markDelivered(ids: string[]): void
  /** Put delivered messages back in their inbox (the turn that carried them errored). */
  markUndelivered(ids: string[]): void
}

/**
 * Whether a delegation is still open: no outcome yet, blocked (an answer lets
 * it carry on), or orphaned (its parent closed but it is still running).
 */
export function isOpen(outcome: DelegationOutcome | null): boolean {
  return outcome === null || outcome === 'blocked' || outcome === 'orphaned'
}

/** In-memory {@link DelegationStore}, for tests. */
export function memoryDelegationStore(now: () => number = Date.now): DelegationStore & {
  /** A tab's row went: its id goes NULL wherever it is used, as ON DELETE SET NULL does. */
  tabRemoved(tabId: string): void
} {
  const rows = new Map<string, Delegation>()
  const msgs: DelegationMessage[] = []
  let ids = 0
  const open = (d: Delegation): boolean => isOpen(d.outcome)
  const store: DelegationStore & { tabRemoved(tabId: string): void } = {
    tabRemoved(tabId) {
      for (const d of rows.values()) {
        if (d.parentTabId === tabId) d.parentTabId = null
        if (d.childTabId === tabId) d.childTabId = null
        if (d.rootTabId === tabId) d.rootTabId = null
      }
    },
    create(input) {
      const seq = Math.max(0, ...[...rows.values()].filter((d) => d.projectId === input.projectId).map((d) => d.seq)) + 1
      const t = now()
      const d: Delegation = {
        id: `d${++ids}`,
        seq,
        ...input,
        childTabId: null,
        outcome: null,
        result: null,
        autoWakes: 0,
        transcript: null,
        worktreeId: null,
        createdAt: t,
        updatedAt: t
      }
      rows.set(d.id, d)
      return { ...d }
    },
    get: (id) => (rows.has(id) ? { ...rows.get(id)! } : undefined),
    bySeq: (projectId, seq) => [...rows.values()].find((d) => d.projectId === projectId && d.seq === seq),
    byChildTab: (tabId) => [...rows.values()].find((d) => d.childTabId === tabId),
    list: (projectId) => [...rows.values()].filter((d) => d.projectId === projectId).map((d) => ({ ...d })),
    setChild(id, tabId, worktreeId = null) {
      const d = rows.get(id)
      if (d) Object.assign(d, { childTabId: tabId, worktreeId, updatedAt: now() })
    },
    setParent(id, tabId) {
      const d = rows.get(id)
      if (d) Object.assign(d, { parentTabId: tabId, updatedAt: now() })
    },
    setTranscript(id, text) {
      const d = rows.get(id)
      if (d) d.transcript = text
    },
    setOutcome(id, outcome, result) {
      const d = rows.get(id)
      if (d) Object.assign(d, { outcome, ...(result !== undefined ? { result } : {}), updatedAt: now() })
    },
    addWake(id) {
      const d = rows.get(id)
      if (d) d.autoWakes += 1
    },
    rootWakes: (rootTabId) => [...rows.values()].filter((d) => d.rootTabId === rootTabId).reduce((n, d) => n + d.autoWakes, 0),
    resetWakes(rootTabId) {
      for (const d of rows.values()) if (d.rootTabId === rootTabId) d.autoWakes = 0
    },
    openUnderRoot: (rootTabId) => [...rows.values()].filter((d) => d.rootTabId === rootTabId && open(d)).length,
    listOpen: () => [...rows.values()].filter(open).map((d) => ({ ...d })),
    pendingReceivers: () => [
      ...new Set(
        msgs
          .filter((m) => m.deliveredAt === null)
          .map((m) => {
            const d = rows.get(m.delegationId)
            return m.direction === 'up' ? d?.parentTabId : d?.childTabId
          })
          .filter((t): t is string => !!t)
      )
    ],
    addMessage(input) {
      const m: DelegationMessage = { id: `m${++ids}`, auto: false, ...input, createdAt: now(), deliveredAt: null }
      msgs.push(m)
      const d = rows.get(input.delegationId)
      if (d) d.updatedAt = m.createdAt
      return { ...m }
    },
    messages: (delegationId) => msgs.filter((m) => m.delegationId === delegationId).map((m) => ({ ...m })),
    inbox: (tabId) =>
      msgs
        .filter((m) => {
          if (m.deliveredAt !== null) return false
          const d = rows.get(m.delegationId)
          return m.direction === 'up' ? d?.parentTabId === tabId : d?.childTabId === tabId
        })
        .map((m) => ({ ...m })),
    markDelivered(list) {
      const t = now()
      for (const m of msgs) if (list.includes(m.id)) m.deliveredAt = t
    },
    markUndelivered(list) {
      for (const m of msgs) if (list.includes(m.id)) m.deliveredAt = null
    }
  }
  return store
}
