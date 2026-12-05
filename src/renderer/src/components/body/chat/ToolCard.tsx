import { memo, useContext, useMemo, useState, type ComponentType, type JSX, type ReactNode } from 'react'
import {
  Bot,
  Brain,
  ChevronRight,
  FilePenLine,
  FileText,
  Globe,
  ListTodo,
  Plug,
  Search,
  SquareTerminal,
  Wrench
} from 'lucide-react'
import type { ToolKind } from '@shared/chat'
import { Spinner } from '@renderer/lib/status'
import { delegatedTo } from '@renderer/lib/delegation'
import DiffView from '../DiffView'
import { ChatMarkdown } from './ChatMarkdown'
import { editStat, editToFileDiff } from './editDiff'
import { summarizeWork, type Block, type ThinkingItem, type ToolItem, type WorkEntry } from './rows'
import { openFileRef, worktreePathFor } from './tabContext'
import { FOCUS, ForcedOpenContext, ImageStrip } from './ui'

/**
 * The agent's work between two pieces of prose, as a ledger: one quiet line
 * per tool call or thinking block, each as wide as what it says, with its
 * caret right after the words rather than across the pane from them.
 *
 * The rule the rows follow is the cockpit's: nominal is quiet. A call that
 * worked gets no tick and no colour, because forty green ticks say nothing; a
 * running call carries the comet, and only a failure or a denial is tinted.
 * Scanning a long run, the eye lands on what went wrong.
 *
 * Every row opens to what was asked and what came back. An edit opens to its
 * diff, through the same `DiffView` the git panel uses.
 */

type IconType = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>

const KIND_ICON: Record<ToolKind, IconType> = {
  read: FileText,
  edit: FilePenLine,
  exec: SquareTerminal,
  search: Search,
  fetch: Globe,
  mcp: Plug,
  task: Bot,
  todo: ListTodo,
  other: Wrench
}

/** `mcp__orbital__show_artifact` → server "orbital", tool "show_artifact". Other names pass through. */
export function toolLabel(tool: string): { server: string | null; name: string } {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  return m ? { server: m[1], name: m[2] } : { server: null, name: tool }
}

/** Colour escapes a command wrote for a terminal that is not here. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g

/** Lines shown before a long output is cut, and how many characters that may be. */
const CLIP_LINES = 40
const CLIP_CHARS = 6000

function OutputText({ text, isError }: { text: string; isError?: boolean }): JSX.Element {
  const [all, setAll] = useState(false)
  const clean = useMemo(() => text.replace(ANSI, '').replace(/\s+$/, ''), [text])
  const lines = useMemo(() => clean.split('\n'), [clean])
  const long = lines.length > CLIP_LINES || clean.length > CLIP_CHARS
  const shown = !long || all ? clean : lines.slice(0, CLIP_LINES).join('\n').slice(0, CLIP_CHARS)
  return (
    <div className="rounded-[7px] border border-line-2 bg-bg">
      <pre
        className={`allow-select m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words px-2.5 py-1.5 font-mono text-[11.5px] leading-[1.55] ${
          isError ? 'text-red-2' : 'text-text-3'
        }`}
      >
        {shown}
      </pre>
      {long && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className={`w-full rounded-b-[7px] border-t border-line-2 px-2.5 py-1 text-left text-[11px] font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
        >
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  )
}

/** A tool's input as a short table of its fields; a non-object input as text. */
function InputFields({ input, skip }: { input: unknown; skip?: string[] }): JSX.Element | null {
  if (input === null || input === undefined) return null
  if (typeof input !== 'object' || Array.isArray(input)) {
    const text = typeof input === 'string' ? input : JSON.stringify(input, null, 2)
    return text ? <OutputText text={text} /> : null
  }
  const fields = Object.entries(input as Record<string, unknown>).filter(
    ([key, value]) => !skip?.includes(key) && value !== undefined && value !== null && value !== ''
  )
  if (fields.length === 0) return null
  return (
    <dl className="allow-select grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11.5px] leading-[1.55]">
      {fields.map(([key, value]) => {
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        return (
          <div key={key} className="contents">
            <dt className="text-faint">{key}</dt>
            <dd className="m-0 max-h-[120px] overflow-auto whitespace-pre-wrap break-words text-text-3">{text}</dd>
          </div>
        )
      })}
    </dl>
  )
}

/** The command an exec-kind tool ran, when its input says so in the usual place. */
function commandOf(input: unknown): string | null {
  if (typeof input === 'string') return input
  if (input && typeof input === 'object') {
    const cmd = (input as Record<string, unknown>).command
    if (typeof cmd === 'string') return cmd
    if (Array.isArray(cmd) && cmd.every((c) => typeof c === 'string')) return cmd.join(' ')
  }
  return null
}

/** What an opened tool row shows. Also used by the permission card, which asks about the same call. */
export function ToolDetail({ item, tabId }: { item: ToolItem; tabId: string }): JSX.Element {
  const diff = useMemo(() => (item.edit ? editToFileDiff(item.edit) : null), [item.edit])
  const command = item.toolKind === 'exec' ? commandOf(item.input) : null
  const output = item.output
  const failed = item.status === 'error' || output?.isError

  return (
    <div className="flex flex-col gap-1.5">
      {diff && item.edit ? (
        <div className="overflow-hidden rounded-[7px] border border-line-2 bg-bg">
          <div className="flex items-center gap-2 border-b border-line-2 px-2.5 py-1">
            <button
              type="button"
              onClick={() => void openFileRef(tabId, { path: item.edit!.path })}
              title={`Open ${item.edit.path}`}
              className={`min-w-0 truncate rounded font-mono text-[11px] text-text-3 hover:text-accent ${FOCUS}`}
            >
              {worktreePathFor(tabId, item.edit.path) ?? item.edit.path}
            </button>
            {item.edit.created && <span className="text-[10.5px] font-semibold text-green-2">new file</span>}
          </div>
          <div className="allow-select max-h-[420px] overflow-auto py-1">
            <DiffView diff={diff} path={item.edit.path} />
          </div>
        </div>
      ) : command !== null ? (
        <pre className="allow-select m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-[7px] border border-line-2 bg-bg px-2.5 py-1.5 font-mono text-[11.5px] leading-[1.55] text-text">
          {command}
        </pre>
      ) : (
        <InputFields input={item.input} />
      )}
      {command !== null && <InputFields input={item.input} skip={['command', 'description']} />}
      {/* An edit that went through has said everything in its diff; "file updated" adds nothing. */}
      {output?.text &&
        (diff && !failed ? null : item.toolKind === 'task' ? (
          <ChatMarkdown markdown={output.text} tabId={tabId} />
        ) : (
          <OutputText text={output.text} isError={failed} />
        ))}
      {output?.images && output.images.length > 0 && <ImageStrip images={output.images} size={72} />}
      {!output && item.status === 'denied' && <p className="m-0 text-[11.5px] text-amber-2">Not run: permission was denied.</p>}
    </div>
  )
}

function StatusMark({ status }: { status: ToolItem['status'] }): JSX.Element | null {
  if (status === 'running') return <Spinner className="text-[10px] text-working" />
  if (status === 'pending') return <span className="text-[10.5px] text-faint">waiting</span>
  if (status === 'error') return <span className="text-[10.5px] font-semibold text-red-2">failed</span>
  if (status === 'denied') return <span className="text-[10.5px] font-semibold text-amber-2">denied</span>
  return null
}

/**
 * A row's hover wash reaches a little past the column's left edge, which puts
 * its glyph (13px in an 18px box) flush with the prose above and below it.
 */
const ROW_BASE = `group -ml-[6px] flex min-h-[24px] w-fit max-w-[calc(100%+6px)] items-center gap-2 rounded-[6px] pl-1 pr-1.5 text-left transition-opacity hover:bg-hover ${FOCUS}`
/**
 * Settled steps recede so the prose carries the reply: faded as a whole (so
 * error and diff colours fade with them), back to full on hover, focus or open.
 * A step still running stays at full strength.
 */
const rowClass = (live = false): string =>
  live ? ROW_BASE : `${ROW_BASE} opacity-55 hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100`
const ROW = rowClass()
/** What a row opens to hangs off a hairline under its glyph, level with its label. */
const OPENED = 'ml-[6.5px] border-l border-line-strong pb-1 pl-[17px] pt-0.5'
const NODE = 'flex size-[18px] flex-none items-center justify-center'

function Caret({ open }: { open: boolean }): JSX.Element {
  return (
    <ChevronRight
      size={12}
      strokeWidth={1.75}
      className={`flex-none text-faint transition-transform group-hover:text-text-3 ${open ? 'rotate-90' : ''}`}
    />
  )
}

export const ToolCard = memo(function ToolCard({
  item,
  nested,
  tabId,
  renderBlock
}: {
  item: ToolItem
  /** What ran under this call (a subagent's own steps). */
  nested: readonly Block[]
  tabId: string
  renderBlock: (block: Block) => ReactNode
}): JSX.Element {
  const forced = useContext(ForcedOpenContext).has(item.id)
  // A subagent is worth watching while it runs; everything else opens on request.
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = forced || (chosen ?? (item.toolKind === 'task' && item.status === 'running'))
  const Icon = KIND_ICON[item.toolKind] ?? Wrench
  const { server, name } = toolLabel(item.tool)
  const stat = useMemo(() => (item.edit ? editStat(item.edit) : null), [item.edit])
  // A delegate call that started an agent says so, by handle: that is the
  // line a parent's transcript is scanned for, and `orbital / delegate` is not.
  const delegated = useMemo(() => delegatedTo(item), [item])
  const tint =
    item.status === 'error'
      ? 'text-red-2'
      : item.status === 'denied'
        ? 'text-amber-2'
        : item.status === 'running'
          ? 'text-working'
          : 'text-muted'

  return (
    <div data-item-id={item.id}>
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)}
        className={rowClass(item.status === 'running' || item.status === 'pending')}
      >
        <span className={`${NODE} ${tint}`}>
          <Icon size={13} strokeWidth={1.5} />
        </span>
        {delegated ? (
          <>
            <span className="flex-none text-[12px] font-medium text-text-3">
              Delegated to <span className="font-mono text-[11.5px] font-semibold">{delegated.handle}</span>
            </span>
            <span className="min-w-0 truncate font-mono text-[11.5px] text-muted group-hover:text-text-3">{delegated.worktree}</span>
          </>
        ) : (
          <>
            <span className="flex-none text-[12px] font-medium text-text-3">
              {server && <span className="font-normal text-faint">{server} / </span>}
              {name}
            </span>
            <span className="min-w-0 truncate font-mono text-[11.5px] text-muted group-hover:text-text-3">{item.title}</span>
          </>
        )}
        {nested.length > 0 && !open && (
          <span className="flex-none font-mono text-[10.5px] text-faint">
            {nested.length} {nested.length === 1 ? 'step' : 'steps'}
          </span>
        )}
        {stat && (stat.additions > 0 || stat.deletions > 0) && (
          <span className="flex-none font-mono text-[10.5px]">
            <span className="text-diff-add">+{stat.additions}</span> <span className="text-diff-del">−{stat.deletions}</span>
          </span>
        )}
        <StatusMark status={item.status} />
        <Caret open={open} />
      </button>
      {open && (
        <div className={`mb-1 ${OPENED}`}>
          {nested.length > 0 && <div className="mb-1.5 flex flex-col gap-2">{nested.map(renderBlock)}</div>}
          <ToolDetail item={item} tabId={tabId} />
        </div>
      )}
    </div>
  )
})

export const ThinkingRow = memo(function ThinkingRow({ item }: { item: ThinkingItem }): JSX.Element {
  const forced = useContext(ForcedOpenContext).has(item.id)
  const [chosen, setChosen] = useState(false)
  const open = forced || chosen
  const preview = useMemo(() => item.text.trim().split('\n').pop()?.slice(0, 200) ?? '', [item.text])
  return (
    <div data-item-id={item.id}>
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className={rowClass(!item.final)}>
        <span className={`${NODE} ${item.final ? 'text-faint' : 'text-working'}`}>
          <Brain size={13} strokeWidth={1.5} />
        </span>
        <span className={`flex-none text-[12px] font-medium ${item.final ? 'text-muted group-hover:text-text-3' : 'text-text-3'}`}>
          {item.final ? 'Thought' : 'Thinking'}
        </span>
        {/* While it streams, the newest line shows what the agent is on; settled, the row says only that it thought. */}
        {!open && !item.final && preview && <span className="min-w-0 truncate text-[11.5px] italic text-faint">{preview}</span>}
        {!item.final && <Spinner className="text-[10px] text-working" />}
        <Caret open={open} />
      </button>
      {open && (
        <div className={`allow-select mb-1 whitespace-pre-wrap break-words text-[12px] leading-[1.6] text-muted ${OPENED}`}>
          {item.text}
        </div>
      )}
    </div>
  )
})

const NO_BLOCKS: readonly Block[] = []

/** Tool calls in one run before the run folds to a summary line. */
const FOLD_AFTER = 12

/**
 * One stretch of work. `settled` means nothing more will be added to it (prose
 * followed it, or the turn is over): only then does a long run fold, since
 * folding the run you are watching would hide the thing you are watching.
 */
export const WorkLedger = memo(function WorkLedger({
  entries,
  settled,
  tabId,
  renderBlock
}: {
  entries: WorkEntry[]
  settled: boolean
  tabId: string
  renderBlock: (block: Block) => ReactNode
}): JSX.Element {
  const forcedIds = useContext(ForcedOpenContext)
  const summary = useMemo(() => summarizeWork(entries), [entries])
  const foldable = settled && summary.total > FOLD_AFTER
  const [expanded, setExpanded] = useState(false)
  const forced = foldable && forcedIds.size > 0 && entries.some((e) => forcedIds.has(e.item.id))
  const folded = foldable && !expanded && !forced

  return (
    <div>
      {foldable && (
        <button type="button" aria-expanded={!folded} onClick={() => setExpanded(folded)} className={ROW}>
          <span className={`${NODE} text-muted`}>
            <Wrench size={13} strokeWidth={1.5} />
          </span>
          <span className="flex-none text-[12px] font-medium text-text-3">{summary.total} steps</span>
          <span className="min-w-0 truncate text-[11.5px] text-muted">{summary.parts.join(', ')}</span>
          {summary.failed > 0 && <span className="flex-none text-[10.5px] font-semibold text-red-2">{summary.failed} failed</span>}
          <Caret open={!folded} />
        </button>
      )}
      {!folded &&
        entries.map((entry) =>
          entry.item.kind === 'tool' ? (
            <ToolCard key={entry.item.id} item={entry.item} nested={entry.children ?? NO_BLOCKS} tabId={tabId} renderBlock={renderBlock} />
          ) : (
            <ThinkingRow key={entry.item.id} item={entry.item} />
          )
        )}
    </div>
  )
})
