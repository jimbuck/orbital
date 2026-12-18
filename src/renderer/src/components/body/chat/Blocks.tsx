import { Fragment, memo, useCallback, useState, type JSX } from 'react'
import { Check, ChevronRight, Info, ListTodo, OctagonAlert, TriangleAlert } from 'lucide-react'
import { Spinner } from '@renderer/lib/status'
import { AgentTraffic } from './AgentTraffic'
import { ArtifactCard } from './artifact/ArtifactCard'
import { ChatMarkdown } from './ChatMarkdown'
import { ReplyActions, UserMessageActions } from './MessageActions'
import { WorkLedger } from './ToolCard'
import type { Block, ItemOf } from './rows'
import { FOCUS, ImageStrip } from './ui'

/**
 * What each kind of block looks like in the conversation.
 *
 * Who is speaking is said by SIDE, with no avatars or name labels: what the
 * user wrote is a filled bubble against the right edge, and everything the
 * agent did (prose, its work, plans, artifacts, notices) runs the full width
 * from the left with no bubble around it. Scanning back for a turn, the
 * bubbles on the right are the landmarks. That is why a message the human did
 * not write (a brief, a parent's message, reports from an agent's children) is
 * not a bubble, though the agent received it as one: see ./AgentTraffic.
 */

function clock(ms: number | undefined): string | null {
  if (!ms) return null
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Lines of a prompt shown before it is cut: a pasted log should not push its own answer off screen. */
const PROMPT_CLIP_LINES = 12

const UserMessage = memo(function UserMessage({
  item,
  tabId,
  takeBack
}: {
  item: ItemOf<'user'>
  tabId: string
  takeBack: boolean
}): JSX.Element {
  const [all, setAll] = useState(false)
  const lines = item.text.split('\n')
  const long = lines.length > PROMPT_CLIP_LINES || item.text.length > 1600
  const shown = !long || all ? item.text : lines.slice(0, PROMPT_CLIP_LINES).join('\n').slice(0, 1600)
  const time = clock(item.createdAt)
  const hasImages = !!item.images && item.images.length > 0
  return (
    // The extra space above sets a new turn apart from the reply before it.
    <div data-item-id={item.id} className="group/user flex flex-col items-end gap-1.5 [&:not(:first-child)]:mt-2.5">
      <span className="sr-only">You: </span>
      {hasImages && <ImageStrip images={item.images!} size={88} align="end" />}
      {(item.text !== '' || !hasImages) && (
        <div className="relative max-w-[86%] rounded-[16px] border border-line bg-panel-2 px-3.5 py-2 @[560px]:max-w-[78%]">
          {/* Out in the margin the bubble leaves free, and only when asked for: a column of times is noise. */}
          {time && (
            <time className="pointer-events-none absolute bottom-[10px] right-full mr-2 whitespace-nowrap font-mono text-[10px] text-faint opacity-0 transition-opacity group-hover/user:opacity-100">
              {time}
            </time>
          )}
          <div className="allow-select whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-text">
            {shown}
            {long && !all && '…'}
          </div>
          {long && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className={`mt-1 rounded text-[11px] font-medium text-muted hover:text-text ${FOCUS}`}
            >
              {all ? 'Show less' : `Show all ${lines.length} lines`}
            </button>
          )}
        </div>
      )}
      <UserMessageActions tabId={tabId} itemId={item.id} text={item.text} takeBack={takeBack} />
    </div>
  )
})

const AssistantMessage = memo(function AssistantMessage({
  item,
  tabId,
  canFork
}: {
  item: ItemOf<'assistant'>
  tabId: string
  canFork: boolean
}): JSX.Element {
  return (
    <div data-item-id={item.id} className="group/msg">
      <span className="sr-only">Agent: </span>
      <ChatMarkdown markdown={item.markdown} tabId={tabId} streaming={!item.final} />
      {/*
        The message's actions sit on a row of their own under it, never over
        the text. The row is always there (empty while the reply streams), so
        the button showing on hover, or the reply finishing, moves nothing.
      */}
      {item.final ? (
        // A reply inside a subagent's work is not a point the conversation can be cut at.
        <ReplyActions tabId={tabId} itemId={item.id} markdown={item.markdown} canFork={canFork && !item.parentId} />
      ) : (
        <div data-find-skip className="-mb-1 h-6" />
      )}
    </div>
  )
})

type PlanItem = ItemOf<'plan'>

function PlanMark({ status }: { status: PlanItem['entries'][number]['status'] }): JSX.Element {
  if (status === 'done') {
    return (
      <span className="flex size-[13px] flex-none items-center justify-center rounded-full bg-green/15 text-green">
        <Check size={9} strokeWidth={3} />
      </span>
    )
  }
  if (status === 'active') return <Spinner className="mx-[1.5px] text-[10px] text-working" />
  return <span className="size-[13px] flex-none rounded-full border border-dim" />
}

/**
 * The agent's task list. The strip under the heading is the list again at a
 * glance: one segment per entry, so "how far along" needs no reading.
 */
const PlanView = memo(function PlanView({ item, superseded }: { item: PlanItem; superseded: boolean }): JSX.Element {
  const [open, setOpen] = useState(false)
  const done = item.entries.filter((e) => e.status === 'done').length
  const count = `${done} of ${item.entries.length} done`

  // An earlier version of a plan that has since been replaced: a line of history, openable.
  if (superseded && !open) {
    return (
      <div data-item-id={item.id}>
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setOpen(true)}
          className={`group flex min-h-[24px] items-center gap-2 rounded-[5px] pr-1.5 text-[11.5px] text-muted hover:text-text-2 ${FOCUS}`}
        >
          <ListTodo size={13} strokeWidth={1.5} />
          <span className="font-semibold">Plan updated</span>
          <span className="font-mono text-[10.5px] text-faint">{count}</span>
          <ChevronRight size={12} strokeWidth={1.75} className="text-faint" />
        </button>
      </div>
    )
  }

  return (
    <div data-item-id={item.id}>
      <div className={`rounded-card border border-line-2 bg-panel px-3 pb-2 pt-1.5 ${superseded ? 'opacity-70' : ''}`}>
        <div className="flex items-center gap-2">
          <ListTodo size={13} strokeWidth={1.5} className="flex-none text-muted" />
          <span className="text-[11.5px] font-semibold text-text-3">{superseded ? 'Earlier plan' : 'Plan'}</span>
          <span className="ml-auto font-mono text-[10.5px] text-faint">{count}</span>
        </div>
        <div aria-hidden className="mb-1.5 mt-1.5 flex gap-[2px]">
          {item.entries.map((e, i) => (
            <span
              key={i}
              className={`h-[3px] min-w-0 flex-1 rounded-full ${
                e.status === 'done' ? 'bg-green/70' : e.status === 'active' ? 'bg-working' : 'bg-line-strong'
              }`}
            />
          ))}
        </div>
        <ol className="m-0 flex list-none flex-col gap-[3px] p-0">
          {item.entries.map((e, i) => (
            <li key={i} className="flex items-start gap-2 text-[12.5px] leading-[1.45]">
              <span className="flex h-[18px] flex-none items-center">
                <PlanMark status={e.status} />
              </span>
              <span
                className={`allow-select min-w-0 ${
                  e.status === 'done' ? 'text-muted' : e.status === 'active' ? 'font-medium text-text' : 'text-text-2'
                }`}
              >
                <span className="sr-only">{e.status === 'done' ? 'Done: ' : e.status === 'active' ? 'In progress: ' : 'To do: '}</span>
                {e.text}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
})

const NOTICE = {
  info: { Icon: Info, cls: 'text-muted', box: '' },
  warn: { Icon: TriangleAlert, cls: 'text-amber-2', box: 'bg-amber/[0.07] border-amber/25' },
  error: { Icon: OctagonAlert, cls: 'text-red-2', box: 'bg-red/[0.07] border-red/25' }
} as const

const NoticeRow = memo(function NoticeRow({ item }: { item: ItemOf<'notice'> }): JSX.Element {
  const { Icon, cls, box } = NOTICE[item.level]
  return (
    <div data-item-id={item.id}>
      <div
        role={item.level === 'error' ? 'alert' : undefined}
        // A warning is as wide as what it says, not a band across the pane.
        className={`flex w-fit max-w-full items-start gap-2 text-[12px] leading-[1.5] ${cls} ${box ? `rounded-btn border px-2.5 py-1.5 ${box}` : ''}`}
      >
        <Icon size={13} strokeWidth={1.5} className="mt-[2.5px] flex-none" />
        <span className="allow-select min-w-0 whitespace-pre-wrap break-words">{item.text}</span>
      </div>
    </div>
  )
})

export interface BlockContext {
  tabId: string
  canPublish: boolean
  onOpenArtifact: (artifactId: string) => void
  /** Replies offer "Fork from here" (ChatCapabilities.fork). */
  canFork: boolean
  /** The message Edit and Delete can take back: the one the last turn, stopped or failed, ran on. */
  takeBackId: string | null
}

/**
 * One block of the conversation. `settled` says the block is done growing
 * (prose followed it, or the turn ended), which is when a long ledger may fold.
 */
export function renderBlock(block: Block, ctx: BlockContext, settled: boolean): JSX.Element {
  switch (block.type) {
    case 'user':
      // Orbital's own `/compact`, and its asking the agent to stop a loop: the notices around them say what happened.
      if (block.item.origin === 'idle-compact' || block.item.origin === 'loop-control' || block.item.origin === 'wizard-context') {
        return <Fragment key={block.key} />
      }
      // `origin` unset is the human, as is every item from before it existed.
      return block.item.origin && block.item.origin !== 'human' ? (
        <AgentTraffic key={block.key} item={block.item} tabId={ctx.tabId} />
      ) : (
        <UserMessage key={block.key} item={block.item} tabId={ctx.tabId} takeBack={ctx.takeBackId === block.item.id} />
      )
    case 'assistant':
      return <AssistantMessage key={block.key} item={block.item} tabId={ctx.tabId} canFork={ctx.canFork} />
    case 'work':
      return <BoundLedger key={block.key} block={block} ctx={ctx} settled={settled} />
    case 'plan':
      return <PlanView key={block.key} item={block.item} superseded={block.superseded} />
    case 'artifact':
      return (
        <div key={block.key} data-item-id={block.item.id}>
          <ArtifactCard tabId={ctx.tabId} item={block.item} canPublish={ctx.canPublish} onOpenArtifact={ctx.onOpenArtifact} />
        </div>
      )
    case 'notice':
      return <NoticeRow key={block.key} item={block.item} />
  }
}

/** Binds the ledger's recursion to a context that is stable across renders, so its memo holds. */
const BoundLedger = memo(function BoundLedger({
  block,
  ctx,
  settled
}: {
  block: Extract<Block, { type: 'work' }>
  ctx: BlockContext
  settled: boolean
}): JSX.Element {
  // What ran under a tool call never folds on its own: its card is what
  // collapses, and a subagent still running is the thing being watched.
  const nested = useCallback((child: Block) => renderBlock(child, ctx, false), [ctx])
  return <WorkLedger entries={block.entries} settled={settled} tabId={ctx.tabId} renderBlock={nested} />
})
