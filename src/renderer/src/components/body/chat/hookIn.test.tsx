import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ChatViewSwitch } from '@shared/chat'
import type { Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'

/**
 * Where the chat view meets the rest of the pane area: which component an
 * agent tab gets, the view glyph on its chip, and the palette's switch command.
 */

vi.mock('../TerminalTab', () => ({
  default: ({ tab, active }: { tab: { id: string }; active: boolean }) => <div data-testid={`term-${tab.id}`} data-active={String(active)} />
}))
vi.mock('./ChatView', () => ({
  default: ({ tab, active }: { tab: { id: string }; active: boolean }) => <div data-testid={`chat-${tab.id}`} data-active={String(active)} />
}))
vi.mock('../EditorTab', () => ({ default: () => null }))
vi.mock('../BrowserTab', () => ({ default: () => null }))
vi.mock('../SearchTab', () => ({ default: () => null }))

import PaneGroup from '../PaneGroup'
import { buildCommands } from '../../palette/commands'
import { agentViewOf, useViewSwitch } from './viewSwitch'

const agentTab = (id: string, view?: 'chat' | 'terminal'): Tab => ({
  id,
  worktreeId: 'w1',
  paneId: 'pane1',
  type: 'agent',
  status: 'idle',
  position: 0,
  config: { agentId: 'claude', ...(view ? { view } : {}) }
})

function seed(tabs: Tab[], activeTabId: string): void {
  const worktree = {
    id: 'w1',
    repoId: 'r1',
    kind: 'root',
    name: 'main',
    path: '/tmp/w1',
    branch: 'main',
    status: 'idle',
    layout: null,
    panes: [{ id: 'pane1', worktreeId: 'w1', activeTabId, tabs }]
  } as unknown as Worktree
  useStore.setState({
    repos: [{ id: 'r1' }],
    worktrees: [worktree],
    activeRepoId: 'r1',
    activeWorktreeId: 'w1',
    devServers: {},
    settings: null
  } as unknown as Parameters<typeof useStore.setState>[0])
}

let result: ChatViewSwitch
const chatSetView = vi.fn(async () => result)

beforeEach(() => {
  result = { ok: true }
  chatSetView.mockClear()
  useViewSwitch.setState({ prompt: null, switching: null })
  vi.stubGlobal('orbital', { chatSetView, setActiveTab: vi.fn(async () => undefined), terminalAlive: vi.fn(async () => false) })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('agent tabs in the pane', () => {
  it('reads a tab with no view as a terminal', () => {
    expect(agentViewOf(agentTab('a'))).toBe('terminal')
    expect(agentViewOf(agentTab('a', 'chat'))).toBe('chat')
  })

  it('gives a chat-view tab the chat, a terminal-view tab the terminal, and keeps both mounted', () => {
    seed([agentTab('C1', 'chat'), agentTab('T1', 'terminal'), agentTab('OLD')], 'C1')
    render(<PaneGroup />)
    expect(screen.getByTestId('chat-C1').getAttribute('data-active')).toBe('true')
    expect(screen.queryByTestId('term-C1')).toBeNull()
    // Hidden, not unmounted: a reply keeps streaming into a chat that is not showing.
    const term = screen.getByTestId('term-T1')
    expect(term.getAttribute('data-active')).toBe('false')
    expect(term.parentElement?.className).toContain('hidden')
    expect(screen.getByTestId('term-OLD')).toBeTruthy()
    expect(screen.queryByTestId('chat-OLD')).toBeNull()
  })

  it('switches view from the glyph on the tab chip', async () => {
    seed([agentTab('C1', 'chat'), agentTab('T1', 'terminal')], 'C1')
    render(<PaneGroup />)
    fireEvent.click(screen.getByRole('button', { name: 'Chat view. Switch to terminal view' }))
    expect(chatSetView).toHaveBeenCalledWith('C1', 'terminal', false)
    fireEvent.click(screen.getByRole('button', { name: 'Terminal view. Switch to chat view' }))
    await waitFor(() => expect(chatSetView).toHaveBeenCalledWith('T1', 'chat', false))
  })

  it('asks before interrupting, in the pane, when the agent is mid-turn', async () => {
    seed([agentTab('T1', 'terminal')], 'T1')
    render(<PaneGroup />)
    result = { ok: false, reason: 'busy' }
    fireEvent.click(screen.getByRole('button', { name: 'Terminal view. Switch to chat view' }))
    const prompt = await screen.findByRole('alertdialog')
    expect(prompt.textContent).toContain('Interrupt it and switch to chat?')
    result = { ok: true }
    fireEvent.click(screen.getByRole('button', { name: 'Interrupt and switch' }))
    expect(chatSetView).toHaveBeenLastCalledWith('T1', 'chat', true)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })
})

describe('the palette', () => {
  const command = (): ReturnType<typeof buildCommands>[number] | undefined =>
    buildCommands({ setQuery: () => {} }).find((c) => c.id === 'tab.agentView')

  it('offers the active agent tab’s other view, and nothing for other tabs', async () => {
    seed([agentTab('C1', 'chat')], 'C1')
    expect(command()?.label).toBe('Switch to Terminal View')
    command()?.run()
    expect(chatSetView).toHaveBeenCalledWith('C1', 'terminal', false)

    seed([agentTab('T1')], 'T1')
    expect(command()?.label).toBe('Switch to Chat View')

    seed([{ ...agentTab('S1'), type: 'terminal' }], 'S1')
    expect(command()).toBeUndefined()
  })
})
