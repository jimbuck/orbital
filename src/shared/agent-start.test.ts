import { describe, expect, it } from 'vitest'
import { taskAgentPrompt } from './agent-start'

describe('taskAgentPrompt', () => {
  it('opens on the task and says how to hand it back', () => {
    const text = taskAgentPrompt({ seq: 12, title: ' Login flow ', description: 'Use the OAuth popup.\n' })
    expect(text).toBe(
      [
        'Work on task #12: Login flow',
        '',
        'Use the OAuth popup.',
        '',
        'This worktree was opened for task #12 and the task is already in progress. ' +
          'When the work is finished, move it on with `orbital task update 12 --status ready-for-review`.'
      ].join('\n')
    )
  })

  it('leaves out an empty description', () => {
    expect(taskAgentPrompt({ seq: 3, title: 'Fix it', description: '  ' }).split('\n')).toHaveLength(3)
  })
})
