import { describe, expect, it } from 'vitest'
import { PARENT_BRIEFING } from './briefing'

describe('PARENT_BRIEFING', () => {
  it('sends read-only research to the built-in Agent tool and code changes to delegate', () => {
    expect(PARENT_BRIEFING).toMatch(/Read-only research[^\n]*built-in Agent tool/)
    expect(PARENT_BRIEFING).toMatch(/Code changes: `delegate`[^\n]*its own branch/)
  })

  it('always delegates when the user asks for agents, delegation or worktrees', () => {
    expect(PARENT_BRIEFING).toMatch(/When the user asks for agents, delegation or worktrees, delegate, however small the work\./)
    // "Do small work yourself" only applies when the user didn't ask.
    const lines = PARENT_BRIEFING.split('\n')
    const asked = lines.findIndex((l) => l.includes('When the user asks for agents'))
    const small = lines.findIndex((l) => l.includes('do small or tightly coupled changes yourself'))
    expect(lines[small]).toMatch(/^- Otherwise,/)
    expect(small).toBeGreaterThan(asked)
  })
})
