import { describe, expect, it } from 'vitest'
import { LoopTracker, cronLabel, dynamicLoopId } from './loops'

/** A tracker on a clock the test moves. */
function tracker(start = 1_000_000) {
  let now = start
  const t = new LoopTracker([], () => now)
  return { t, tick: (ms: number) => (now += ms), at: () => now }
}

// As the probes saw them: CronCreate's result, and the Stop hook's job list.
const created = { t: 'created' as const, id: 'c8ed2800', cron: '*/1 * * * *', prompt: 'Reply with exactly: tick', recurring: true, label: 'Every minute', nextRunAt: 1_060_000, expiresAt: 3_593_000_000 }
const listed = (nextRunAt: number) => ({ id: 'c8ed2800', cron: '*/1 * * * *', prompt: 'Reply with exactly: tick', recurring: true, nextRunAt })

describe('cronLabel', () => {
  it('puts the common shapes in words and leaves the rest as written', () => {
    expect(cronLabel('* * * * *')).toBe('Every minute')
    expect(cronLabel('*/1 * * * *')).toBe('Every minute')
    expect(cronLabel('*/5 * * * *')).toBe('Every 5 minutes')
    expect(cronLabel('7 * * * *')).toBe('Every hour')
    expect(cronLabel('0 */2 * * *')).toBe('Every 2 hours')
    expect(cronLabel('30 9 * * *')).toBe('Daily at 09:30')
    expect(cronLabel('0 9 * * 1-5')).toBe('0 9 * * 1-5')
  })
})

describe('LoopTracker: a loop on an interval', () => {
  it('lists a job when made, runs it each time it fires, and follows the next run time', () => {
    const { t, tick } = tracker()
    expect(t.apply(created).changed).toBe(true)
    expect(t.list()).toEqual([
      expect.objectContaining({ id: 'c8ed2800', kind: 'cron', label: 'Every minute', state: 'active', nextRunAt: 1_060_000, runCount: 0, runs: [] })
    ])

    tick(60_000)
    const { fired } = t.apply({ t: 'prompt', text: 'Reply with exactly: tick' })
    expect(fired?.id).toBe('c8ed2800')
    expect(t.get('c8ed2800')).toMatchObject({ runCount: 1, runs: [{ startedAt: 1_060_000 }] })
    expect(t.get('c8ed2800')?.nextRunAt).toBeUndefined()

    // The Stop hook at the run's end says when it runs next.
    t.apply({ t: 'jobs', complete: true, jobs: [listed(1_120_000)] })
    tick(1_000)
    expect(t.turnEnded({ state: 'done', summary: 'tick', costUsd: 0.009 })).toBe(true)
    expect(t.get('c8ed2800')).toMatchObject({
      state: 'active',
      nextRunAt: 1_120_000,
      runs: [{ startedAt: 1_060_000, endedAt: 1_061_000, state: 'done', summary: 'tick', costUsd: 0.009 }]
    })
  })

  it("ignores prompts that aren't a loop's, and a turn that wasn't a run", () => {
    const { t } = tracker()
    t.apply(created)
    expect(t.apply({ t: 'prompt', text: '<task-notification>done</task-notification>' })).toEqual({ changed: false })
    expect(t.turnEnded({ state: 'done' })).toBe(false)
  })

  it('matches a prompt the job list clipped', () => {
    const { t } = tracker()
    const long = 'x'.repeat(1200)
    t.apply({ t: 'jobs', complete: true, jobs: [{ id: 'j1', cron: '0 * * * *', prompt: `${'x'.repeat(1000)}… [+200 chars]`, recurring: true }] })
    expect(t.apply({ t: 'prompt', text: long }).fired?.id).toBe('j1')
  })

  it('ends a job cancelled by CronDelete, and one the session stops listing', () => {
    const { t } = tracker()
    t.apply(created)
    t.apply({ t: 'deleted', id: 'c8ed2800' })
    expect(t.get('c8ed2800')).toMatchObject({ state: 'ended', endedReason: 'stopped' })
    expect(t.get('c8ed2800')?.nextRunAt).toBeUndefined()

    const other = tracker()
    other.t.apply(created)
    other.t.apply({ t: 'jobs', complete: true, jobs: [] })
    expect(other.t.get('c8ed2800')).toMatchObject({ state: 'ended', endedReason: 'stopped' })
  })

  it('reads a one-off that ran as finished, and a job past its age as expired', () => {
    const { t, tick } = tracker()
    t.apply({ ...created, id: 'once', recurring: false, expiresAt: undefined })
    t.apply({ ...created, id: 'old', prompt: 'other', expiresAt: 1_500_000 })
    tick(600_000)
    t.apply({ t: 'jobs', complete: true, jobs: [] })
    expect(t.get('once')).toMatchObject({ state: 'ended', endedReason: 'finished' })
    expect(t.get('old')).toMatchObject({ state: 'ended', endedReason: 'expired' })
  })

  it("lists a job it never saw made, and a partial list (CronList) only updates", () => {
    const { t } = tracker()
    t.apply({ t: 'jobs', complete: false, jobs: [listed(5)] })
    expect(t.list()).toEqual([])
    t.apply({ t: 'jobs', complete: true, jobs: [listed(5)] })
    expect(t.list()).toEqual([expect.objectContaining({ id: 'c8ed2800', label: 'Every minute', nextRunAt: 5 })])
    t.apply({ t: 'jobs', complete: false, jobs: [listed(9)] })
    expect(t.get('c8ed2800')?.nextRunAt).toBe(9)
  })
})

describe('LoopTracker: a self-paced loop', () => {
  const raw = '/loop Reply with exactly: tick'
  const id = dynamicLoopId(raw)
  // As the probe saw it: the wakeup is listed as a one-off job carrying the /loop prompt.
  const pending = (nextRunAt: number) => ({ id: '542da546', cron: '31 14 * * *', prompt: raw, recurring: false, nextRunAt })

  it('counts the turn that started it as its first run, with the reason it gave for its delay', () => {
    const { t, tick } = tracker()
    t.apply({ t: 'wakeup', prompt: raw, reason: 'Idle heartbeat.', noop: true, nextRunAt: 2_200_000 }, 990_000)
    expect(t.get(id)).toMatchObject({
      kind: 'dynamic',
      label: 'Self-paced',
      prompt: 'Reply with exactly: tick',
      nextRunAt: 2_200_000,
      runCount: 1,
      runs: [{ startedAt: 990_000, reason: 'Idle heartbeat.', noop: true }]
    })
    t.apply({ t: 'jobs', complete: true, jobs: [pending(2_200_000)] })
    tick(2_000)
    t.turnEnded({ state: 'done', summary: 'tick' })
    expect(t.get(id)).toMatchObject({ state: 'active', runs: [{ state: 'done', summary: 'tick' }] })
    // The pending wakeup is its own, not a new job.
    expect(t.list()).toHaveLength(1)
  })

  it('runs again when its wakeup fires, and is done when a run schedules no next', () => {
    const { t } = tracker()
    t.apply({ t: 'wakeup', prompt: raw, nextRunAt: 2_200_000 }, 990_000)
    t.apply({ t: 'jobs', complete: true, jobs: [pending(2_200_000)] })
    t.turnEnded({ state: 'done' })

    expect(t.apply({ t: 'prompt', text: raw }).fired?.id).toBe(id)
    t.apply({ t: 'wakeup', prompt: raw, reason: 'Still building.', noop: false, nextRunAt: 3_000_000 })
    t.apply({ t: 'jobs', complete: true, jobs: [pending(3_000_000)] })
    t.turnEnded({ state: 'done' })
    expect(t.get(id)).toMatchObject({ state: 'active', runCount: 2, nextRunAt: 3_000_000, runs: [{ reason: 'Still building.', noop: false }, {}] })

    t.apply({ t: 'prompt', text: raw })
    t.apply({ t: 'jobs', complete: true, jobs: [] })
    expect(t.get(id)).toMatchObject({ state: 'ended', endedReason: 'finished' })
  })

  it('ends on stop: true, whichever prompt it carried', () => {
    const { t } = tracker()
    t.apply({ t: 'wakeup', prompt: raw, nextRunAt: 2_200_000 })
    t.apply({ t: 'wakeup', prompt: '', stopped: true })
    expect(t.get(id)).toMatchObject({ state: 'ended', endedReason: 'stopped' })
  })

  it('names the autonomous loop', () => {
    const { t } = tracker()
    t.apply({ t: 'wakeup', prompt: '<<autonomous-loop-dynamic>>', nextRunAt: 5 })
    expect(t.list()[0].prompt).toBe('Autonomous loop')
  })
})

describe('LoopTracker: stopping and the session ending', () => {
  it('marks a loop stopping until the session confirms it gone', () => {
    const { t } = tracker()
    t.apply(created)
    expect(t.setStopping('c8ed2800', true)).toBe(true)
    expect(t.setStopping('c8ed2800', true)).toBe(false)
    t.apply({ t: 'jobs', complete: true, jobs: [] })
    expect(t.get('c8ed2800')).toMatchObject({ state: 'ended', endedReason: 'stopped' })
    expect(t.setStopping('c8ed2800', false)).toBe(false)
  })

  it('ends session-only loops with the session, keeps durable ones without a known next run', () => {
    const { t } = tracker()
    t.apply(created)
    t.apply({ ...created, id: 'kept', prompt: 'other', durable: true })
    expect(t.sessionEnded()).toBe(true)
    expect(t.get('c8ed2800')).toMatchObject({ state: 'ended', endedReason: 'session-ended' })
    expect(t.get('kept')).toMatchObject({ state: 'active', durable: true })
    expect(t.get('kept')?.nextRunAt).toBeUndefined()
    expect(t.sessionEnded()).toBe(false)
  })

  it('closes a run a restart cut off, and keeps only the most recent ended loops', () => {
    const t = new LoopTracker([
      { id: 'a', kind: 'cron', prompt: 'p', label: 'x', recurring: true, createdAt: 1, state: 'active', runs: [{ startedAt: 5 }], runCount: 1 }
    ])
    expect(t.get('a')?.runs[0]).toEqual({ startedAt: 5, endedAt: 5, state: 'interrupted' })

    const { t: many, tick } = tracker()
    for (let i = 0; i < 8; i++) {
      many.apply({ ...created, id: `j${i}`, prompt: `p${i}` })
      tick(1)
      many.apply({ t: 'deleted', id: `j${i}` })
    }
    expect(many.list().map((l) => l.id)).toEqual(['j3', 'j4', 'j5', 'j6', 'j7'])
  })
})
