import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => 'C:/nowhere' } }))
vi.mock('../../logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('./setup', () => ({ isolatedClaudeCall: vi.fn() }))

import { noteTabPrompt, noteTabPrompts, setTabNamerDeps, tabNameFrom, tabNamingPrompt, UNCLEAR } from './tab-names'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('tabNameFrom', () => {
  it('cleans the reply, and reads UNCLEAR as no name yet', () => {
    expect(tabNameFrom('"Dark theme tokens."')).toBe('Dark theme tokens')
    expect(tabNameFrom('Tab name: Flaky login test')).toBe('Flaky login test')
    expect(tabNameFrom(UNCLEAR)).toBeNull()
    expect(tabNameFrom('unclear.')).toBeNull()
    expect(tabNameFrom('  ')).toBeNull()
    expect(tabNameFrom('x'.repeat(100))).toHaveLength(40)
  })
})

describe('tabNamingPrompt', () => {
  it('numbers the prompts and cuts long ones short', () => {
    const text = tabNamingPrompt(['Fix the build', 'y'.repeat(2000)])
    expect(text).toContain('1. Fix the build')
    expect(text).toContain(`2. ${'y'.repeat(600)}…`)
  })
})

describe('naming a tab', () => {
  let tab: { agentId: string; title?: string; autoTitle?: string } | null
  let call: ReturnType<typeof vi.fn>
  let setAutoTitle: ReturnType<typeof vi.fn>

  beforeEach(() => {
    tab = { agentId: 'claude' }
    call = vi.fn(async () => 'Dark theme tokens')
    setAutoTitle = vi.fn((_id: string, title: string) => {
      if (tab) tab.autoTitle = title
    })
    setTabNamerDeps({ tab: () => tab, call, setAutoTitle })
  })
  afterEach(() => setTabNamerDeps(null))

  it('names the tab from its first prompt, once', async () => {
    noteTabPrompts('t1', ['Add a dark theme with tokens'])
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0][0]).toBe('claude')
    expect(call.mock.calls[0][2]).toContain('1. Add a dark theme with tokens')
    expect(setAutoTitle).toHaveBeenCalledWith('t1', 'Dark theme tokens')
    noteTabPrompts('t1', ['Add a dark theme with tokens', 'and a toggle'])
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('waits for the next prompt when the first says too little', async () => {
    call.mockResolvedValueOnce(UNCLEAR)
    noteTabPrompts('t1', ['hi'])
    await flush()
    expect(setAutoTitle).not.toHaveBeenCalled()
    // The same prompts again (an item updated in place): not asked again.
    noteTabPrompts('t1', ['hi'])
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    noteTabPrompts('t1', ['hi', 'Fix the flaky login test'])
    await flush()
    expect(call).toHaveBeenCalledTimes(2)
    expect(call.mock.calls[1][2]).toContain('2. Fix the flaky login test')
    expect(setAutoTitle).toHaveBeenCalledWith('t1', 'Dark theme tokens')
  })

  it('leaves slash commands out, and asks nothing with only commands', async () => {
    noteTabPrompts('t1', ['/clear'])
    await flush()
    expect(call).not.toHaveBeenCalled()
    noteTabPrompts('t1', ['/clear', 'Refactor the updater'])
    await flush()
    expect(call.mock.calls[0][2]).not.toContain('/clear')
  })

  it('never names a tab the human renamed, even mid-call', async () => {
    tab = { agentId: 'claude', title: 'Mine' }
    noteTabPrompts('t1', ['Add a dark theme'])
    await flush()
    expect(call).not.toHaveBeenCalled()

    tab = { agentId: 'claude' }
    let reply!: (s: string) => void
    call.mockImplementationOnce(() => new Promise<string>((r) => (reply = r)))
    noteTabPrompts('t2', ['Add a dark theme'])
    await flush()
    tab.title = 'Renamed meanwhile'
    reply('Dark theme')
    await flush()
    expect(setAutoTitle).not.toHaveBeenCalled()
  })

  it('skips tabs that are not Claude tabs', async () => {
    tab = null
    noteTabPrompts('t1', ['Add a dark theme'])
    await flush()
    expect(call).not.toHaveBeenCalled()
  })

  it('gives up on a tab whose call failed', async () => {
    call.mockRejectedValueOnce(new Error('rate limited'))
    noteTabPrompts('t1', ['Add a dark theme'])
    await flush()
    noteTabPrompts('t1', ['Add a dark theme', 'and a toggle'])
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    expect(setAutoTitle).not.toHaveBeenCalled()
  })

  it('collects a terminal tab prompts one hook at a time', async () => {
    call.mockResolvedValueOnce(UNCLEAR)
    noteTabPrompt('t1', 'continue')
    await flush()
    noteTabPrompt('t1', 'Port the release workflow to pnpm')
    await flush()
    expect(call).toHaveBeenCalledTimes(2)
    expect(call.mock.calls[1][2]).toContain('1. continue')
    expect(call.mock.calls[1][2]).toContain('2. Port the release workflow to pnpm')
    noteTabPrompt('t1', undefined)
    expect(call).toHaveBeenCalledTimes(2)
  })
})
