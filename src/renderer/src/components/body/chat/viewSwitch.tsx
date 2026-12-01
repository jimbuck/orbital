import { useEffect, useRef, type JSX } from 'react'
import { create } from 'zustand'
import type { AgentView } from '@shared/chat'
import type { Pane, Tab } from '@shared/types'
import { Spinner } from '@renderer/lib/status'
import { BTN_PRIMARY, BTN_QUIET } from './ui'

/**
 * Flipping an agent tab between its two views, chat and terminal, on the same
 * session.
 *
 * Main does the work (`chatSetView`). What is here is the part with a decision
 * in it: if the agent is mid-turn, main answers `busy` instead of switching,
 * and the user is asked whether to interrupt. The question is asked in the
 * tab's own pane, whichever view it is showing and wherever the switch was
 * asked for (the chat header, the tab strip, the command palette), which is
 * why it lives in a small store of its own rather than in any one of those.
 */

/** The view an agent tab is showing. Tabs from before the chat view existed have none, and are terminals. */
export function agentViewOf(tab: Pick<Tab, 'config'>): AgentView {
  return tab.config.view === 'chat' ? 'chat' : 'terminal'
}

type Prompt =
  /** Main said the agent is mid-turn: confirm, then ask again with force. */
  | { tabId: string; view: AgentView; kind: 'busy' }
  /** The switch cannot happen (no chat driver, setup not passing, or it failed). */
  | { tabId: string; view: AgentView; kind: 'refused'; message: string }

interface ViewSwitchStore {
  prompt: Prompt | null
  /** The tab whose switch is in flight. */
  switching: string | null
}

export const useViewSwitch = create<ViewSwitchStore>(() => ({ prompt: null, switching: null }))

/**
 * Ask main to show `tabId` as `view`. On success the tab's config changes and
 * the pane re-renders into the other view; otherwise a prompt is raised.
 */
export async function switchAgentView(tabId: string, view: AgentView, force = false): Promise<void> {
  if (useViewSwitch.getState().switching === tabId) return
  useViewSwitch.setState({ switching: tabId, prompt: null })
  try {
    const result = await window.orbital.chatSetView(tabId, view, force)
    if (result.ok) useViewSwitch.setState({ switching: null, prompt: null })
    else if (result.reason === 'busy') useViewSwitch.setState({ switching: null, prompt: { tabId, view, kind: 'busy' } })
    else useViewSwitch.setState({ switching: null, prompt: { tabId, view, kind: 'refused', message: result.message } })
  } catch (err) {
    useViewSwitch.setState({
      switching: null,
      prompt: { tabId, view, kind: 'refused', message: err instanceof Error ? err.message : String(err) }
    })
  }
}

export function dismissViewSwitch(): void {
  useViewSwitch.setState({ prompt: null })
}

/** The switch question, laid across the top of the pane that holds the tab. Renders nothing otherwise. */
export function ViewSwitchPrompt({ pane }: { pane: Pane }): JSX.Element | null {
  const prompt = useViewSwitch((s) => s.prompt)
  const switching = useViewSwitch((s) => s.switching)
  const mine = prompt && pane.tabs.some((t) => t.id === prompt.tabId) ? prompt : null
  const firstRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!mine) return
    firstRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      dismissViewSwitch()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [mine])

  if (!mine) return null
  const target = mine.view === 'terminal' ? 'the terminal' : 'chat'
  const busy = switching === mine.tabId

  return (
    <div
      role="alertdialog"
      aria-label={`Switch to ${target}`}
      className="absolute inset-x-0 top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-strong bg-elev px-3 py-2 elev-menu"
    >
      <p className="m-0 min-w-0 flex-1 text-[12px] leading-[1.45] text-text-2">
        {mine.kind === 'busy'
          ? `The agent is in the middle of a turn. Interrupt it and switch to ${target}?`
          : `Could not switch to ${target}. ${mine.message}`}
      </p>
      <div className="flex flex-none items-center gap-2">
        {mine.kind === 'busy' ? (
          <>
            {/* Cancel is first and takes focus: Enter on a prompt that just appeared must not interrupt a running turn. */}
            <button ref={firstRef} type="button" disabled={busy} onClick={dismissViewSwitch} className={BTN_QUIET}>
              Keep it running
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void switchAgentView(mine.tabId, mine.view, true)}
              className={BTN_PRIMARY}
            >
              {busy && <Spinner className="text-[11px]" />}
              Interrupt and switch
            </button>
          </>
        ) : (
          <button ref={firstRef} type="button" onClick={dismissViewSwitch} className={BTN_QUIET}>
            Dismiss
          </button>
        )}
      </div>
    </div>
  )
}
