import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => 'C:/nowhere' } }))
vi.mock('../../logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('./setup', () => ({ isolatedClaudeCall: vi.fn() }))

import { cleanTitle, namingPrompt, onSessionNamed, requestSessionName, sessionName, setNamerDepsForTests } from './session-names'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('cleanTitle', () => {
  it('keeps the first line, without quotes, a label or a closing period', () => {
    expect(cleanTitle('"Fix the flaky login test."\n\nmore')).toBe('Fix the flaky login test')
    expect(cleanTitle('Title: Dark theme tokens')).toBe('Dark theme tokens')
    expect(cleanTitle('  \n ')).toBeNull()
    expect(cleanTitle('x'.repeat(200))).toHaveLength(80)
  })
})

describe('namingPrompt', () => {
  it('numbers the prompts and cuts long ones short', () => {
    const text = namingPrompt(['Fix the build', 'y'.repeat(2000)])
    expect(text).toContain('1. Fix the build')
    expect(text).toContain(`2. ${'y'.repeat(700)}…`)
    expect(text.endsWith('Title:')).toBe(true)
  })
})

describe('requestSessionName', () => {
  let saved: Record<string, unknown>
  let call: ReturnType<typeof vi.fn>
  let named: { key: string; title: string }[]
  let off: () => void

  beforeEach(() => {
    saved = {}
    named = []
    call = vi.fn(async () => 'Dark theme tokens')
    setNamerDepsForTests({ call, load: () => ({}), save: (n) => (saved = { ...n }) })
    off = onSessionNamed((e) => named.push(e))
  })
  afterEach(() => {
    off()
    setNamerDepsForTests(null)
  })

  it('asks Sonnet once, keeps the name, and says so', async () => {
    requestSessionName({ id: 's1', key: 'claude:c:s1', agentId: 'c', prompts: ['Add a dark theme', 'with tokens'] })
    requestSessionName({ id: 's1', key: 'claude:c:s1', agentId: 'c', prompts: ['Add a dark theme', 'with tokens'] })
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0][0]).toBe('c')
    expect(sessionName('s1')).toBe('Dark theme tokens')
    expect(saved).toEqual({ s1: { title: 'Dark theme tokens', prompts: 2 } })
    expect(named).toEqual([{ key: 'claude:c:s1', title: 'Dark theme tokens' }])
    // Named already, and no more to go on: not asked again.
    requestSessionName({ id: 's1', key: 'claude:c:s1', agentId: 'c', prompts: ['Add a dark theme', 'with tokens', 'and a toggle'] })
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('names again once a session has twice the prompts', async () => {
    requestSessionName({ id: 's1', key: 'k', agentId: 'c', prompts: ['hi'] })
    await flush()
    call.mockResolvedValueOnce('Theme work with a toggle')
    requestSessionName({ id: 's1', key: 'k', agentId: 'c', prompts: ['hi', 'Add a dark theme'] })
    await flush()
    expect(sessionName('s1')).toBe('Theme work with a toggle')
  })

  it('does nothing without a real prompt, and gives up on one that failed until restart', async () => {
    requestSessionName({ id: 's2', key: 'k', agentId: 'c', prompts: [] })
    call.mockRejectedValueOnce(new Error('rate limited'))
    requestSessionName({ id: 's3', key: 'k', agentId: 'c', prompts: ['Fix it'] })
    await flush()
    requestSessionName({ id: 's3', key: 'k', agentId: 'c', prompts: ['Fix it'] })
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    expect(sessionName('s3')).toBeUndefined()
    expect(named).toEqual([])
  })

  it('runs two at a time', async () => {
    const waiting: (() => void)[] = []
    call.mockImplementation(() => new Promise<string>((resolve) => waiting.push(() => resolve('A title'))))
    for (const id of ['a', 'b', 'c']) requestSessionName({ id, key: id, agentId: 'c', prompts: ['p'] })
    await flush()
    expect(call).toHaveBeenCalledTimes(2)
    waiting[0]()
    await flush()
    expect(call).toHaveBeenCalledTimes(3)
  })
})
