import { useCallback, useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { AgentSetupStatus } from '@shared/chat'
import type { Tab } from '@shared/types'
import { paneTabs, providerLabel, resolveAgentRef } from '@shared/types'
import { useStore } from '@renderer/store'
import { chatState, connectChat, reloadChat, useChat } from '@renderer/lib/chatStore'
import { fireAndForget } from '@renderer/lib/bridge'
import { primaryMod } from '@renderer/lib/platform'
import { useSetting } from '@renderer/lib/settings'
import { Spinner } from '@renderer/lib/status'
import { ArtifactPane } from './artifact/ArtifactPane'
import { useChatContextMenu } from './ChatContextMenu'
import { ChatFind } from './ChatFind'
import { ChatHeader, ProviderIcon } from './ChatHeader'
import { installChatStyles } from './chatStyles'
import { Composer } from './Composer'
import { Conversation, type ConversationHandle } from './Conversation'
import { DelegationDock } from './DelegationDock'
import { LoopDock } from './LoopDock'
import { RequestDock } from './RequestCards'
import type { ItemOf } from './rows'
import { BTN_PRIMARY, BTN_QUIET, CHAT_COLUMN, CHAT_UNDER_SCROLL } from './ui'
import { switchAgentView } from './viewSwitch'

/**
 * An agent tab shown as a conversation: the same session the terminal view
 * runs, drawn from the event stream instead of a PTY.
 *
 * Top to bottom: a header strip (agent, model, permission mode, usage, the
 * way back to the terminal), for an agent that was delegated to or that
 * delegated its place among those agents (see ./DelegationDock), the loops
 * scheduled to wake the session (see ./LoopDock), the
 * transcript, then whatever is waiting on the
 * user (a request card, or a setup problem), then the composer. An artifact
 * opened "beside" docks to the right of all of it.
 *
 * Like a terminal tab, this stays mounted while another tab is showing in its
 * pane, so a reply keeps streaming into it and the scroll position, the draft
 * and any opened rows are where they were left.
 */

const SETUP_HEADLINE: Record<AgentSetupStatus['stage'], string> = {
  ok: '',
  missing: "The agent's CLI was not found",
  logged_out: 'The agent is not signed in',
  rate_limited: 'The rate limit has been reached',
  timeout: 'The setup check timed out',
  failed: 'The setup check failed',
  unsupported: 'This agent has no chat view'
}

/** A profile's chat readiness: the cached result first, then whatever main pushes after a re-check. */
function useAgentSetup(agentId: string | undefined): {
  status: AgentSetupStatus | null
  checking: boolean
  recheck: () => void
} {
  const [status, setStatus] = useState<AgentSetupStatus | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (!agentId) return
    let live = true
    setStatus(null)
    window.orbital.agentSetupCheck(agentId).then(
      (s) => {
        if (live) setStatus(s)
      },
      // The check itself being unavailable is not a setup problem to report:
      // sending will surface whatever is actually wrong.
      () => {}
    )
    const off = window.orbital.onAgentSetupStatus?.((s) => {
      if (live && s.agentId === agentId) setStatus(s)
    })
    return () => {
      live = false
      off?.()
    }
  }, [agentId])

  const recheck = useCallback(() => {
    if (!agentId) return
    setChecking(true)
    window.orbital.agentSetupCheck(agentId, true).then(
      (s) => {
        setStatus(s)
        setChecking(false)
      },
      () => setChecking(false)
    )
  }, [agentId])

  return { status, checking, recheck }
}

/** Something that stops the chat from working, with what to do about it. Docked above the composer. */
function Problem({
  headline,
  message,
  retryLabel,
  retrying,
  onRetry,
  onTerminal
}: {
  headline: string
  message: string
  retryLabel: string
  retrying: boolean
  onRetry: () => void
  /** Offered when the same session can be opened in a terminal. */
  onTerminal: (() => void) | null
}): JSX.Element {
  return (
    <div className={`mb-2 flex-none ${CHAT_UNDER_SCROLL}`}>
      <div className={CHAT_COLUMN}>
        <section role="alert" className="rounded-[14px] border border-amber/40 bg-panel px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <TriangleAlert size={14} strokeWidth={1.75} className="flex-none text-amber" />
            <h3 className="m-0 text-[12.5px] font-semibold text-text">{headline}</h3>
          </div>
          <p className="allow-select m-0 mt-1 whitespace-pre-wrap break-words text-[12px] leading-[1.5] text-text-3">{message}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {onTerminal && (
              <button type="button" onClick={onTerminal} className={BTN_PRIMARY}>
                Open in terminal
              </button>
            )}
            <button type="button" disabled={retrying} onClick={onRetry} className={BTN_QUIET}>
              {retrying && <Spinner className="text-[11px]" />}
              {retryLabel}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

const NO_FORCED: ReadonlySet<string> = new Set()

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const x of a) if (!b.has(x)) return false
  return true
}


/**
 * Show an artifact in a tab of its own, in the chat's pane, in front: the
 * whole pane rather than a dock beside the conversation. The same artifact
 * already open in a tab of this Worktree is brought forward instead.
 */
async function openArtifactTab(chatTabId: string, item: ItemOf<'artifact'>, file: string): Promise<void> {
  // paneTabs: a wizard's own chat is embedded, not in the tab strip.
  const worktree = useStore.getState().worktrees.find((w) => w.panes.some((p) => paneTabs(p).some((t) => t.id === chatTabId)))
  const pane = worktree?.panes.find((p) => paneTabs(p).some((t) => t.id === chatTabId))
  if (!worktree || !pane) return
  for (const p of worktree.panes) {
    const open = p.tabs.find((t) => t.type === 'artifact' && t.config.artifact?.itemId === item.id && t.config.artifact.chatTabId === chatTabId)
    if (open) return window.orbital.setActiveTab(open.paneId, open.id)
  }
  const tab = await window.orbital.createTab(worktree.id, pane.id, 'artifact', {
    title: item.title,
    artifact: { itemId: item.id, chatTabId, file }
  })
  await window.orbital.setActiveTab(tab.paneId, tab.id)
}

/** The artifact each chat tab has docked beside it, and how wide, across remounts. */
const dockedBeside = new Map<string, { id: string; ratio: number }>()

/** Test hook. */
export function __resetDockedBeside(): void {
  dockedBeside.clear()
}

export default function ChatView({ tab, active }: { tab: Tab; active: boolean }): JSX.Element {
  installChatStyles()
  const tabId = tab.id

  useEffect(() => connectChat(tabId), [tabId])

  const phase = useChat(tabId, (s) => s?.phase ?? 'loading')
  const loadError = useChat(tabId, (s) => s?.loadError ?? null)
  const hasRequest = useChat(tabId, (s) => (s?.requests.length ?? 0) > 0)
  const turnState = useChat(tabId, (s) => s?.turn?.state ?? null)
  const sessionAgentId = useChat(tabId, (s) => s?.session.agentId || undefined)
  const sessionProvider = useChat(tabId, (s) => s?.session.provider || undefined)
  // A wizard's own chat has nowhere to show a terminal view.
  const canTerminal = useChat(tabId, (s) => s?.session.capabilities.terminalView ?? true) && !tab.config.embed
  const canPublish = useChat(tabId, (s) => s?.session.capabilities.publish ?? false)

  // The profile this tab launches, resolved the way the tab strip does it.
  const agents = useSetting('agents')
  const worktree = useStore((s) => s.worktrees.find((w) => w.id === tab.worktreeId))
  const defaultAgentId = useStore((s) => s.repos.find((r) => r.id === worktree?.repoId)?.defaultAgentId)
  const agent = resolveAgentRef(agents, sessionAgentId ?? tab.config.agentId, tab.config.agentProvider, defaultAgentId)
  const agentName = agent?.name ?? providerLabel(sessionProvider ?? tab.config.agentProvider ?? 'claude')
  const provider = agent?.provider ?? sessionProvider

  const setup = useAgentSetup(agent?.id ?? sessionAgentId)
  const setupProblem = setup.status && !setup.status.ok ? setup.status : null

  /* ---- Find ------------------------------------------------------------ */
  const conversation = useRef<ConversationHandle | null>(null)
  const [find, setFind] = useState<{ open: boolean; seq: number; seed?: string }>({ open: false, seq: 0 })
  const [forcedOpen, setForcedOpen] = useState<ReadonlySet<string>>(NO_FORCED)
  const onForcedOpen = useCallback((ids: ReadonlySet<string>) => {
    // Same ids, same object: the rows reading this context are left alone.
    setForcedOpen((cur) => (sameSet(cur, ids) ? cur : ids))
  }, [])
  const openFind = useCallback(() => setFind((f) => ({ open: true, seq: f.seq + 1 })), [])
  const findText = useCallback((seed: string) => setFind((f) => ({ open: true, seq: f.seq + 1, seed })), [])
  const contextMenu = useChatContextMenu(tabId, findText)
  const closeFind = useCallback(() => {
    setFind((f) => ({ ...f, open: false }))
    conversation.current?.focus()
  }, [])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (primaryMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      e.stopPropagation()
      openFind()
    }
  }

  /* ---- Open in tab, else docked beside ------------------------------------ */
  // Kept per tab outside the component: splitting or closing a pane remounts
  // the view, and the docked artifact should still be there after.
  const [besideId, setBesideId] = useState<string | null>(() => dockedBeside.get(tabId)?.id ?? null)
  const openArtifact = useCallback(
    (artifactId: string) => {
      const item = chatState(tabId)?.items.find((i): i is ItemOf<'artifact'> => i.kind === 'artifact' && i.id === artifactId)
      // The tab reads the artifact's file; one Orbital couldn't save has only the dock.
      if (!item?.source.file) return setBesideId(artifactId)
      fireAndForget(openArtifactTab(tabId, item, item.source.file))
    },
    [tabId]
  )
  const beside = useChat(tabId, (s) =>
    besideId ? s?.items.find((i): i is ItemOf<'artifact'> => i.kind === 'artifact' && i.id === besideId) : undefined
  )
  const [ratio, setRatio] = useState(() => dockedBeside.get(tabId)?.ratio ?? 0.46)
  useEffect(() => {
    if (besideId) dockedBeside.set(tabId, { id: besideId, ratio })
    else dockedBeside.delete(tabId)
  }, [tabId, besideId, ratio])
  const [dragging, setDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const root = rootRef.current
    if (!root) return
    const move = (ev: MouseEvent): void => {
      const box = root.getBoundingClientRect()
      setRatio(Math.min(0.72, Math.max(0.24, (box.right - ev.clientX) / box.width)))
    }
    const stop = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
      dragCleanup.current = null
      setDragging(false)
    }
    setDragging(true)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
    dragCleanup.current = stop
  }

  /* ---- What blocks the composer ----------------------------------------- */
  const blocked = setupProblem
    ? 'Chat is unavailable until the problem above is fixed.'
    : phase === 'failed'
      ? 'The conversation could not be loaded.'
      : phase === 'loading'
        ? 'Loading the conversation…'
        : hasRequest
          ? 'Answer the request above to continue.'
          : null

  const toTerminal = canTerminal ? () => void switchAgentView(tabId, 'terminal') : null

  const announce = hasRequest
    ? 'The agent needs your answer.'
    : turnState === 'running'
      ? 'The agent is working.'
      : turnState === 'done'
        ? 'The agent finished.'
        : turnState === 'interrupted'
          ? 'The agent was stopped.'
          : turnState === 'error'
            ? 'The turn failed.'
            : ''

  const empty =
    phase === 'loading' ? (
      <div className="flex items-center gap-2 pl-[2px] pt-2 text-[12px] text-muted">
        <Spinner className="text-[11px] text-working" />
        Loading the conversation
      </div>
    ) : setupProblem || phase === 'failed' ? null : (
      <div className="pt-3">
        <ProviderIcon provider={provider} size={18} className="text-faint" />
        <p className="m-0 mt-2.5 text-[13px] leading-[1.5] text-text-2">
          Ask {agentName} to work in <span className="font-mono text-[12px] text-text">{worktree?.name ?? 'this Worktree'}</span>.
        </p>
        <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[11.5px] text-muted">
          <li>
            <kbd className="mr-1.5 rounded-[4px] border border-line-strong px-1 font-mono text-[10.5px] text-text-3">/</kbd>
            runs one of its commands
          </li>
          <li>
            <kbd className="mr-1.5 rounded-[4px] border border-line-strong px-1 font-mono text-[10.5px] text-text-3">@</kbd>
            mentions a file
          </li>
          <li>Paste or drop an image to attach it</li>
        </ul>
      </div>
    )

  return (
    <div ref={rootRef} data-chat-view={tabId} onKeyDown={onKeyDown} className={`flex h-full w-full min-w-0 bg-pane ${dragging ? 'select-none' : ''}`}>
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col" style={beside ? { flexBasis: 0, flexGrow: 1 - ratio } : undefined}>
        <DelegationDock tab={tab} />
        <LoopDock tab={tab} shown={active} />
        <div className="relative min-h-0 flex-1" onContextMenu={contextMenu.onContextMenu}>
          <Conversation
            ref={conversation}
            tabId={tabId}
            active={active}
            forcedOpen={forcedOpen}
            onOpenArtifact={openArtifact}
            empty={empty}
          />
          {contextMenu.menu}
          {find.open && (
            <ChatFind
              tabId={tabId}
              conversation={conversation}
              focusSeq={find.seq}
              seed={find.seed}
              onForcedOpen={onForcedOpen}
              onClose={closeFind}
            />
          )}
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>
        {setupProblem ? (
          <Problem
            headline={SETUP_HEADLINE[setupProblem.stage] || 'Chat is not available'}
            message={setupProblem.message}
            retryLabel="Check again"
            retrying={setup.checking}
            onRetry={setup.recheck}
            onTerminal={toTerminal}
          />
        ) : phase === 'failed' ? (
          <Problem
            headline="The conversation could not be loaded"
            message={loadError ?? 'No reason was given.'}
            retryLabel="Try again"
            retrying={false}
            onRetry={() => reloadChat(tabId)}
            onTerminal={toTerminal}
          />
        ) : (
          <RequestDock tabId={tabId} />
        )}
        <Composer tabId={tabId} active={active} blocked={blocked} placeholder={`Message ${agentName}`} />
        <ChatHeader tabId={tabId} agentName={agentName} provider={provider} onFind={openFind} canSwitchView={!tab.config.embed} />
      </div>
      {beside && (
        <>
          <div
            onMouseDown={startResize}
            onDoubleClick={() => setRatio(0.46)}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the artifact pane"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              const step = e.shiftKey ? 0.08 : 0.02
              setRatio((r) => Math.min(0.72, Math.max(0.24, r + (e.key === 'ArrowLeft' ? step : -step))))
            }}
            className={`w-1 flex-none cursor-col-resize bg-line outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 ${
              dragging ? 'bg-accent/60' : ''
            }`}
          />
          {/* A frame under the pointer would swallow the drag's mouse events. */}
          <div className={`h-full min-h-0 min-w-0 overflow-hidden ${dragging ? 'pointer-events-none' : ''}`} style={{ flexBasis: 0, flexGrow: ratio }}>
            <ArtifactPane tabId={tabId} item={beside} canPublish={canPublish} onClose={() => setBesideId(null)} />
          </div>
        </>
      )}
    </div>
  )
}
