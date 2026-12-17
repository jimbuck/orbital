import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { TurnItem } from '@shared/chat'
import type { DelegationView, Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { renderBlock } from './Blocks'
import { __resetMarkdownCache } from './markdown'
import { buildBlocks } from './rows'

/**
 * Messages nobody typed, in the transcript: the brief a child was started on,
 * a message from its parent, reports from a parent's children, and the line a
 * `delegate` call leaves behind.
 */

vi.mock('./artifact/ArtifactCard', () => ({ ArtifactCard: () => null }))

function agentTab(id: string, worktreeId: string, config: Tab['config'] = {}): Tab {
  return { id, worktreeId, paneId: `${worktreeId}-pane`, type: 'agent', status: 'idle', position: 0, config: { agentId: 'claude', view: 'chat', ...config } }
}

function worktree(id: string, name: string, tabs: Tab[]): Worktree {
  return {
    id,
    repoId: 'r1',
    projectId: 'pr1',
    kind: 'linked',
    name,
    path: `C:/w/${name}`,
    branch: `feat/${name}`,
    status: 'idle',
    panes: [{ id: `${id}-pane`, worktreeId: id, activeTabId: tabs[0]?.id ?? null, tabs }]
  } as unknown as Worktree
}

const root = agentTab('root', 'w-root')
const child = agentTab('c3', 'w3', { delegation: { id: 'd3', parentTabId: 'root', rootTabId: 'root', depth: 1 } })
const grandchild = agentTab('c5', 'w5', { delegation: { id: 'd5', parentTabId: 'c3', rootTabId: 'root', depth: 2 } })

const agents: DelegationView[] = [
  {
    id: 'd3',
    seq: 3,
    projectId: 'pr1',
    parentTabId: 'root',
    childTabId: 'c3',
    rootTabId: 'root',
    depth: 1,
    brief: 'Add token refresh',
    outcome: 'reported',
    result: null,
    childStatus: 'idle',
    lastReport: null,
    updatedAt: 0
  },
  {
    id: 'd5',
    seq: 5,
    projectId: 'pr1',
    parentTabId: 'c3',
    childTabId: 'c5',
    rootTabId: 'root',
    depth: 2,
    brief: 'Write the tests',
    outcome: null,
    result: null,
    childStatus: 'working',
    lastReport: null,
    updatedAt: 0
  }
]

let setActiveTab: ReturnType<typeof vi.fn>

beforeEach(() => {
  __resetMarkdownCache()
  setActiveTab = vi.fn(async () => undefined)
  vi.stubGlobal('orbital', { setActiveTab, chatResolvePaths: vi.fn(async () => ({})), setRailFolderCollapsed: vi.fn(async () => undefined) })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  act(() => {
    useStore.setState({
      worktrees: [worktree('w-root', 'orbital', [root]), worktree('w3', 'api-auth', [child]), worktree('w5', 'auth-tests', [grandchild])],
      repos: [{ id: 'r1', name: 'raptor', projectId: 'pr1' }],
      projects: [],
      railFolders: [],
      settings: null,
      activeWorktreeId: 'w-root',
      activePaneIds: {},
      delegations: { agents, attention: {}, inbox: {} }
    } as never)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useStore.setState({ delegations: { agents: [], attention: {}, inbox: {} } })
})

/** The transcript of `tabId`, as the conversation draws it. */
function transcript(tabId: string, items: TurnItem[]): void {
  const ctx = { tabId, canPublish: false, onOpenArtifact: () => {} }
  render(<div>{buildBlocks(items).map((b) => renderBlock(b, ctx, true))}</div>)
}

const item = (id: string): HTMLElement => document.querySelector(`[data-item-id="${id}"]`) as HTMLElement

describe('messages from agents in the transcript', () => {
  it('keeps what the human typed a bubble, with or without an origin', () => {
    transcript('root', [
      { kind: 'user', id: 'u1', text: 'Split this up.' },
      { kind: 'user', id: 'u2', text: 'And be quick.', origin: 'human' }
    ])
    for (const id of ['u1', 'u2']) {
      expect(item(id).className).toContain('items-end')
      expect(item(id).getAttribute('data-origin')).toBeNull()
    }
  })

  it('draws reports from an agent’s children as an "Agent update", one row per child, not as a bubble', () => {
    const text = [
      '[Orbital] Updates from your agents:',
      '- @3 (api-auth, raptor) finished: "Token refresh is **merged**.',
      '  Branch feat/api-auth."',
      '- @4 (ui-login) is blocked (from its last message): "Which button style?"'
    ].join('\n')
    transcript('root', [{ kind: 'user', id: 'u1', text, origin: 'agent-update' }])
    const card = item('u1')
    expect(card.className).not.toContain('items-end')
    expect(card.getAttribute('data-origin')).toBe('agent-update')
    expect(within(card).getByText('Agent updates · 2')).toBeTruthy()
    const [done, blocked] = within(card).getAllByRole('listitem')
    expect(within(done).getByText('api-auth, raptor')).toBeTruthy()
    expect(within(done).getByText('finished').className).toContain('text-green-2')
    // The report is the child's markdown, rendered; the wire format around it is gone.
    expect(within(done).getByText('merged').tagName).toBe('STRONG')
    expect(card.textContent).not.toContain('[Orbital]')
    expect(within(blocked).getByText('is blocked').className).toContain('text-amber-2')
    expect(within(blocked).getByText('from its last message')).toBeTruthy()
    expect(within(blocked).getByText('Which button style?')).toBeTruthy()

    // An agent whose tab is open is a way to it; one that is not is just its handle.
    fireEvent.click(within(done).getByRole('button', { name: '@3' }))
    expect(useStore.getState().activeWorktreeId).toBe('w3')
    expect(setActiveTab).toHaveBeenCalledWith('w3-pane', 'c3')
    expect(within(blocked).queryByRole('button', { name: '@4' })).toBeNull()
    expect(within(blocked).getByText('@4')).toBeTruthy()
  })

  it('titles a single report "Agent update", and shows text it cannot read as it is', () => {
    transcript('root', [
      { kind: 'user', id: 'u1', text: '[Orbital] Updates from your agents:\n- @3 (api-auth, raptor) failed: "Its turn ended in an error."', origin: 'agent-update' },
      { kind: 'user', id: 'u2', text: 'Something main wrote in a newer format.', origin: 'agent-update' }
    ])
    expect(within(item('u1')).getByText('Agent update')).toBeTruthy()
    expect(within(item('u1')).getByText('failed').className).toContain('text-red-2')
    expect(within(item('u2')).getByText('Agent update')).toBeTruthy()
    expect(within(item('u2')).getByText('Something main wrote in a newer format.')).toBeTruthy()
  })

  it('draws a child’s brief as "Brief from" its parent, linking back', () => {
    transcript('c3', [{ kind: 'user', id: 'u1', text: 'Add token refresh to the API client.', origin: 'delegation-brief' }])
    const card = item('u1')
    expect(card.className).not.toContain('items-end')
    expect(card.textContent).toContain('Brief from Claude in orbital')
    expect(within(card).getByText('Add token refresh to the API client.')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Claude in orbital' }))
    expect(setActiveTab).toHaveBeenCalledWith('w-root-pane', 'root')
  })

  it('names a parent that is itself a child by its handle', () => {
    transcript('c5', [{ kind: 'user', id: 'u1', text: 'Write the tests.', origin: 'delegation-brief' }])
    expect(item('u1').textContent).toContain('Brief from @3')
    expect(within(item('u1')).getByRole('button', { name: '@3' })).toBeTruthy()
  })

  it('draws a steer as "Message from" the parent, showing only what was said', () => {
    transcript('c5', [
      { kind: 'user', id: 'u1', text: '[Orbital] From your parent agent:\n- steer: "Use vitest, not jest.\n  Then report."', origin: 'steer' },
      { kind: 'user', id: 'u2', text: '[Orbital] From your parent agent:\n- answer: "Yes, the v2 endpoint."', origin: 'steer' }
    ])
    const steer = item('u1')
    expect(steer.className).not.toContain('items-end')
    expect(steer.textContent).toContain('Message from @3')
    expect(steer.textContent).toContain('Use vitest, not jest.')
    expect(steer.textContent).toContain('Then report.')
    expect(steer.textContent).not.toContain('[Orbital]')
    expect(steer.textContent).not.toContain('steer:')
    expect(within(item('u2')).getByText('Answer to your question')).toBeTruthy()
    expect(within(item('u2')).getByText('Yes, the v2 endpoint.')).toBeTruthy()
  })

  it('still labels a message whose parent has closed', () => {
    act(() => {
      useStore.setState({ worktrees: [worktree('w5', 'auth-tests', [grandchild])] } as never)
    })
    transcript('c5', [{ kind: 'user', id: 'u1', text: 'Write the tests.', origin: 'delegation-brief' }])
    expect(item('u1').textContent).toContain('Brief from your parent agent')
    expect(within(item('u1')).queryByRole('button', { name: /parent/ })).toBeNull()
  })

  it('cuts a long report until it is asked for', () => {
    const report = Array.from({ length: 30 }, (_, i) => `Line ${i}`).join('\n  ')
    transcript('root', [
      { kind: 'user', id: 'u1', text: `[Orbital] Updates from your agents:\n- @3 (api-auth, raptor) finished: "${report}"`, origin: 'agent-update' }
    ])
    const more = within(item('u1')).getByRole('button', { name: 'Show all 30 lines' })
    expect(more.previousElementSibling?.className).toContain('overflow-hidden')
    fireEvent.click(more)
    expect(within(item('u1')).getByRole('button', { name: 'Show less' }).previousElementSibling?.className).not.toContain('overflow-hidden')
  })
})

describe('the mark a delegate call leaves', () => {
  const delegate = (over: Partial<Extract<TurnItem, { kind: 'tool' }>> = {}): TurnItem => ({
    kind: 'tool',
    id: 't1',
    tool: 'mcp__orbital__delegate',
    toolKind: 'mcp',
    status: 'ok',
    title: 'orbital: delegate',
    input: { brief: 'Add token refresh', name: 'api-auth' },
    output: { text: 'Started @3 in worktree api-auth (repo raptor, branch feat/api-auth, path C:/w/api-auth).\n\n{"handle":"@3"}' },
    ...over
  })

  it('reads "Delegated to @3" with the worktree, and still opens to the call', () => {
    transcript('root', [delegate()])
    const row = screen.getByRole('button', { name: /Delegated to @3.*api-auth/ })
    expect(row.textContent).not.toContain('orbital /')
    fireEvent.click(row)
    expect(screen.getByText(/Started @3 in worktree api-auth/)).toBeTruthy()
  })

  it('leaves a delegate that was refused, or is still running, as the tool call it is', () => {
    transcript('root', [
      delegate({ id: 't1', status: 'error', output: { text: 'This tree already has 6 open agents.', isError: true } }),
      delegate({ id: 't2', status: 'running', output: undefined })
    ])
    expect(screen.queryByText(/Delegated to/)).toBeNull()
    expect(screen.getAllByRole('button', { name: /orbital \/ delegate/ })).toHaveLength(2)
  })
})
