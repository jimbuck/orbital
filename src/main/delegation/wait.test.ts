import { describe, expect, it } from 'vitest'
import type { AgentSummary } from './service'
import { hasSettled, waitForAgents } from './wait'

const agent = (handle: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
  handle,
  seq: Number(handle.slice(1)),
  depth: 1,
  parent: 'root',
  worktree: 'wt',
  repo: 'api',
  branch: 'b',
  path: 'C:/wt',
  status: 'working',
  outcome: null,
  brief: 'x',
  result: null,
  lastReport: null,
  lastActivity: 0,
  autoWakes: 0,
  ...over
})

describe('hasSettled', () => {
  it('counts an outcome, a request waiting, or a closed tab, but not running or orphaned', () => {
    expect(hasSettled(agent('@1'))).toBe(false)
    expect(hasSettled(agent('@1', { status: 'idle' }))).toBe(false)
    expect(hasSettled(agent('@1', { outcome: 'orphaned' }))).toBe(false)
    expect(hasSettled(agent('@1', { outcome: 'reported' }))).toBe(true)
    expect(hasSettled(agent('@1', { outcome: 'blocked' }))).toBe(true)
    expect(hasSettled(agent('@1', { status: 'needs_attention' }))).toBe(true)
    expect(hasSettled(agent('@1', { status: null }))).toBe(true)
  })
})

describe('waitForAgents', () => {
  it('waits for all of them, or any one with `any`', async () => {
    let n = 0
    // @1 settles on the second read, @2 on the fourth.
    const read = (): AgentSummary[] => {
      n++
      return [agent('@1', n >= 2 ? { outcome: 'reported' } : {}), agent('@2', n >= 4 ? { outcome: 'failed' } : {})]
    }
    const all = await waitForAgents(read, { timeoutMs: 5_000, pollMs: 1 })
    expect(all.timedOut).toBe(false)
    expect(all.agents.map((a) => a.outcome)).toEqual(['reported', 'failed'])
    n = 0
    const any = await waitForAgents(read, { any: true, timeoutMs: 5_000, pollMs: 1 })
    expect(any.agents.map((a) => a.outcome)).toEqual(['reported', null])
  })

  it('gives up at the timeout with the agents as they were', async () => {
    const res = await waitForAgents(() => [agent('@1')], { timeoutMs: 20, pollMs: 5 })
    expect(res).toMatchObject({ timedOut: true, agents: [{ handle: '@1', outcome: null }] })
    expect(await waitForAgents(() => [agent('@1')], { timeoutMs: 0 })).toMatchObject({ timedOut: true })
  })

  it('stops polling as soon as its signal aborts, long before the timeout', async () => {
    const ac = new AbortController()
    let reads = 0
    const started = Date.now()
    const waiting = waitForAgents(
      () => {
        reads++
        return [agent('@1')]
      },
      { timeoutMs: 60_000, pollMs: 30_000, signal: ac.signal }
    )
    setTimeout(() => ac.abort(), 20)
    expect(await waiting).toMatchObject({ timedOut: true })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(reads).toBe(1)
  })
})
