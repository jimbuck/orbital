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
  setChild(id: string, tabId: string): void
  setOutcome(id: string, outcome: DelegationOutcome | null, result?: string | null): void
  addWake(id: string): void
  /** Automatic wakes across a tree (the sum of its delegations'). */
  rootWakes(rootTabId: string): number
  /** Delegations under a root still open: no outcome yet, or blocked. */
  openUnderRoot(rootTabId: string): number
  addMessage(input: NewDelegationMessage): DelegationMessage
  messages(delegationId: string): DelegationMessage[]
  /**
   * The tab's inbox, oldest first: undelivered reports from its children
   * (it is their parent) and undelivered steers to it (it is the child).
   */
  inbox(tabId: string): DelegationMessage[]
  markDelivered(ids: string[]): void
}

/** In-memory {@link DelegationStore}, for tests. */
export function memoryDelegationStore(now: () => number = Date.now): DelegationStore {
  const rows = new Map<string, Delegation>()
  const msgs: DelegationMessage[] = []
  let ids = 0
  const open = (d: Delegation): boolean => d.outcome === null || d.outcome === 'blocked'
  const store: DelegationStore = {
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
    setChild(id, tabId) {
      const d = rows.get(id)
      if (d) Object.assign(d, { childTabId: tabId, updatedAt: now() })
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
    openUnderRoot: (rootTabId) => [...rows.values()].filter((d) => d.rootTabId === rootTabId && open(d)).length,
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
    }
  }
  return store
}
