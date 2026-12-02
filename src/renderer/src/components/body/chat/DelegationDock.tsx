import { memo, useMemo, useState, type JSX } from 'react'
import { Bot, ChevronRight, CornerDownRight, GitMerge } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { DelegationView, MergedChildWorktree, Tab } from '@shared/types'
import { useStore } from '@renderer/store'
import {
  agentDot,
  agentRefOf,
  firstLine,
  handleOf,
  isOpenOutcome,
  jumpToTab,
  outcomeLabel,
  placeOfTab,
  subtreeOf,
  type AgentNode,
  type AgentRef
} from '@renderer/lib/delegation'
import { Spinner, StatusDot } from '@renderer/lib/status'
import { ChatMarkdown } from './ChatMarkdown'
import { BTN_DANGER, BTN_QUIET, FOCUS, ICON_BTN } from './ui'

/**
 * Where an agent stands among the agents around it, in two strips under the
 * chat header (docs/agent-delegation-plan.md §8):
 *
 *  - a child says who started it, with the way back and the brief it was given;
 *  - an agent with agents under it lists them, live: the Subagents card.
 *
 * They sit above the transcript, not above the composer. The dock down there
 * is for what is waiting on the human (a request, a setup problem), and it
 * grows; the tree is something to glance at, and up here it is in the same
 * place however long the conversation gets. An agent with neither a parent
 * nor children gets nothing at all.
 */

const STRIP = 'flex-none border-b border-line bg-pane'
const LINK = `min-w-0 truncate rounded font-semibold text-text-2 hover:text-accent hover:underline ${FOCUS}`
const OUTCOME_TONE: Record<string, string> = {
  done: 'text-green-2',
  blocked: 'text-amber-2',
  failed: 'text-red-2',
  stopped: 'text-dim',
  orphaned: 'text-dim'
}

function Caret({ open }: { open: boolean }): JSX.Element {
  return <ChevronRight size={12} strokeWidth={1.75} className={`flex-none text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
}

/** How an agent stands in a word, and the tint that word takes. Null when its dot has said it all. */
function standing(agent: DelegationView): { label: string; cls: string } | null {
  // Waiting on someone outranks how the delegation is recorded: it is the one state that asks for a person.
  if (agent.childStatus === 'needs_attention') return { label: 'needs you', cls: 'text-amber-2' }
  const label = outcomeLabel(agent.outcome)
  return label ? { label, cls: OUTCOME_TONE[label] ?? 'text-dim' } : null
}

/* ---- Started by ----------------------------------------------------------- */

function AgentLink({ agent }: { agent: AgentRef }): JSX.Element {
  return (
    <button type="button" onClick={() => jumpToTab(agent.tabId!)} title={`Go to ${agent.label}`} className={LINK}>
      {agent.label}
    </button>
  )
}

/** A child's line: its own handle, who started it (and the way there), and its brief on request. */
function StartedBy({ tab }: { tab: Tab }): JSX.Element {
  const link = tab.config.delegation!
  // Absent once the tree's root is closed: the line still says who started it, from the tab's own record.
  const own = useStore((s) => s.delegations.agents.find((a) => a.id === link.id) ?? null)
  const parent = useStore(useShallow((s) => agentRefOf(s, link.parentTabId)))
  // Orphaned children are handed to the nearest agent above them that is still open.
  const heirId = own?.parentTabId && own.parentTabId !== link.parentTabId ? own.parentTabId : null
  const heir = useStore(useShallow((s) => agentRefOf(s, heirId)))
  const [open, setOpen] = useState(false)
  const state = own ? standing(own) : null

  return (
    <section aria-label="Started by another agent" className={STRIP}>
      <div className="flex h-7 items-center gap-1.5 pl-3 pr-1.5 text-[11.5px]">
        <CornerDownRight size={12} strokeWidth={1.75} className="flex-none text-faint" />
        {own && <span className="flex-none font-mono text-[11px] font-semibold text-text-2">{handleOf(own.seq)}</span>}
        <span className="flex-none text-muted">Started by</span>
        {parent.tabId ? <AgentLink agent={parent} /> : <span className="min-w-0 truncate text-muted">an agent that has since closed</span>}
        {heir.tabId && (
          <>
            <span className="flex-none text-muted">· reports to</span>
            <AgentLink agent={heir} />
          </>
        )}
        {state && <span className={`flex-none text-[10.5px] font-semibold ${state.cls}`}>{state.label}</span>}
        <div className="min-w-0 flex-1" />
        {own?.brief && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={`flex h-6 flex-none items-center gap-1 rounded-[6px] px-1.5 font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
          >
            Brief
            <Caret open={open} />
          </button>
        )}
      </div>
      {open && own && (
        <div className="max-h-[min(40vh,280px)] overflow-y-auto border-t border-line px-3 py-2">
          <ChatMarkdown markdown={own.brief} tabId={tab.id} />
        </div>
      )}
    </section>
  )
}

/* ---- Subagents ------------------------------------------------------------ */

/** One agent of the tree. The row goes to its tab; the caret opens what it last said and what it was asked. */
const AgentRow = memo(function AgentRow({ node, tabId }: { node: AgentNode; tabId: string }): JSX.Element {
  const { agent, level } = node
  const where = useStore(
    useShallow((s) => {
      const place = placeOfTab(s.worktrees, s.repos, agent.childTabId)
      return place ? { worktree: place.worktree.name, repo: place.repo, branch: place.worktree.branch } : NOWHERE
    })
  )
  const [open, setOpen] = useState(false)
  const handle = handleOf(agent.seq)
  const state = standing(agent)
  const report = agent.lastReport?.text ?? agent.result ?? ''
  const line = firstLine(report)
  const closed = where.worktree === null
  const detail = [where.repo, where.branch].filter(Boolean).join(' · ')

  return (
    <li>
      <div className="flex min-h-[26px] items-center gap-0.5 pl-2 pr-1.5" style={{ paddingLeft: 8 + level * 16 }}>
        <button
          type="button"
          disabled={closed}
          onClick={() => agent.childTabId && jumpToTab(agent.childTabId)}
          title={closed ? `${handle}: its tab is closed` : report ? `Go to ${handle} in ${where.worktree}\n\n${report}` : `Go to ${handle} in ${where.worktree}`}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1 py-[3px] text-left enabled:hover:bg-hover disabled:cursor-default ${FOCUS}`}
        >
          {level > 0 && <CornerDownRight size={11} strokeWidth={1.5} className="-mr-0.5 flex-none text-faint" aria-hidden />}
          <span className={`flex w-[11px] flex-none items-center justify-center ${closed ? 'opacity-50' : ''}`}>
            <StatusDot status={agentDot(agent)} />
          </span>
          <span className="flex-none font-mono text-[11px] font-semibold text-text-2">{handle}</span>
          {closed ? (
            <span className="flex-none text-[12px] text-faint">tab closed</span>
          ) : (
            <>
              <span className="max-w-[45%] flex-none truncate text-[12px] font-semibold text-text-2">{where.worktree}</span>
              {detail && <span className="hidden min-w-0 max-w-[30%] flex-none truncate font-mono text-[10.5px] text-faint @[520px]:inline">{detail}</span>}
            </>
          )}
          {state && <span className={`flex-none text-[10.5px] font-semibold ${state.cls}`}>{state.label}</span>}
          {/* Until it reports, the row says what it was asked, more quietly. */}
          <span className={`min-w-0 flex-1 truncate text-[11.5px] ${line ? 'text-muted' : 'text-faint'}`}>{line || firstLine(agent.brief)}</span>
        </button>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} ${handle}'s report and brief`}
          title={open ? 'Hide report and brief' : 'Show report and brief'}
          onClick={() => setOpen((v) => !v)}
          className={ICON_BTN}
        >
          <Caret open={open} />
        </button>
      </div>
      {open && (
        <div className="mb-1 mr-2 border-l border-line-strong pb-0.5 pl-3" style={{ marginLeft: 8 + level * 16 + 10 }}>
          {report && (
            <>
              <div className="text-[10.5px] font-semibold text-faint">
                Last report{agent.lastReport?.auto ? ' (from its last message)' : ''}
              </div>
              <div className="mb-1.5">
                <ChatMarkdown markdown={report} tabId={tabId} />
              </div>
            </>
          )}
          <div className="text-[10.5px] font-semibold text-faint">Brief</div>
          <ChatMarkdown markdown={agent.brief} tabId={tabId} />
        </div>
      )}
    </li>
  )
})

const NOWHERE: { worktree: string | null; repo: string | null; branch: string | null } = { worktree: null, repo: null, branch: null }

/** "3 worktrees" / "1 worktree". */
const worktrees = (n: number): string => `${n} worktree${n === 1 ? '' : 's'}`

type Cleanup =
  | { phase: 'closed' }
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | {
      phase: 'list'
      items: MergedChildWorktree[]
      picked: ReadonlySet<string>
      busy: boolean
      /** How many have gone so far. */
      removed: number
      /** Why each one that stayed, stayed. */
      errors: Record<string, string>
    }

/**
 * The offer to remove a tree's child worktrees whose branches are merged
 * (plan §9). Main works out which those are with git, so it is asked when the
 * human asks, never per render, and asked again per worktree before removing.
 */
function CleanupPanel({ rootTabId, state, setState }: { rootTabId: string; state: Cleanup; setState: (s: Cleanup) => void }): JSX.Element | null {
  if (state.phase === 'closed') return null
  const close = (): void => setState({ phase: 'closed' })
  const shell = 'border-t border-line px-3 py-2 text-[11.5px] leading-[1.5]'

  if (state.phase === 'loading') {
    return (
      <div role="status" className={`${shell} flex items-center gap-2 text-muted`}>
        <Spinner className="text-[10px] text-working" />
        Checking which branches are merged
      </div>
    )
  }
  if (state.phase === 'error') {
    return (
      <div className={shell}>
        <p role="alert" className="allow-select m-0 text-red-2">
          {state.message}
        </p>
        <div className="mt-2">
          <button type="button" onClick={close} className={BTN_QUIET}>
            Close
          </button>
        </div>
      </div>
    )
  }

  const { items, picked, busy, removed, errors } = state
  const remove = (): void => {
    const ids = items.filter((w) => picked.has(w.worktreeId)).map((w) => w.worktreeId)
    if (ids.length === 0) return
    setState({ ...state, busy: true })
    window.orbital.removeDelegationWorktrees(rootTabId, ids).then(
      (result) => {
        const gone = new Set(result.removed)
        const failed = Object.fromEntries(result.failed.map((f) => [f.worktreeId, f.error]))
        setState({
          phase: 'list',
          items: items.filter((w) => !gone.has(w.worktreeId)),
          // What failed stays listed with its reason, and unticked: asking again is a choice.
          picked: new Set([...picked].filter((id) => !gone.has(id) && !(id in failed))),
          busy: false,
          removed: removed + result.removed.length,
          errors: { ...errors, ...failed }
        })
      },
      (err: unknown) => setState({ phase: 'error', message: err instanceof Error ? err.message : String(err) })
    )
  }
  const toggle = (id: string): void => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setState({ ...state, picked: next })
  }

  return (
    <div className={shell}>
      {removed > 0 && (
        <p role="status" className="m-0 mb-1.5 text-text-3">
          Removed {worktrees(removed)}. Their branches are kept.
        </p>
      )}
      {items.length === 0 ? (
        removed === 0 && (
          <p className="m-0 text-muted">
            No merged worktrees to clean up. A worktree is listed once its agents have finished, nothing in it is uncommitted, and its branch is merged.
          </p>
        )
      ) : (
        <>
          <p className="m-0 mb-1 text-muted">
            {removed > 0 ? 'Still here:' : 'These worktrees have nothing left to lose: their branches are merged and nothing is uncommitted.'}
          </p>
          <ul className="m-0 flex max-h-[200px] list-none flex-col gap-0.5 overflow-y-auto p-0">
            {items.map((w) => (
              <li key={w.worktreeId}>
                <label className="flex min-h-[24px] cursor-pointer items-center gap-2 rounded-[6px] px-1 hover:bg-hover">
                  <input
                    type="checkbox"
                    checked={picked.has(w.worktreeId)}
                    disabled={busy}
                    onChange={() => toggle(w.worktreeId)}
                    className="size-3 flex-none accent-accent"
                  />
                  <span className="flex-none font-mono text-[11px] font-semibold text-text-2">{w.handles.join(' ')}</span>
                  <span className="min-w-0 flex-none truncate text-[12px] font-semibold text-text-2">{w.name}</span>
                  <span className="min-w-0 truncate font-mono text-[10.5px] text-faint">
                    {w.repo ? `${w.repo} · ` : ''}
                    {w.branch} → {w.mergedInto}
                  </span>
                </label>
                {errors[w.worktreeId] && (
                  <p role="alert" className="allow-select m-0 pb-1 pl-[26px] text-[11px] leading-snug text-red-2">
                    {errors[w.worktreeId]}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {items.length > 0 && (
          <button type="button" disabled={busy || picked.size === 0} onClick={remove} className={BTN_DANGER}>
            {busy && <Spinner className="text-[11px]" />}
            {busy ? 'Removing' : `Remove ${worktrees(picked.size)}`}
          </button>
        )}
        <button type="button" disabled={busy} onClick={close} className={BTN_QUIET}>
          {items.length > 0 && removed === 0 ? 'Cancel' : 'Done'}
        </button>
        {items.length > 0 && removed === 0 && <span className="text-[11px] text-faint">Branches are kept.</span>}
      </div>
    </div>
  )
}

/** The counts the folded strip shows, loudest first: what needs someone, then what is running, then what is over. */
function summarize(nodes: AgentNode[]): { label: string; cls: string }[] {
  let needs = 0
  let working = 0
  let done = 0
  let failed = 0
  for (const { agent } of nodes) {
    if (agent.childStatus === 'needs_attention') needs++
    else if (agent.childStatus === 'working') working++
    else if (agent.outcome === 'reported') done++
    else if (agent.outcome === 'failed') failed++
  }
  const out: { label: string; cls: string }[] = []
  if (needs) out.push({ label: `${needs} ${needs === 1 ? 'needs' : 'need'} you`, cls: 'font-semibold text-amber-2' })
  if (working) out.push({ label: `${working} working`, cls: 'text-blue' })
  if (failed) out.push({ label: `${failed} failed`, cls: 'text-red-2' })
  if (done) out.push({ label: `${done} done`, cls: 'text-muted' })
  return out
}

/** The agents under this one, as a live tree. Folds to its one-line summary. */
function Subagents({ tabId, nodes, isRoot }: { tabId: string; nodes: AgentNode[]; isRoot: boolean }): JSX.Element {
  const [open, setOpen] = useState(true)
  const [cleanup, setCleanup] = useState<Cleanup>({ phase: 'closed' })
  const summary = useMemo(() => summarize(nodes), [nodes])
  // Only a tree's root can clean up (main checks merges against its branch), and only once something has finished.
  const canCleanUp = isRoot && nodes.some(({ agent }) => !isOpenOutcome(agent.outcome))

  const startCleanup = (): void => {
    setCleanup({ phase: 'loading' })
    window.orbital.delegationMergedWorktrees(tabId).then(
      (items) =>
        setCleanup({ phase: 'list', items, picked: new Set(items.map((w) => w.worktreeId)), busy: false, removed: 0, errors: {} }),
      (err: unknown) => setCleanup({ phase: 'error', message: err instanceof Error ? err.message : String(err) })
    )
  }

  return (
    <section aria-label="Subagents" className={STRIP}>
      <div className="flex h-7 items-center gap-1 pl-2 pr-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={`flex h-6 min-w-0 items-center gap-1.5 rounded-[6px] pl-1 pr-1.5 text-[11.5px] hover:bg-hover ${FOCUS}`}
        >
          <Caret open={open} />
          <Bot size={13} strokeWidth={1.5} className="flex-none text-muted" />
          <span className="flex-none font-semibold text-text-2">Subagents</span>
          <span className="flex-none font-mono text-[10.5px] text-faint">{nodes.length}</span>
          {summary.map((part) => (
            <span key={part.label} className={`flex-none ${part.cls}`}>
              {part.label}
            </span>
          ))}
        </button>
        <div className="min-w-0 flex-1" />
        {canCleanUp && cleanup.phase === 'closed' && (
          <button
            type="button"
            onClick={startCleanup}
            title="Remove the worktrees of finished agents whose branches are merged"
            className={`flex h-6 flex-none items-center gap-1.5 rounded-[6px] px-1.5 text-[11.5px] font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
          >
            <GitMerge size={12} strokeWidth={1.5} />
            <span className="hidden @[420px]:inline">Clean up merged worktrees</span>
            <span className="sr-only @[420px]:hidden">Clean up merged worktrees</span>
          </button>
        )}
      </div>
      <CleanupPanel rootTabId={tabId} state={cleanup} setState={setCleanup} />
      {open && (
        // One scroller, for the tree and for whatever rows are open in it.
        <ul className="m-0 max-h-[min(40vh,320px)] list-none overflow-y-auto p-0 pb-1">
          {nodes.map((node) => (
            <AgentRow key={node.agent.id} node={node} tabId={tabId} />
          ))}
        </ul>
      )}
    </section>
  )
}

const NO_NODES: AgentNode[] = []

/** The tree under `tabId`, from the store; the same array while nothing in the trees changed. */
function useSubtree(tabId: string): { nodes: AgentNode[]; isRoot: boolean } {
  const agents = useStore((s) => s.delegations.agents)
  return useMemo(() => {
    if (agents.length === 0) return { nodes: NO_NODES, isRoot: false }
    return { nodes: subtreeOf(agents, tabId), isRoot: agents.some((a) => a.rootTabId === tabId) }
  }, [agents, tabId])
}

/** Both strips, for the agent tab `tab`. Nothing for an agent that neither was delegated to nor delegated. */
export function DelegationDock({ tab }: { tab: Tab }): JSX.Element | null {
  const { nodes, isRoot } = useSubtree(tab.id)
  const child = !!tab.config.delegation
  if (!child && nodes.length === 0) return null
  return (
    <>
      {child && <StartedBy tab={tab} />}
      {nodes.length > 0 && <Subagents tabId={tab.id} nodes={nodes} isRoot={isRoot} />}
    </>
  )
}
