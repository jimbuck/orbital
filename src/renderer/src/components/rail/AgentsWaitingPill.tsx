import type { JSX } from 'react'
import { Bot } from 'lucide-react'
import { useStore } from '@renderer/store'

/**
 * The agents waiting on someone in the trees this Worktree's agents started
 * (docs/agent-delegation-plan.md §5): the needs-you pill again, marked as
 * agents so it is not read as a count of Worktrees. Each of those agents
 * raises its own Worktree's beacon too; this one is on the row whose
 * conversation is the one to answer them from. Nothing while none waits.
 */
export function AgentsWaitingPill({ worktreeId }: { worktreeId: string | undefined }): JSX.Element | null {
  const count = useStore((s) => {
    const attention = s.delegations.attention
    const worktree = worktreeId ? s.worktrees.find((w) => w.id === worktreeId) : undefined
    if (!worktree) return 0
    let n = 0
    for (const pane of worktree.panes) for (const tab of pane.tabs) n += attention[tab.id] ?? 0
    return n
  })
  if (count === 0) return null
  const label = count === 1 ? '1 agent it started needs you' : `${count} agents it started need you`
  return (
    <span
      title={label}
      aria-label={label}
      data-testid="agents-waiting"
      className="inline-flex h-[17px] flex-none items-center gap-[3px] rounded-full bg-amber/15 px-[5px] font-mono text-[10px] font-bold text-amber-2"
    >
      <Bot size={10} strokeWidth={2} aria-hidden />
      {count}
    </span>
  )
}
