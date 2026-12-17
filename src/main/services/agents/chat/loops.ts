/**
 * Loops: prompts scheduled to wake a chat session (`/loop`, cron jobs). Claude
 * Code keeps them in its own process and offers no API to list or cancel
 * them, so Orbital builds the picture from what passes through the session:
 *
 *  - the scheduling tools' calls and results (CronCreate, CronDelete,
 *    CronList, ScheduleWakeup), which name each job, its schedule and when it
 *    next runs;
 *  - the session's full job list, which the Stop hook reports after every
 *    turn: the authority on what is still scheduled;
 *  - the prompts the session runs that Orbital didn't send (the
 *    UserPromptSubmit hook): a loop firing.
 *
 * The driver turns those into LoopSignals; LoopTracker folds them, and the
 * turns they run, into the ChatLoop list the chat shows.
 */
import type { ChatLoop, ChatLoopRun, TurnState } from '@shared/chat'

/** A scheduled job as the session lists it. */
export interface LoopJob {
  id: string
  cron: string
  prompt: string
  recurring: boolean
  durable?: boolean
  label?: string
  nextRunAt?: number
}

export type LoopSignal =
  /** CronCreate made a job. */
  | ({ t: 'created'; expiresAt?: number } & LoopJob)
  /** ScheduleWakeup: a self-paced loop picked its next run, or stopped. */
  | { t: 'wakeup'; prompt: string; reason?: string; noop?: boolean; nextRunAt?: number; stopped?: boolean }
  /** CronDelete cancelled a job. */
  | { t: 'deleted'; id: string }
  /**
   * Jobs the session listed. `complete`: every job it has (the Stop hook), so
   * a loop missing from it has ended; otherwise (CronList) only updates.
   */
  | { t: 'jobs'; jobs: LoopJob[]; complete: boolean }
  /** The session is about to run a prompt Orbital didn't send. */
  | { t: 'prompt'; text: string; source?: string }

/**
 * How the message asking the agent to stop a loop begins (see
 * session-service loopStopPrompt). The `orbital` skill quotes it, so an agent
 * knows the message comes from the chat's Stop button.
 */
export const LOOP_STOP_PREFIX = '[Orbital] The user pressed Stop on'

/** How many runs each loop keeps, and how many ended loops stay listed. */
const KEEP_RUNS = 10
const KEEP_ENDED = 5
const SUMMARY_CHARS = 280

const SELF_PACED = 'Self-paced'
const AUTONOMOUS = '<<autonomous-loop-dynamic>>'

/** A self-paced loop is keyed by the prompt each wakeup re-sends. */
export const dynamicLoopId = (prompt: string): string => `dynamic:${prompt}`

/** What a self-paced loop runs, as shown: its `/loop` input without the `/loop`. */
function dynamicPrompt(raw: string): string {
  if (raw.trim() === AUTONOMOUS) return 'Autonomous loop'
  return raw.replace(/^\/loop\s+/, '').trim() || raw
}

/** A cron expression in words, where it is one of the common shapes. */
export function cronLabel(cron: string): string {
  const f = cron.trim().split(/\s+/)
  if (f.length !== 5) return cron
  const [min, hour, dom, mon, dow] = f
  const rest = dom === '*' && mon === '*' && dow === '*'
  const every = (n: string, unit: string): string => (n === '1' ? `Every ${unit}` : `Every ${n} ${unit}s`)
  if (rest && hour === '*') {
    if (min === '*') return 'Every minute'
    const m = /^\*\/(\d+)$/.exec(min)
    if (m) return every(m[1], 'minute')
    if (/^\d+$/.test(min)) return 'Every hour'
  }
  if (rest && /^\d+$/.test(min)) {
    const h = /^\*\/(\d+)$/.exec(hour)
    if (h) return every(h[1], 'hour')
    if (/^\d+$/.test(hour)) return `Daily at ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
  }
  return cron
}

/** A listed prompt may be clipped ("… [+N chars]"): does `text` start the same? */
function samePrompt(listed: string, text: string): boolean {
  if (listed === text) return true
  const cut = listed.lastIndexOf('… [+')
  return cut > 0 && text.startsWith(listed.slice(0, cut))
}

export class LoopTracker {
  private loops: ChatLoop[]
  /** The loop whose run the current turn is, if any. */
  private openRun: string | null = null

  constructor(
    initial: readonly ChatLoop[] = [],
    private readonly now: () => number = Date.now
  ) {
    // A run left open belonged to a turn that is gone.
    this.loops = initial.map((l) => ({ ...l, runs: l.runs.map((r) => (r.endedAt ? r : { ...r, endedAt: r.startedAt, state: 'interrupted' as const })) }))
  }

  list(): ChatLoop[] {
    return this.loops
  }

  get(id: string): ChatLoop | undefined {
    return this.loops.find((l) => l.id === id)
  }

  /**
   * Fold a signal in. `turnStartedAt` is when the current turn began, for a
   * self-paced loop whose first run is the turn that started it. Returns
   * whether the list changed, and for a `prompt`, the loop that fired.
   */
  apply(signal: LoopSignal, turnStartedAt?: number): { changed: boolean; fired?: ChatLoop } {
    switch (signal.t) {
      case 'created':
        return { changed: this.created(signal) }
      case 'wakeup':
        return { changed: this.wakeup(signal, turnStartedAt) }
      case 'deleted':
        return { changed: this.end(signal.id, 'stopped') }
      case 'jobs':
        return { changed: this.jobs(signal.jobs, signal.complete) }
      case 'prompt': {
        const fired = this.fired(signal.text)
        return { changed: !!fired, ...(fired ? { fired } : {}) }
      }
    }
  }

  /** The turn ended: close the run it was. */
  turnEnded(end: { state: Exclude<TurnState, 'running'>; summary?: string; costUsd?: number }): boolean {
    const id = this.openRun
    this.openRun = null
    const loop = id ? this.get(id) : undefined
    const run = loop?.runs[0]
    if (!loop || !run || run.endedAt) return false
    const summary = end.summary?.trim()
    this.patchRun(loop, {
      ...run,
      endedAt: this.now(),
      state: end.state,
      ...(summary ? { summary: summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary } : {}),
      ...(end.costUsd !== undefined ? { costUsd: end.costUsd } : {})
    })
    return true
  }

  /** Orbital asked the agent to stop it (or gave up asking). */
  setStopping(id: string, stopping: boolean): boolean {
    const loop = this.get(id)
    if (!loop || loop.state === 'ended' || (loop.state === 'stopping') === stopping) return false
    this.replace({ ...loop, state: stopping ? 'stopping' : 'active' })
    return true
  }

  /**
   * The session's process ended. A session-only job dies with it; a durable
   * one is saved to disk and outlives it, though when it runs next is no
   * longer known here.
   */
  sessionEnded(): boolean {
    let changed = false
    this.openRun = null
    for (const loop of [...this.loops]) {
      if (loop.state === 'ended') continue
      if (loop.durable) {
        if (loop.nextRunAt !== undefined || loop.state === 'stopping') {
          const { nextRunAt: _gone, ...rest } = loop
          this.replace({ ...rest, state: 'active' })
          changed = true
        }
        continue
      }
      changed = this.end(loop.id, 'session-ended') || changed
    }
    return changed
  }

  /* ---- signals ------------------------------------------------------------ */

  private created(job: LoopJob & { expiresAt?: number }): boolean {
    const prev = this.get(job.id)
    const loop: ChatLoop = {
      id: job.id,
      kind: 'cron',
      prompt: job.prompt,
      cron: job.cron,
      label: job.label || cronLabel(job.cron),
      recurring: job.recurring,
      ...(job.durable ? { durable: true } : {}),
      createdAt: prev?.createdAt ?? this.now(),
      ...(job.nextRunAt !== undefined ? { nextRunAt: job.nextRunAt } : {}),
      ...(job.expiresAt !== undefined ? { expiresAt: job.expiresAt } : {}),
      state: 'active',
      runs: prev?.runs ?? [],
      runCount: prev?.runCount ?? 0
    }
    if (prev) this.replace(loop)
    else this.add(loop)
    return true
  }

  private wakeup(w: Extract<LoopSignal, { t: 'wakeup' }>, turnStartedAt?: number): boolean {
    const id = dynamicLoopId(w.prompt)
    const prev = this.get(id)
    if (w.stopped) {
      // stop:true ends the pending wakeup, whichever prompt it carried.
      const target = prev && prev.state !== 'ended' ? prev : this.loops.find((l) => l.kind === 'dynamic' && l.state !== 'ended')
      return target ? this.end(target.id, 'stopped') : false
    }
    let loop: ChatLoop =
      prev && prev.state !== 'ended'
        ? { ...prev }
        : {
            id,
            kind: 'dynamic',
            prompt: dynamicPrompt(w.prompt),
            label: SELF_PACED,
            recurring: true,
            createdAt: this.now(),
            state: 'active',
            runs: [],
            runCount: 0
          }
    if (w.nextRunAt !== undefined) loop.nextRunAt = w.nextRunAt
    if (this.openRun !== id && !prev && turnStartedAt !== undefined && !this.openRun) {
      // The turn that started the loop is its first run.
      this.openRun = id
      loop = { ...loop, runs: [{ startedAt: turnStartedAt }], runCount: 1 }
    }
    if (this.openRun === id && loop.runs[0] && !loop.runs[0].endedAt) {
      const run: ChatLoopRun = { ...loop.runs[0], ...(w.reason ? { reason: w.reason } : {}), ...(w.noop !== undefined ? { noop: w.noop } : {}) }
      loop = { ...loop, runs: [run, ...loop.runs.slice(1)] }
    }
    if (prev && prev.state !== 'ended') this.replace(loop)
    else {
      if (prev) this.loops = this.loops.filter((l) => l !== prev)
      this.add(loop)
    }
    return true
  }

  private jobs(jobs: LoopJob[], complete: boolean): boolean {
    let changed = false
    const seen = new Set<string>()
    for (const job of jobs) {
      const byId = this.get(job.id)
      if (byId && byId.state !== 'ended') {
        seen.add(byId.id)
        if (job.nextRunAt !== byId.nextRunAt && job.nextRunAt !== undefined) {
          this.replace({ ...byId, nextRunAt: job.nextRunAt })
          changed = true
        }
        continue
      }
      // A self-paced loop's pending wakeup is listed as a one-off job carrying its prompt.
      const dynamic = !job.recurring ? this.get(dynamicLoopId(job.prompt)) : undefined
      if (dynamic && dynamic.state !== 'ended') {
        seen.add(dynamic.id)
        if (job.nextRunAt !== undefined && job.nextRunAt !== dynamic.nextRunAt) {
          this.replace({ ...dynamic, nextRunAt: job.nextRunAt })
          changed = true
        }
        continue
      }
      if (!complete) continue
      // A job Orbital never saw made (before a restart, by a subagent): list it as it is.
      this.created({ ...job })
      seen.add(job.id)
      changed = true
    }
    if (!complete) return changed
    for (const loop of [...this.loops]) {
      // Listed at the end of every turn, after the turn's own scheduling: a
      // self-paced loop whose run didn't schedule another is done.
      if (loop.state === 'ended' || seen.has(loop.id)) continue
      const reason =
        loop.state === 'stopping'
          ? 'stopped'
          : loop.expiresAt !== undefined && loop.expiresAt <= this.now()
            ? 'expired'
            : loop.kind === 'dynamic' || !loop.recurring
              ? 'finished'
              : 'stopped'
      changed = this.end(loop.id, reason) || changed
    }
    return changed
  }

  private fired(text: string): ChatLoop | undefined {
    const prompt = text.trim()
    const loop =
      this.get(dynamicLoopId(prompt)) ??
      this.loops.find((l) => l.kind === 'cron' && l.state !== 'ended' && samePrompt(l.prompt, prompt))
    if (!loop || loop.state === 'ended') return undefined
    const run: ChatLoopRun = { startedAt: this.now() }
    const next: ChatLoop = { ...loop, runs: [run, ...loop.runs].slice(0, KEEP_RUNS), runCount: loop.runCount + 1 }
    // When it next runs is unknown until the session says (a one-off has run its once).
    delete next.nextRunAt
    this.replace(next)
    this.openRun = loop.id
    return next
  }

  /* ---- list upkeep -------------------------------------------------------- */

  private end(id: string, reason: NonNullable<ChatLoop['endedReason']>): boolean {
    const loop = this.get(id)
    if (!loop || loop.state === 'ended') return false
    const { nextRunAt: _gone, ...rest } = loop
    this.replace({ ...rest, state: 'ended', endedReason: reason, endedAt: this.now() })
    // Only the most recent ended loops stay listed.
    const ended = this.loops.filter((l) => l.state === 'ended').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    const drop = new Set(ended.slice(KEEP_ENDED).map((l) => l.id))
    if (drop.size) this.loops = this.loops.filter((l) => !drop.has(l.id))
    return true
  }

  private patchRun(loop: ChatLoop, run: ChatLoopRun): void {
    this.replace({ ...loop, runs: [run, ...loop.runs.slice(1)] })
  }

  private add(loop: ChatLoop): void {
    this.loops = [...this.loops, loop]
  }

  private replace(loop: ChatLoop): void {
    this.loops = this.loops.map((l) => (l.id === loop.id ? loop : l))
  }
}
