import { memo, useEffect, useId, useMemo, useState, type JSX } from 'react'
import { ChevronRight, Repeat, Square } from 'lucide-react'
import type { ChatLoop, ChatLoopRun } from '@shared/chat'
import type { Tab } from '@shared/types'
import { fireAndForget } from '@renderer/lib/bridge'
import { useChat } from '@renderer/lib/chatStore'
import { firstLine } from '@renderer/lib/delegation'
import { Spinner } from '@renderer/lib/status'
import { costLabel, duration } from './Conversation'
import { FOCUS, ICON_BTN } from './ui'

/**
 * The prompts scheduled to wake this session (`/loop`s and scheduled jobs), in
 * a strip above the transcript, next to the agent tree (see ./DelegationDock)
 * and for the same reason: it is something to glance at, in the same place
 * however long the conversation gets.
 *
 * One line per loop that is still going: how often, what it runs, how long
 * until it runs again, and the way to stop it. A row opens to its recent runs.
 * A loop can fire every minute for hours, so nothing here grows with it: main
 * keeps a handful of runs, and the rows share one bounded scroller. Loops that
 * are over stay out of the way behind a count.
 */

const STRIP = 'flex-none border-b border-line bg-pane'
const HEADING = 'text-[10.5px] font-semibold text-faint'

const ENDED: Record<NonNullable<ChatLoop['endedReason']>, string> = {
  stopped: 'stopped',
  finished: 'finished',
  'session-ended': 'ended with the session',
  expired: 'expired'
}

const RUN_STATE: Record<NonNullable<ChatLoopRun['state']>, { label: string; cls: string }> = {
  done: { label: 'done', cls: 'text-green-2' },
  interrupted: { label: 'interrupted', cls: 'text-amber-2' },
  error: { label: 'error', cls: 'text-red-2' }
}

function Caret({ open }: { open: boolean }): JSX.Element {
  return <ChevronRight size={12} strokeWidth={1.75} className={`flex-none text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
}

/** What is left until a run: "4:32" inside the hour, then "1h 05m", then "2d 3h". */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const m = Math.floor(s / 60)
  if (m < 1440) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

/** A moment as a clock time, with its date once it is not today. */
function at(ms: number, now: number): string {
  const when = new Date(ms)
  return when.toDateString() === new Date(now).toDateString()
    ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : when.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const runs = (n: number): string => (n === 0 ? 'not run yet' : `${n} run${n === 1 ? '' : 's'}`)

/** A reply as running text: its lines joined, without the markdown that is only noise in a line or two. */
const flat = (text: string): string => text.split(/\r?\n/).map(firstLine).filter(Boolean).join(' ')

const isRunning = (loop: ChatLoop): boolean => loop.runs.length > 0 && loop.runs[0].endedAt === undefined

type Phase = { kind: 'running' } | { kind: 'next'; at: number } | { kind: 'due'; at: number } | { kind: 'unknown' }

/** Where a loop that is still going stands: mid-run, waiting for a known time, past it, or waiting for nobody knows when. */
function phaseOf(loop: ChatLoop, now: number): Phase {
  if (isRunning(loop)) return { kind: 'running' }
  if (loop.nextRunAt === undefined) return { kind: 'unknown' }
  return { kind: loop.nextRunAt > now ? 'next' : 'due', at: loop.nextRunAt }
}

/**
 * The time, to the second while a countdown is showing and otherwise as of the
 * last word from main. One timer for the whole dock, and none at all while
 * there is nothing to count down to or the tab is behind another.
 */
function useNow(loops: ChatLoop[], shown: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  const ticking = shown && loops.some((l) => l.state !== 'ended' && l.nextRunAt !== undefined && l.nextRunAt > now)
  useEffect(() => {
    // Whatever changed, the time held here is stale by however long nothing ticked.
    setNow(Date.now())
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking, loops])
  return now
}

/**
 * When a loop runs next. Plain text on purpose, never a live region: it
 * changes every second, and nobody wants that read out.
 */
function Next({ phase, now }: { phase: Phase; now: number }): JSX.Element {
  if (phase.kind === 'running') return <span className="flex-none text-[11px] font-semibold text-blue">running now</span>
  if (phase.kind === 'unknown') return <span className="flex-none text-[11px] text-faint">next run unknown</span>
  return (
    <span title={`Next run at ${at(phase.at, now)}`} className="flex-none font-mono text-[10.5px] text-text-3">
      {phase.kind === 'due' ? 'due now' : `next in ${countdown(phase.at - now)}`}
    </span>
  )
}

/** One time the loop ran: when, how it went, what it cost, and what it said. */
function Run({ run, now, billing, selfPaced }: { run: ChatLoopRun; now: number; billing: string | undefined; selfPaced: boolean }): JSX.Element {
  const state = run.state ? RUN_STATE[run.state] : null
  const cost = costLabel({ costUsd: run.costUsd }, billing)
  const summary = run.summary ? flat(run.summary) : ''
  return (
    <li className="min-w-0">
      <div className="flex min-h-[20px] flex-wrap items-baseline gap-x-2 text-[11.5px]">
        <time dateTime={new Date(run.startedAt).toISOString()} title={`Started at ${at(run.startedAt, now)}`} className="flex-none text-text-3">
          {ago(run.startedAt, now)}
        </time>
        {run.endedAt === undefined ? (
          <span className="flex-none font-semibold text-blue">running</span>
        ) : (
          <>
            {state && <span className={`flex-none font-semibold ${state.cls}`}>{state.label}</span>}
            <span className="flex-none font-mono text-[10.5px] text-faint">{duration(run.endedAt - run.startedAt)}</span>
          </>
        )}
        {cost && <span className="flex-none font-mono text-[10.5px] text-faint">{cost}</span>}
        {run.noop && <span className="flex-none text-[10.5px] text-faint">nothing new</span>}
      </div>
      {summary && (
        <p title={run.summary} className="allow-select m-0 line-clamp-2 break-words text-[11.5px] leading-[1.45] text-muted">
          {summary}
        </p>
      )}
      {selfPaced && run.reason && (
        <p className="allow-select m-0 break-words text-[11px] leading-[1.45] text-faint">
          <span className="font-semibold">Next delay:</span> {flat(run.reason)}
        </p>
      )}
    </li>
  )
}

/** What a row opens to: the whole prompt, how the loop is scheduled and kept, and its recent runs. */
function Detail({ loop, now, billing }: { loop: ChatLoop; now: number; billing: string | undefined }): JSX.Element {
  const older = loop.runCount - loop.runs.length
  return (
    <div className="mb-1 ml-[18px] mr-2 border-l border-line-strong pb-0.5 pl-3">
      <div className={HEADING}>Prompt</div>
      <p className="allow-select m-0 mb-1.5 max-h-[96px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-[1.5] text-text-3">
        {loop.prompt}
      </p>
      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[11px] text-muted">
        {loop.cron && (
          <span>
            cron <code className="allow-select font-mono text-[10.5px] text-text-3">{loop.cron}</code>
          </span>
        )}
        {loop.kind === 'dynamic' && <span>Picks its own delay after each run</span>}
        {!loop.recurring && <span>Runs once</span>}
        <span title={loop.durable ? 'Saved to disk: it outlives this session' : 'It ends when this session does'}>
          {loop.durable ? 'Durable' : 'Session only'}
        </span>
        {loop.expiresAt !== undefined && loop.state !== 'ended' && <span>Expires {at(loop.expiresAt, now)}</span>}
        <span title={`Created at ${at(loop.createdAt, now)}`}>Created {ago(loop.createdAt, now)}</span>
        {loop.endedAt !== undefined && <span title={`Ended at ${at(loop.endedAt, now)}`}>Ended {ago(loop.endedAt, now)}</span>}
      </div>
      <div className={HEADING}>Recent runs</div>
      {loop.runs.length === 0 ? (
        <p className="m-0 text-[11.5px] text-faint">It has not run yet.</p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-1 p-0">
          {loop.runs.map((run) => (
            <Run key={run.startedAt} run={run} now={now} billing={billing} selfPaced={loop.kind === 'dynamic'} />
          ))}
        </ol>
      )}
      {older > 0 && loop.runs.length > 0 && (
        <p className="m-0 mt-1 text-[10.5px] text-faint">
          The last {loop.runs.length} of {loop.runCount} runs.
        </p>
      )}
    </div>
  )
}

/** One loop. The row opens its runs; a loop that is still going can be stopped from it. */
const LoopRow = memo(function LoopRow({
  tabId,
  loop,
  now,
  billing
}: {
  tabId: string
  loop: ChatLoop
  now: number
  billing: string | undefined
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const promptId = useId()
  const ended = loop.state === 'ended'
  const stopping = loop.state === 'stopping'
  const running = !ended && isRunning(loop)

  return (
    <li>
      <div className="flex min-h-[26px] items-center gap-0.5 pl-2 pr-1.5">
        {/* The whole line opens the row for a pointer; the caret at its end is the same thing for a keyboard. */}
        <div onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1 py-[3px] hover:bg-hover">
          <span className="flex w-[13px] flex-none items-center justify-center">
            {running ? (
              <Spinner className="text-[10px] text-working" />
            ) : (
              <Repeat size={12} strokeWidth={1.5} className={ended ? 'text-faint' : 'text-muted'} aria-hidden />
            )}
          </span>
          <span className={`max-w-[40%] flex-none truncate text-[12px] font-semibold ${ended ? 'text-muted' : 'text-text-2'}`}>{loop.label}</span>
          <span id={promptId} title={loop.prompt} className={`min-w-0 flex-1 truncate text-[11.5px] ${ended ? 'text-faint' : 'text-muted'}`}>
            {loop.prompt}
          </span>
          {ended ? (
            <span title={loop.endedAt !== undefined ? `Ended at ${at(loop.endedAt, now)}` : undefined} className="flex-none text-[11px] text-faint">
              {loop.endedReason ? ENDED[loop.endedReason] : 'ended'}
            </span>
          ) : (
            <Next phase={phaseOf(loop, now)} now={now} />
          )}
          <span className="hidden flex-none font-mono text-[10.5px] text-faint @[520px]:inline">{runs(loop.runCount)}</span>
        </div>
        {!ended && (
          <button
            type="button"
            disabled={stopping}
            onClick={() => fireAndForget(window.orbital.chatStopLoop(tabId, loop.id))}
            aria-label={`${stopping ? 'Stopping' : 'Stop'} loop: ${loop.label}`}
            aria-describedby={promptId}
            title={stopping ? 'Asking the agent to cancel this loop' : 'Stop this loop: it will not run again'}
            className={`flex h-6 flex-none items-center gap-1.5 rounded-[6px] px-1.5 text-[11.5px] font-medium text-muted enabled:hover:bg-red/10 enabled:hover:text-red-2 disabled:cursor-default ${FOCUS}`}
          >
            {stopping ? <Spinner className="text-[10px]" /> : <Square size={9} strokeWidth={0} className="fill-current" />}
            {stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} recent runs of the loop: ${loop.label}`}
          aria-describedby={promptId}
          title={open ? 'Hide recent runs' : 'Show recent runs'}
          onClick={() => setOpen((v) => !v)}
          className={ICON_BTN}
        >
          <Caret open={open} />
        </button>
      </div>
      {open && <Detail loop={loop} now={now} billing={billing} />}
    </li>
  )
})

/** What the folded strip says of the loops still going: what is running, then the soonest run to come. */
function Summary({ live, now }: { live: ChatLoop[]; now: number }): JSX.Element {
  let running = 0
  let soonest: number | undefined
  for (const loop of live) {
    if (isRunning(loop)) running++
    else if (loop.nextRunAt !== undefined && (soonest === undefined || loop.nextRunAt < soonest)) soonest = loop.nextRunAt
  }
  return (
    <>
      {running > 0 && <span className="flex-none text-blue">{running} running</span>}
      {soonest !== undefined && <Next phase={{ kind: soonest > now ? 'next' : 'due', at: soonest }} now={now} />}
    </>
  )
}

function Loops({ tabId, loops, shown }: { tabId: string; loops: ChatLoop[]; shown: boolean }): JSX.Element {
  const billing = useChat(tabId, (s) => s?.session.billing)
  const [open, setOpen] = useState(true)
  const [showEnded, setShowEnded] = useState(false)
  const live = useMemo(() => loops.filter((l) => l.state !== 'ended'), [loops])
  const ended = useMemo(() => loops.filter((l) => l.state === 'ended'), [loops])
  const now = useNow(loops, shown)

  // With nothing still going there is nothing to fold: the ended loops are all there is, behind their count.
  const folded = live.length > 0 && !open
  const endedOpen = showEnded && !folded
  const rows = folded ? [] : endedOpen ? [...live, ...ended] : live

  return (
    <section aria-label="Loops" className={STRIP}>
      <div className="flex h-7 items-center gap-1 pl-2 pr-1.5">
        {live.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={`flex h-6 min-w-0 items-center gap-1.5 rounded-[6px] pl-1 pr-1.5 text-[11.5px] hover:bg-hover ${FOCUS}`}
          >
            <Caret open={open} />
            <Repeat size={13} strokeWidth={1.5} className="flex-none text-muted" />
            <span className="flex-none font-semibold text-text-2">Loops</span>
            <span className="flex-none font-mono text-[10.5px] text-faint">{live.length}</span>
            {/* Open, every row says this for itself. */}
            {!open && <Summary live={live} now={now} />}
          </button>
        ) : (
          <div className="flex h-6 min-w-0 items-center gap-1.5 pl-1 pr-1.5 text-[11.5px]">
            <Repeat size={13} strokeWidth={1.5} className="flex-none text-faint" />
            <span className="flex-none font-semibold text-muted">Loops</span>
            <span className="min-w-0 truncate text-faint">none running</span>
          </div>
        )}
        <div className="min-w-0 flex-1" />
        {ended.length > 0 && (
          <button
            type="button"
            aria-expanded={endedOpen}
            aria-label={`${ended.length} ended loop${ended.length === 1 ? '' : 's'}`}
            title={endedOpen ? 'Hide the loops that have ended' : 'Show the loops that have ended'}
            onClick={() => {
              // From a folded strip, asking for the ended loops is asking to see the list.
              if (folded) {
                setOpen(true)
                setShowEnded(true)
              } else setShowEnded((v) => !v)
            }}
            className={`flex h-6 flex-none items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium text-faint hover:bg-hover hover:text-text ${FOCUS}`}
          >
            {ended.length} ended
            <Caret open={endedOpen} />
          </button>
        )}
      </div>
      {rows.length > 0 && (
        // One scroller, for the rows and for whatever is open in them.
        <ul className="m-0 max-h-[min(40vh,320px)] list-none overflow-y-auto p-0 pb-1">
          {rows.map((loop) => (
            <LoopRow key={loop.id} tabId={tabId} loop={loop} now={now} billing={billing} />
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * The loops of the agent tab `tab`. Nothing for a session that never had one.
 * `shown` is false while the tab is behind another in its pane, where a
 * countdown has nobody to count for.
 */
export function LoopDock({ tab, shown = true }: { tab: Tab; shown?: boolean }): JSX.Element | null {
  const loops = useChat(tab.id, (s) => s?.session.loops)
  if (!loops || loops.length === 0) return null
  return <Loops tabId={tab.id} loops={loops} shown={shown} />
}
