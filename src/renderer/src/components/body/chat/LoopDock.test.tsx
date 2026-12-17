import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ChatLoop, ChatLoopRun, TurnItem } from '@shared/chat'
import type { Tab } from '@shared/types'
import { __resetChatStore, applyEvent, coreFromSnapshot, useChatStore } from '@renderer/lib/chatStore'
import { useStore } from '@renderer/store'
import { renderBlock } from './Blocks'
import { FIXTURE_TAB, fixtureSession, fixtureSnapshot } from './fixtures'
import { LoopDock, countdown } from './LoopDock'
import { __resetMarkdownCache } from './markdown'
import { buildBlocks } from './rows'

/**
 * The strip of scheduled prompts above a chat's transcript: which loops the
 * session has, when each runs next, how its runs went, and the way to stop
 * one. And, in the transcript, the prompt a loop sends when it fires.
 */

vi.mock('./artifact/ArtifactCard', () => ({ ArtifactCard: () => null }))

const TAB = FIXTURE_TAB
const tab: Tab = { id: TAB, worktreeId: 'w1', paneId: 'p1', type: 'agent', status: 'idle', position: 0, config: { agentId: 'claude', view: 'chat' } }

const MIN = 60_000
const NOW = new Date(2026, 11, 17, 10, 0, 0).getTime()

function loop(over: Partial<ChatLoop> = {}): ChatLoop {
  return {
    id: 'job1',
    kind: 'cron',
    prompt: 'Check the deploy and say what changed.\nKeep it to one line.',
    cron: '*/5 * * * *',
    label: 'Every 5 minutes',
    recurring: true,
    createdAt: NOW - 120 * MIN,
    nextRunAt: NOW + 272_000,
    state: 'active',
    runs: [],
    runCount: 0,
    ...over
  }
}

function run(startedAgo: number, over: Partial<ChatLoopRun> = {}): ChatLoopRun {
  return { startedAt: NOW - startedAgo, endedAt: NOW - startedAgo + 42_000, state: 'done', ...over }
}

let chatStopLoop: ReturnType<typeof vi.fn>

/** The session as a snapshot leaves it, with these loops. */
function withLoops(loops: ChatLoop[] | undefined, billing: 'subscription' | 'api-key' = 'subscription'): void {
  const core = coreFromSnapshot(fixtureSnapshot({ session: { ...fixtureSession, billing, loops }, items: [] }))
  act(() => {
    useChatStore.setState({ tabs: { [TAB]: { ...core, phase: 'live', loadError: null, queue: [], sendError: null } } })
  })
}

/** What main sends when its loops change, folded the way the stream folds it. */
function push(loops: ChatLoop[]): void {
  act(() => {
    useChatStore.setState((s) => ({
      tabs: { ...s.tabs, [TAB]: { ...s.tabs[TAB], ...applyEvent(s.tabs[TAB], { t: 'session', info: { loops } }) } }
    }))
  })
}

const tick = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

const dock = (): HTMLElement => screen.getByRole('region', { name: 'Loops' })
const rows = (): HTMLElement[] => within(dock()).queryAllByRole('listitem')
const row = (text: string): HTMLElement => rows().find((li) => li.textContent?.includes(text)) as HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  __resetChatStore()
  __resetMarkdownCache()
  chatStopLoop = vi.fn(async () => undefined)
  vi.stubGlobal('orbital', { chatStopLoop, chatResolvePaths: vi.fn(async () => ({})) })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetChatStore()
})

describe('the Loops strip', () => {
  it('draws nothing for a session with no loops, or before the tab has connected', () => {
    const { container } = render(<LoopDock tab={tab} />)
    expect(container.innerHTML).toBe('')
    withLoops(undefined)
    expect(container.innerHTML).toBe('')
    withLoops([])
    expect(container.innerHTML).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('says how often a loop runs, what it runs, how long until the next run, and how often it has run', () => {
    withLoops([loop({ runCount: 12, runs: [run(28_000)] })])
    render(<LoopDock tab={tab} />)
    const first = row('Every 5 minutes')
    expect(within(first).getByText('Every 5 minutes')).toBeTruthy()
    // One line of the prompt, the whole of it on hover.
    const prompt = within(first).getByText(/Check the deploy and say what changed\./)
    expect(prompt.className).toContain('truncate')
    expect(prompt.getAttribute('title')).toBe('Check the deploy and say what changed.\nKeep it to one line.')
    expect(within(first).getByText('12 runs')).toBeTruthy()

    const next = within(first).getByText('next in 4:32')
    expect(next.getAttribute('title')).toMatch(/^Next run at /)
    // It changes every second: never something a screen reader is told about.
    expect(dock().querySelector('[aria-live], [role="status"], [role="timer"], [role="alert"]')).toBeNull()
  })

  it('counts down by the second, and stops its timer once there is nothing left to count', () => {
    withLoops([loop({ nextRunAt: NOW + 2_000 })])
    render(<LoopDock tab={tab} />)
    expect(within(dock()).getByText('next in 0:02')).toBeTruthy()
    tick(1000)
    expect(within(dock()).getByText('next in 0:01')).toBeTruthy()
    tick(1000)
    // Past its time and not yet reported as running: due, not a clock stuck on zero.
    expect(within(dock()).getByText('due now')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)

    // The run starts, then ends with a new time to wait for.
    push([loop({ nextRunAt: undefined, runCount: 1, runs: [{ startedAt: NOW + 2_000 }] })])
    expect(within(dock()).getByText('running now')).toBeTruthy()
    expect(row('Every 5 minutes').querySelector('.spinner')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
    tick(40_000)
    push([loop({ nextRunAt: NOW + 302_000, runCount: 1, runs: [{ startedAt: NOW + 2_000, endedAt: NOW + 42_000, state: 'done' }] })])
    expect(within(dock()).getByText('next in 4:20')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(1)
  })

  it('says so when the next run is not known, and keeps no timer for a tab that is not showing', () => {
    withLoops([loop({ id: 'dyn', kind: 'dynamic', cron: undefined, label: 'Self-paced', nextRunAt: undefined })])
    const view = render(<LoopDock tab={tab} />)
    expect(within(dock()).getByText('next run unknown')).toBeTruthy()
    expect(within(dock()).getByText('not run yet')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)

    push([loop({ nextRunAt: NOW + 90_000 })])
    expect(vi.getTimerCount()).toBe(1)
    view.rerender(<LoopDock tab={tab} shown={false} />)
    expect(vi.getTimerCount()).toBe(0)
    // Back in front, the time is caught up at once.
    vi.setSystemTime(NOW + 30_000)
    view.rerender(<LoopDock tab={tab} shown />)
    expect(within(dock()).getByText('next in 1:00')).toBeTruthy()
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('asks main to stop a loop, and shows it stopping until the agent has cancelled it', () => {
    withLoops([loop(), loop({ id: 'job2', label: 'Every hour', prompt: 'Summarize the open PRs.' })])
    render(<LoopDock tab={tab} />)
    const stop = screen.getByRole('button', { name: 'Stop loop: Every hour' }) as HTMLButtonElement
    expect(stop.textContent).toBe('Stop')
    fireEvent.click(stop)
    expect(chatStopLoop).toHaveBeenCalledTimes(1)
    expect(chatStopLoop).toHaveBeenCalledWith(TAB, 'job2')
    // Stopping is not opening the row.
    expect(within(row('Every hour')).queryByText('Recent runs')).toBeNull()

    push([loop(), loop({ id: 'job2', label: 'Every hour', prompt: 'Summarize the open PRs.', state: 'stopping' })])
    const stopping = screen.getByRole('button', { name: 'Stopping loop: Every hour' }) as HTMLButtonElement
    expect(stopping.disabled).toBe(true)
    expect(stopping.textContent).toBe('Stopping…')
    expect(stopping.querySelector('.spinner')).toBeTruthy()
    fireEvent.click(stopping)
    expect(chatStopLoop).toHaveBeenCalledTimes(1)
    // The other loop is untouched.
    expect((screen.getByRole('button', { name: 'Stop loop: Every 5 minutes' }) as HTMLButtonElement).disabled).toBe(false)

    // The agent could not cancel it: it is a loop to stop again.
    push([loop(), loop({ id: 'job2', label: 'Every hour', prompt: 'Summarize the open PRs.', state: 'active' })])
    expect((screen.getByRole('button', { name: 'Stop loop: Every hour' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('opens a row to the prompt, how the loop is kept, and its recent runs', () => {
    withLoops([
      loop({
        durable: true,
        expiresAt: NOW + 7 * 24 * 60 * MIN,
        runCount: 14,
        runs: [
          run(4 * MIN, { summary: 'Deploy **v1.61** is live.\n\n- No errors in the last hour.', costUsd: 0.034 }),
          run(9 * MIN, { state: 'interrupted', endedAt: NOW - 9 * MIN + 5_000 }),
          run(14 * MIN, { state: 'error', summary: 'The API returned 529.' })
        ]
      })
    ])
    render(<LoopDock tab={tab} />)
    const first = row('Every 5 minutes')
    expect(within(first).queryByText('Recent runs')).toBeNull()
    const caret = within(first).getByRole('button', { name: 'Show recent runs of the loop: Every 5 minutes' })
    expect(caret.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(caret)
    expect(within(first).getByRole('button', { name: 'Hide recent runs of the loop: Every 5 minutes' }).getAttribute('aria-expanded')).toBe('true')

    expect(within(first).getByText('*/5 * * * *')).toBeTruthy()
    expect(within(first).getByText('Durable')).toBeTruthy()
    expect(within(first).getByText(/^Expires /)).toBeTruthy()
    expect(within(first).getByText('Created 2h ago')).toBeTruthy()

    const [done, interrupted, failed] = within(first).getAllByRole('listitem')
    expect(within(done).getByText('4m ago')).toBeTruthy()
    expect(within(done).getByText('done').className).toContain('text-green-2')
    expect(within(done).getByText('42s')).toBeTruthy()
    // A subscription's cost is an estimate, as it is under a turn.
    expect(within(done).getByText('est. $0.03')).toBeTruthy()
    // The reply as a line of text; the whole of it on hover.
    expect(within(done).getByText('Deploy v1.61 is live. No errors in the last hour.').getAttribute('title')).toContain('**v1.61**')
    expect(within(interrupted).getByText('interrupted').className).toContain('text-amber-2')
    expect(within(interrupted).getByText('5s')).toBeTruthy()
    expect(within(failed).getByText('error').className).toContain('text-red-2')
    expect(within(failed).getByText('The API returned 529.')).toBeTruthy()
    // Main keeps a handful of runs: the list says it is not all of them.
    expect(within(first).getByText('The last 3 of 14 runs.')).toBeTruthy()

    // A click anywhere on the line does what the caret does.
    fireEvent.click(within(first).getByText('Every 5 minutes'))
    expect(within(first).queryByText('Recent runs')).toBeNull()
  })

  it('shows what a self-paced loop said of its own pace, and when a run found nothing new', () => {
    withLoops([
      loop({
        id: 'dyn',
        kind: 'dynamic',
        cron: undefined,
        label: 'Self-paced',
        prompt: 'babysit the PR',
        nextRunAt: NOW + 20 * MIN,
        runCount: 2,
        runs: [
          { startedAt: NOW - 30_000 },
          run(21 * MIN, { noop: true, reason: 'CI takes about 20 minutes; checking back then.', summary: 'Still waiting on CI.' })
        ]
      })
    ])
    render(<LoopDock tab={tab} />)
    fireEvent.click(screen.getByRole('button', { name: /Show recent runs/ }))
    const first = row('Self-paced')
    expect(within(first).getByText('Picks its own delay after each run')).toBeTruthy()
    expect(within(first).getByText('Session only')).toBeTruthy()
    const [current, earlier] = within(first).getAllByRole('listitem')
    expect(within(current).getByText('running').className).toContain('text-blue')
    expect(within(current).queryByText('done')).toBeNull()
    expect(within(earlier).getByText('nothing new')).toBeTruthy()
    expect(within(earlier).getByText('Still waiting on CI.')).toBeTruthy()
    expect(earlier.textContent).toContain('Next delay: CI takes about 20 minutes; checking back then.')
  })

  it('keeps ended loops behind a count, and says how each ended', () => {
    withLoops([
      loop(),
      loop({ id: 'e1', label: 'Every minute', prompt: 'tail the log', state: 'ended', endedReason: 'stopped', endedAt: NOW - 5 * MIN, nextRunAt: undefined }),
      loop({ id: 'e2', label: 'Once at 9:00', prompt: 'post the standup', recurring: false, state: 'ended', endedReason: 'finished', nextRunAt: undefined }),
      loop({ id: 'e3', label: 'Every 2 hours', prompt: 'sync the fork', state: 'ended', endedReason: 'session-ended', nextRunAt: undefined }),
      loop({ id: 'e4', label: 'Daily at 8:00', prompt: 'triage issues', state: 'ended', endedReason: 'expired', nextRunAt: undefined })
    ])
    render(<LoopDock tab={tab} />)
    expect(rows()).toHaveLength(1)
    expect(screen.queryByText('tail the log')).toBeNull()
    // The count beside the name is of loops still going.
    expect(within(dock()).getByRole('button', { name: /^Loops/ }).textContent).toBe('Loops1')

    const toggle = screen.getByRole('button', { name: '4 ended loops' })
    expect(toggle.textContent).toBe('4 ended')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(rows()).toHaveLength(5)
    expect(within(row('tail the log')).getByText('stopped')).toBeTruthy()
    expect(within(row('post the standup')).getByText('finished')).toBeTruthy()
    expect(within(row('sync the fork')).getByText('ended with the session')).toBeTruthy()
    expect(within(row('triage issues')).getByText('expired')).toBeTruthy()
    // Nothing to stop, nothing to wait for.
    expect(within(row('tail the log')).queryByRole('button', { name: /Stop/ })).toBeNull()
    expect(row('tail the log').textContent).not.toContain('next')
    expect(screen.getAllByRole('button', { name: /^Stop loop/ })).toHaveLength(1)

    fireEvent.click(toggle)
    expect(rows()).toHaveLength(1)
  })

  it('is one quiet line once every loop has ended', () => {
    withLoops([loop({ state: 'ended', endedReason: 'stopped', nextRunAt: undefined })])
    render(<LoopDock tab={tab} />)
    expect(dock().textContent).toContain('none running')
    expect(rows()).toHaveLength(0)
    expect(within(dock()).getAllByRole('button')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '1 ended loop' }))
    expect(within(row('Every 5 minutes')).getByText('stopped')).toBeTruthy()
  })

  it('folds to what is running and the soonest run to come', () => {
    withLoops([
      loop(),
      loop({ id: 'job2', label: 'Every hour', nextRunAt: NOW + 50 * MIN }),
      loop({ id: 'job3', label: 'Every minute', nextRunAt: NOW + 30_000, runCount: 1, runs: [{ startedAt: NOW - 5_000 }] }),
      loop({ id: 'e1', label: 'Daily', state: 'ended', endedReason: 'stopped', nextRunAt: undefined })
    ])
    render(<LoopDock tab={tab} />)
    const fold = within(dock()).getByRole('button', { name: /^Loops/ })
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(fold.textContent).toBe('Loops3')
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(rows()).toHaveLength(0)
    expect(fold.textContent).toContain('1 running')
    expect(fold.textContent).toContain('next in 4:32')
    tick(2000)
    expect(fold.textContent).toContain('next in 4:30')

    // Asking for the ended loops from a folded strip opens it.
    fireEvent.click(screen.getByRole('button', { name: '1 ended loop' }))
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(rows()).toHaveLength(4)
  })
})

describe('countdown', () => {
  it('reads as a clock inside the hour, then in hours, then in days', () => {
    expect(countdown(272_000)).toBe('4:32')
    expect(countdown(400)).toBe('0:01')
    expect(countdown(-5_000)).toBe('0:00')
    expect(countdown(59 * MIN + 59_000)).toBe('59:59')
    expect(countdown(65 * MIN)).toBe('1h 05m')
    expect(countdown(51 * 60 * MIN)).toBe('2d 3h')
  })
})

describe('the prompt a loop sends, in the transcript', () => {
  beforeEach(() => {
    act(() => {
      useStore.setState({ worktrees: [], repos: [], projects: [], settings: null, delegations: { agents: [], attention: {}, inbox: {} } } as never)
    })
  })

  function transcript(items: TurnItem[]): void {
    const ctx = { tabId: TAB, canPublish: false, onOpenArtifact: () => {} }
    render(<div>{buildBlocks(items).map((b) => renderBlock(b, ctx, true))}</div>)
  }

  const item = (id: string): HTMLElement => document.querySelector(`[data-item-id="${id}"]`) as HTMLElement

  it('is a card named for its loop, not a bubble the human typed', () => {
    withLoops([loop()])
    transcript([
      { kind: 'user', id: 'u1', text: 'Check the deploy and say what changed.', origin: 'loop', loopId: 'job1' },
      { kind: 'user', id: 'u2', text: 'post the standup', origin: 'loop', loopId: 'gone' },
      { kind: 'user', id: 'u3', text: 'an older prompt', origin: 'loop' }
    ])
    const card = item('u1')
    expect(card.className).not.toContain('items-end')
    expect(card.getAttribute('data-origin')).toBe('loop')
    expect(within(card).getByText('Loop · Every 5 minutes')).toBeTruthy()
    expect(within(card).getByText('Check the deploy and say what changed.')).toBeTruthy()
    // A loop the session no longer lists, or an item that names none: still a loop's prompt.
    expect(within(item('u2')).getByText('Loop')).toBeTruthy()
    expect(within(item('u2')).getByText('post the standup')).toBeTruthy()
    expect(within(item('u3')).getByText('Loop')).toBeTruthy()
  })

  it('leaves Orbital’s own request to stop a loop out of the transcript', () => {
    withLoops([loop()])
    transcript([
      { kind: 'user', id: 'u1', text: 'Cancel the scheduled job job1.', origin: 'loop-control' },
      { kind: 'user', id: 'u2', text: 'Check the deploy.', origin: 'loop', loopId: 'job1' }
    ])
    expect(item('u1')).toBeNull()
    expect(item('u2')).toBeTruthy()
  })
})
