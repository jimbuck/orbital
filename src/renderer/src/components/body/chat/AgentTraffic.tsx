import { memo, useMemo, useState, type ComponentType, type JSX, type ReactNode } from 'react'
import { Bot, CornerDownRight, MessageSquareReply, Repeat } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '@renderer/store'
import { useChat } from '@renderer/lib/chatStore'
import {
  agentRefOf,
  jumpToTab,
  parseAgentTraffic,
  placeOfTab,
  type AgentRef,
  type AgentUpdate,
  type ParentMessage,
  type UpdateKind
} from '@renderer/lib/delegation'
import { ChatMarkdown } from './ChatMarkdown'
import type { ItemOf } from './rows'
import { FOCUS } from './ui'

/**
 * What agents say to each other, where it lands in a conversation
 * (docs/agent-delegation-plan.md §4): the brief a child was started on, a
 * message its parent sent it, and the reports a parent's children sent up.
 * The prompt a loop sends when it fires is drawn the same way: the session
 * scheduled it, and nobody typed it either.
 *
 * Main delivers each of these as a `user` item, because that is what the
 * agent receives, and marks who it really came from with `origin`. Nobody
 * typed them, so they are not drawn as the human's bubble on the right: they
 * are a card from the left, the same card a plan is, saying who it is from.
 */

type IconType = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>

function clock(ms: number | undefined): string | null {
  if (!ms) return null
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Text past this is cut until asked for: a long report should not push the reply to it off screen. */
const CLIP_LINES = 10
const CLIP_CHARS = 900

/** A message's text as markdown (reports and briefs are written by agents, who write markdown), cut when long. */
function Body({ text, tabId }: { text: string; tabId: string }): JSX.Element {
  const [all, setAll] = useState(false)
  const lines = useMemo(() => text.split('\n'), [text])
  const long = lines.length > CLIP_LINES || text.length > CLIP_CHARS
  return (
    <div className="min-w-0">
      <div className={long && !all ? 'max-h-[176px] overflow-hidden' : ''}>
        <ChatMarkdown markdown={text} tabId={tabId} />
      </div>
      {long && (
        <button
          type="button"
          data-find-skip
          onClick={() => setAll((v) => !v)}
          className={`mt-1 rounded text-[11px] font-medium text-muted hover:text-text ${FOCUS}`}
        >
          {all ? 'Show less' : lines.length > CLIP_LINES ? `Show all ${lines.length} lines` : 'Show all'}
        </button>
      )}
    </div>
  )
}

function Card({
  item,
  Icon,
  label,
  children
}: {
  item: ItemOf<'user'>
  Icon: IconType
  label: ReactNode
  children: ReactNode
}): JSX.Element {
  const time = clock(item.createdAt)
  return (
    // The same space above as a prompt gets: this, too, starts a turn.
    <div data-item-id={item.id} data-origin={item.origin} className="[&:not(:first-child)]:mt-2.5">
      <div className="rounded-card border border-line-2 bg-panel px-3 pb-2 pt-1.5">
        <div className="flex min-h-[20px] items-center gap-2">
          <Icon size={13} strokeWidth={1.5} className="flex-none text-muted" />
          <span className="min-w-0 truncate text-[11.5px] font-semibold text-text-3">{label}</span>
          {time && <time className="ml-auto flex-none font-mono text-[10.5px] text-faint">{time}</time>}
        </div>
        <div className="mt-1">{children}</div>
      </div>
    </div>
  )
}

/** An agent's name as a way to its tab; plain text once the tab is gone. */
function AgentLink({ agent, fallback }: { agent: AgentRef; fallback: string }): JSX.Element {
  if (!agent.tabId) return <span>{fallback}</span>
  return (
    <button
      type="button"
      data-find-skip
      onClick={() => jumpToTab(agent.tabId!)}
      title={`Go to ${agent.label}`}
      className={`rounded text-text-2 hover:text-accent hover:underline ${FOCUS}`}
    >
      {agent.label}
    </button>
  )
}

/** The agent that started the child whose conversation this is. */
function useParent(tabId: string): AgentRef {
  return useStore(
    useShallow((s) => {
      const link = placeOfTab(s.worktrees, s.repos, tabId)?.tab.config.delegation
      return agentRefOf(s, link?.parentTabId ?? null)
    })
  )
}

const UPDATE: Record<UpdateKind, { verb: string; cls: string }> = {
  done: { verb: 'finished', cls: 'text-green-2' },
  blocked: { verb: 'is blocked', cls: 'text-amber-2' },
  failed: { verb: 'failed', cls: 'text-red-2' },
  progress: { verb: 'progress', cls: 'text-muted' }
}

/** One child's report: who, where, how it stands, and what it said. */
function UpdateRow({ update, tabId }: { update: AgentUpdate; tabId: string }): JSX.Element {
  const seq = update.handle ? Number(update.handle.slice(1)) : null
  // The child's tab, if it is still open: the handle is then the way to it.
  const childTabId = useStore((s) =>
    seq === null ? null : (s.delegations.agents.find((a) => a.seq === seq && (a.parentTabId === tabId || a.rootTabId === tabId))?.childTabId ?? null)
  )
  const { verb, cls } = UPDATE[update.kind]
  return (
    <li className="min-w-0">
      <div className="flex min-h-[20px] flex-wrap items-baseline gap-x-2 text-[11.5px]">
        {childTabId ? (
          <button
            type="button"
            data-find-skip
            onClick={() => jumpToTab(childTabId)}
            title={`Go to ${update.handle}`}
            className={`flex-none rounded font-mono text-[11px] font-semibold text-text-2 hover:text-accent hover:underline ${FOCUS}`}
          >
            {update.handle}
          </button>
        ) : (
          <span className="flex-none font-mono text-[11px] font-semibold text-text-2">{update.handle ?? 'An agent'}</span>
        )}
        {update.where && <span className="min-w-0 truncate font-mono text-[10.5px] text-faint">{update.where}</span>}
        <span className={`flex-none font-semibold ${cls}`}>{verb}</span>
        {update.auto && update.kind !== 'failed' && <span className="flex-none text-[10.5px] text-faint">from its last message</span>}
      </div>
      <Body text={update.text} tabId={tabId} />
    </li>
  )
}

function Updates({ updates, tabId }: { updates: AgentUpdate[]; tabId: string }): JSX.Element {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {updates.map((u, i) => (
        <UpdateRow key={i} update={u} tabId={tabId} />
      ))}
    </ul>
  )
}

function FromParent({ messages, tabId }: { messages: ParentMessage[]; tabId: string }): JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      {messages.map((m, i) => (
        <div key={i} className="min-w-0">
          {m.kind === 'answer' && <div className="text-[10.5px] font-semibold text-faint">Answer to your question</div>}
          <Body text={m.text} tabId={tabId} />
        </div>
      ))}
    </div>
  )
}

/** The prompt a loop sent when it fired, under the name the loop goes by in the dock (see ./LoopDock). */
function LoopPrompt({ item, tabId }: { item: ItemOf<'user'>; tabId: string }): JSX.Element {
  // Gone from the session's list (an older conversation, a list since trimmed): it is still a loop's prompt.
  const label = useChat(tabId, (s) => (item.loopId ? s?.session.loops?.find((l) => l.id === item.loopId)?.label : undefined))
  return (
    <Card item={item} Icon={Repeat} label={label ? `Loop · ${label}` : 'Loop'}>
      <span className="sr-only">Prompt from a loop: </span>
      <Body text={item.text} tabId={tabId} />
    </Card>
  )
}

/**
 * A `user` item nobody typed. `origin` says which card it is; what is inside
 * comes from the text main wrote, read back into its parts where it has any
 * (see parseAgentTraffic) and shown as it is where it does not.
 */
export const AgentTraffic = memo(function AgentTraffic({ item, tabId }: { item: ItemOf<'user'>; tabId: string }): JSX.Element {
  const parent = useParent(tabId)
  const traffic = useMemo(
    () => (item.origin === 'delegation-brief' || item.origin === 'loop' ? null : parseAgentTraffic(item.text)),
    [item.origin, item.text]
  )
  const from = <AgentLink agent={parent} fallback="your parent agent" />

  if (item.origin === 'loop') return <LoopPrompt item={item} tabId={tabId} />

  if (item.origin === 'delegation-brief') {
    return (
      <Card item={item} Icon={CornerDownRight} label={<>Brief from {from}</>}>
        <span className="sr-only">Brief: </span>
        <Body text={item.text} tabId={tabId} />
      </Card>
    )
  }

  if (item.origin === 'steer') {
    return (
      <Card item={item} Icon={MessageSquareReply} label={<>Message from {from}</>}>
        <span className="sr-only">Message from the parent agent: </span>
        {traffic ? (
          <div className="flex flex-col gap-2.5">
            {traffic.fromParent.length > 0 && <FromParent messages={traffic.fromParent} tabId={tabId} />}
            {/* A child with children of its own can get both in one delivery. */}
            {traffic.updates.length > 0 && (
              <div>
                <div className="mb-1 text-[10.5px] font-semibold text-faint">Updates from its agents</div>
                <Updates updates={traffic.updates} tabId={tabId} />
              </div>
            )}
          </div>
        ) : (
          <Body text={item.text} tabId={tabId} />
        )}
      </Card>
    )
  }

  const n = traffic?.updates.length ?? 0
  return (
    <Card item={item} Icon={Bot} label={n > 1 ? `Agent updates · ${n}` : 'Agent update'}>
      <span className="sr-only">Update from agents: </span>
      {traffic && n > 0 ? <Updates updates={traffic.updates} tabId={tabId} /> : <Body text={item.text} tabId={tabId} />}
    </Card>
  )
})
