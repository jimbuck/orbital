import type { Task } from './types'

/**
 * An agent to start in a Worktree as soon as it exists, so one request (a
 * task's play button, `orbital worktree new --agent`, `orbital task start
 * --agent`) both opens the checkout and puts an agent to work in it.
 */
export interface AgentStart {
  /** A configured profile: its id, its name (case-insensitive) or a provider id. The repo's default when absent. */
  agent?: string
  /** What the agent starts on. Absent or blank, it opens on an empty prompt. */
  prompt?: string
}

/**
 * The prompt an agent started from a task opens with: the task itself, and
 * how to hand it back. The Worktree is already linked and the task already in
 * progress by the time the agent reads this, so it is told so rather than told
 * to do it. Shared so the New Worktree form can show (and let the user edit)
 * exactly what the CLI would send.
 */
export function taskAgentPrompt(task: Pick<Task, 'seq' | 'title' | 'description'>): string {
  const description = task.description.trim()
  return [
    `Work on task #${task.seq}: ${task.title.trim()}`,
    ...(description ? ['', description] : []),
    '',
    `This worktree was opened for task #${task.seq} and the task is already in progress. ` +
      `When the work is finished, move it on with \`orbital task update ${task.seq} --status ready-for-review\`.`
  ].join('\n')
}
