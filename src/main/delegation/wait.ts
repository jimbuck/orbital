import type { AgentSummary } from './service'

/**
 * `orbital agent wait` (docs/agent-delegation-plan.md §3): hold a read-only
 * CLI request open until delegated agents get somewhere a script cares about.
 * Polls rather than listening: what it waits on (an outcome, a tab's live
 * status) is written from several places, and a read of the tables is cheap.
 */

/** The longest a wait may be held open. */
export const MAX_WAIT_MS = 60 * 60_000
/** A wait's length when the caller gives none. */
export const DEFAULT_WAIT_MS = 10 * 60_000

/**
 * Whether an agent has got somewhere a waiter should hear about: it has an
 * outcome (reported, blocked, failed, cancelled), or it is waiting on a
 * request right now, or its tab is gone. Orphaned isn't one: it is still
 * running, only without its parent.
 */
export function hasSettled(s: Pick<AgentSummary, 'outcome' | 'status'>): boolean {
  return (s.outcome !== null && s.outcome !== 'orphaned') || s.status === 'needs_attention' || s.status === null
}

export interface WaitResult {
  /** The time ran out before the agents settled. */
  timedOut: boolean
  /** The agents as they were when the wait ended. */
  agents: AgentSummary[]
}

/**
 * Resolve once every agent `read` returns has settled (or any one, with
 * `any`), or when `timeoutMs` runs out.
 */
export async function waitForAgents(
  read: () => AgentSummary[],
  opts: { any?: boolean; timeoutMs: number; pollMs?: number }
): Promise<WaitResult> {
  const until = Date.now() + Math.max(0, opts.timeoutMs)
  const poll = opts.pollMs ?? 500
  for (;;) {
    const agents = read()
    const done = opts.any ? agents.some(hasSettled) : agents.every(hasSettled)
    if (done) return { timedOut: false, agents }
    const left = until - Date.now()
    if (left <= 0) return { timedOut: true, agents }
    await new Promise((r) => setTimeout(r, Math.min(poll, left)))
  }
}
