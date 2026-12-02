import { useEffect, useRef, type JSX } from 'react'
import { useStore, type ChildrenCloseRequest } from '@renderer/store'
import { useSetting } from '@renderer/lib/settings'
import { resolveAgentRef } from '@shared/types'
import { answerChildrenClose, cancelChildrenClose } from '@renderer/lib/delegationClose'
import { tabTitle } from './TabStrip'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * The one stop / leave running / cancel prompt for closing agent tabs whose
 * delegated children are still open, whoever asked for the close (see
 * lib/delegationClose). Mounted once, at the window level, beside
 * UnsavedCloseHost, and drawn the way its prompt is.
 */
export default function DelegationCloseHost(): JSX.Element | null {
  const request = useStore((s) => s.childrenClose)
  if (!request) return null
  return <Ask key={request.id} request={request} />
}

function Ask({ request }: { request: ChildrenCloseRequest }): JSX.Element {
  const agents = useSetting('agents')
  const leaveRef = useRef<HTMLButtonElement>(null)
  // Leave running is the default: it is what a close does when nobody is asked, and it loses nothing.
  useEffect(() => {
    leaveRef.current?.focus()
  }, [])
  // Escape and the scrim are Cancel, so a stray key can neither stop agents nor close the tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      cancelChildrenClose(request.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [request.id])

  const { parents, count, closing } = request
  const one = parents.length === 1
  const whose = one ? 'its' : 'their'
  const title = count === 1 ? `Stop ${whose} agent or leave it running?` : `Stop ${whose} ${count} agents or leave them running?`
  const name = one ? tabTitle(parents[0], resolveAgentRef(agents, parents[0].config.agentId, parents[0].config.agentProvider)) : ''
  const started = count === 1 ? 'an agent that is' : 'agents that are'
  const subject = one
    ? closing > 1
      ? `One of the ${closing} tabs you are closing, ${name}, started ${started} still open.`
      : `${name} started ${started} still open.`
    : `${parents.length} of the tabs you are closing started agents that are still open.`

  const btn = `rounded-btn px-3 py-[6px] text-[12px] font-semibold transition-colors ${FOCUS}`
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-scrim p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancelChildrenClose(request.id)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="children-close-title"
        aria-describedby="children-close-body"
        style={{ animation: 'panelIn .16s ease-out' }}
        className="w-[380px] max-w-full rounded-modal border border-line-strong bg-panel p-[18px] elev-modal"
      >
        <div id="children-close-title" className="text-[13.5px] font-bold text-text">
          {title}
        </div>
        <div id="children-close-body" className="mt-1.5 text-[12px] leading-relaxed text-dim">
          {subject} Stopping cancels {count === 1 ? 'it' : 'them'}, and any agents {count === 1 ? 'it' : 'they'} started. Left running,{' '}
          {count === 1 ? 'it carries' : 'they carry'} on without {one ? 'this tab' : 'these tabs'}.
        </div>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => answerChildrenClose(request.id, 'stop')}
            className={`${btn} mr-auto bg-red/15 text-red-2 hover:bg-red/25`}
          >
            {count === 1 ? 'Stop agent' : 'Stop agents'}
          </button>
          <button
            type="button"
            onClick={() => cancelChildrenClose(request.id)}
            className={`${btn} border border-line-2 bg-hover text-text-2 hover:bg-panel-2`}
          >
            Cancel
          </button>
          <button
            ref={leaveRef}
            type="button"
            onClick={() => answerChildrenClose(request.id, 'orphan')}
            className={`${btn} bg-accent text-on-accent hover:bg-accent-hover`}
          >
            Leave running
          </button>
        </div>
      </div>
    </div>
  )
}
