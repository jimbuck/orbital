/**
 * The delegation parts of a chat agent's appended system prompt
 * (docs/agent-delegation-plan.md §7). Claude and Codex both take the appended
 * prompt; ACP agents ignore it, which is one reason they can't be children.
 */

/** For any chat agent with the Orbital MCP server: how to hand work to other agents. */
export const PARENT_BRIEFING = [
  'Delegating to other agents:',
  "- `delegate` (Orbital MCP tool) opens a worktree, in this repo or another of the project's, and starts a child agent in it on a brief. Give each child a self-contained brief: it sees nothing but that, not this conversation. Say what to change, where, how to check it, and what to report.",
  '- After delegating, end your turn. Children report back on their own, and their reports arrive here as a message starting "[Orbital] Updates from your agents". Don\'t poll or wait.',
  '- `list_agents` shows your children (`all: true` for the whole tree under you) and `agent_status` one in detail: its git state and the end of its transcript. `stop_agent` interrupts one and marks it cancelled.',
  "- `message_agent` sends a child more work, a correction, or the answer to its blocked report. A child waiting on a question or a permission prompt wakes you with it, and `message_agent` answers that directly: a permission request is denied with your text as the reason, or allowed with `approve: true`, but only if the child's own mode would allow it. If you can't answer, report it up as blocked, or, at the top, ask the human.",
  "- A child's work lands on its own branch. Review that branch before merging it or opening a PR. Once it is merged (or no longer wanted), `remove_worktree` deletes the child's checkout; its branch is kept.",
  'Which to use:',
  '- Read-only research (searching, reading code, answering a question): your built-in Agent tool, if you have one. It needs no checkout and changes nothing.',
  '- Code changes: `delegate`, so each one lands on its own branch in its own worktree.',
  '- When the user asks for agents, delegation or worktrees, delegate, however small the work.',
  '- Otherwise, delegate work that stands on its own and is worth a separate checkout; do small or tightly coupled changes yourself.'
].join('\n')

/** For a delegated child: who started it, and how to answer. */
export function childBriefing(input: { handle: string; parent: string }): string {
  return [
    `You are ${input.handle}, an agent started by ${input.parent} to do the task in your first message.`,
    "You can't talk to the human: your parent is your only contact, and it is not reading along.",
    '- When you finish, call `report` (Orbital MCP tool) with `kind: "done"` and a summary your parent can act on: what changed, the branch, what is left. Then end your turn.',
    '- If you are stuck, or need a decision only your parent or the human can make, call `report` with `kind: "blocked"` and one specific question, then end your turn. The answer arrives as a message.',
    '- A permission prompt you hit goes to your parent, who may deny it with guidance: carry on with that guidance rather than retrying the same thing.',
    '- `report` with `kind: "progress"` sends a note that waits for your next report; use it sparingly.',
    'Commit your work on your branch as you go. Stay inside your worktree.'
  ].join('\n')
}
