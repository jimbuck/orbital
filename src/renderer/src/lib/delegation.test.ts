import { describe, expect, it } from 'vitest'
import type { TurnItem } from '@shared/chat'
import type { DelegationView, Repo, Worktree } from '@shared/types'
import {
  agentDot,
  agentRefOf,
  delegatedTo,
  firstLine,
  isOpenOutcome,
  openChildrenOf,
  outcomeLabel,
  parseAgentTraffic,
  placeOfTab,
  subtreeOf
} from './delegation'

function agent(seq: number, parentTabId: string | null, over: Partial<DelegationView> = {}): DelegationView {
  return {
    id: `d${seq}`,
    seq,
    projectId: 'pr1',
    parentTabId,
    childTabId: `c${seq}`,
    rootTabId: 'root',
    depth: 1,
    brief: `Brief ${seq}`,
    outcome: null,
    result: null,
    childStatus: 'working',
    lastReport: null,
    updatedAt: 0,
    ...over
  }
}

describe('subtreeOf', () => {
  const agents = [
    agent(4, 'c1', { depth: 2 }),
    agent(2, 'root'),
    agent(1, 'root'),
    agent(3, 'c1', { depth: 2 }),
    agent(5, 'c3', { depth: 3 }),
    agent(9, 'other', { rootTabId: 'other' })
  ]

  it('lists a root’s whole tree, parents before children and siblings by handle', () => {
    expect(subtreeOf(agents, 'root').map((n) => [n.agent.seq, n.level])).toEqual([
      [1, 0],
      [3, 1],
      [5, 2],
      [4, 1],
      [2, 0]
    ])
  })

  it('lists only what is under a tab in the middle of a tree, levelled from it', () => {
    expect(subtreeOf(agents, 'c1').map((n) => [n.agent.seq, n.level])).toEqual([
      [3, 0],
      [5, 1],
      [4, 0]
    ])
    expect(subtreeOf(agents, 'c2')).toEqual([])
  })

  it('keeps a root’s agent whose parent is gone, at the end', () => {
    const lost = agent(7, null, { childTabId: null, outcome: 'cancelled', childStatus: null })
    expect(subtreeOf([...agents, lost], 'root').at(-1)).toEqual({ agent: lost, level: 0 })
  })
})

describe('open children', () => {
  it('counts a delegation as open while it has no outcome, is blocked, or is orphaned', () => {
    expect([null, 'blocked', 'orphaned', 'reported', 'failed', 'cancelled'].map((o) => isOpenOutcome(o as DelegationView['outcome']))).toEqual([
      true,
      true,
      true,
      false,
      false,
      false
    ])
  })

  it('finds a tab’s own open children, not its grandchildren or its finished ones', () => {
    const agents = [agent(1, 'root'), agent(2, 'root', { outcome: 'reported' }), agent(3, 'c1'), agent(4, 'root', { outcome: 'blocked' })]
    expect(openChildrenOf(agents, 'root').map((a) => a.seq)).toEqual([1, 4])
  })
})

describe('how a row reads', () => {
  it('names an outcome in a word, and an open delegation not at all', () => {
    expect(outcomeLabel('reported')).toBe('done')
    expect(outcomeLabel('cancelled')).toBe('stopped')
    expect(outcomeLabel(null)).toBeNull()
  })

  it('shows the child tab’s live status, done once it has reported and is at rest', () => {
    expect(agentDot({ childStatus: 'working', outcome: 'reported' })).toBe('working')
    expect(agentDot({ childStatus: 'idle', outcome: 'reported' })).toBe('done')
    expect(agentDot({ childStatus: 'needs_attention', outcome: 'blocked' })).toBe('needs_attention')
    expect(agentDot({ childStatus: null, outcome: 'cancelled' })).toBe('idle')
  })

  it('takes the first line that says something', () => {
    expect(firstLine('\n\n  Done: merged.\nMore.')).toBe('Done: merged.')
    // A row shows text, so the marks of the markdown agents write are dropped.
    expect(firstLine('## Summary\n\nText')).toBe('Summary')
    expect(firstLine('- Merged into `main`, see [the PR](https://example.com/1). **Done.**')).toBe('Merged into main, see the PR. Done.')
    expect(firstLine('')).toBe('')
  })
})

describe('agentRefOf', () => {
  const worktrees = [
    {
      id: 'w1',
      repoId: 'r1',
      name: 'orbital',
      branch: 'main',
      panes: [{ id: 'p1', tabs: [{ id: 'root', type: 'agent', config: { agentId: 'claude' } }] }]
    },
    {
      id: 'w2',
      repoId: 'r1',
      name: 'api-auth',
      branch: 'feat/api-auth',
      panes: [{ id: 'p2', tabs: [{ id: 'c1', type: 'agent', config: {} }] }]
    }
  ] as unknown as Worktree[]
  const repos = [{ id: 'r1', name: 'raptor' }] as unknown as Repo[]
  const state = { worktrees, repos, settings: null, delegations: { agents: [agent(1, 'root')], attention: {}, inbox: {} } }

  it('finds where a tab lives', () => {
    const place = placeOfTab(worktrees, repos, 'c1')
    expect(place?.worktree.name).toBe('api-auth')
    expect(place?.repo).toBe('raptor')
    expect(place?.paneId).toBe('p2')
    expect(placeOfTab(worktrees, repos, 'gone')).toBeNull()
  })

  it('names a delegated child by its handle, the human’s agent by its tab and Worktree, and a closed tab not at all', () => {
    expect(agentRefOf(state, 'c1')).toEqual({ label: '@1', tabId: 'c1' })
    expect(agentRefOf(state, 'root')).toEqual({ label: 'Claude in orbital', tabId: 'root' })
    expect(agentRefOf(state, 'gone')).toEqual({ label: '', tabId: null })
  })
})

describe('parseAgentTraffic', () => {
  it('reads a delivery of reports back into its agents', () => {
    const text = [
      '[Orbital] Updates from your agents:',
      '- @3 (api-auth, raptor) finished: "Merged the token refresh.',
      '  ',
      '  - branch `feat/api-auth`',
      '  - 4 tests added"',
      '- @4 (ui-login) is blocked (from its last message): "Which button style?"',
      '- @5 failed: "Its turn ended in an error."',
      '- An agent reports progress: "Halfway."'
    ].join('\n')
    expect(parseAgentTraffic(text)).toEqual({
      updates: [
        {
          handle: '@3',
          where: 'api-auth, raptor',
          kind: 'done',
          auto: false,
          text: 'Merged the token refresh.\n\n- branch `feat/api-auth`\n- 4 tests added'
        },
        { handle: '@4', where: 'ui-login', kind: 'blocked', auto: true, text: 'Which button style?' },
        { handle: '@5', where: null, kind: 'failed', auto: false, text: 'Its turn ended in an error.' },
        { handle: null, where: null, kind: 'progress', auto: false, text: 'Halfway.' }
      ],
      fromParent: []
    })
  })

  it('reads a parent’s messages, and both directions in one delivery', () => {
    const text = [
      '[Orbital] Updates from your agents:',
      '- @7 (docs) finished: "Done."',
      '',
      '[Orbital] From your parent agent:',
      '- steer: "Use the "quiet" button.',
      '  Then report."',
      '- answer: "Yes."'
    ].join('\n')
    expect(parseAgentTraffic(text)).toEqual({
      updates: [{ handle: '@7', where: 'docs', kind: 'done', auto: false, text: 'Done.' }],
      fromParent: [
        { kind: 'steer', text: 'Use the "quiet" button.\nThen report.' },
        { kind: 'answer', text: 'Yes.' }
      ]
    })
  })

  it('gives up on anything that is not exactly a delivery', () => {
    expect(parseAgentTraffic('Please look at the login page.')).toBeNull()
    expect(parseAgentTraffic('[Orbital] Updates from your agents:\n- @3 exploded: "x"')).toBeNull()
    expect(parseAgentTraffic('[Orbital] Updates from your agents:\n- @3 finished: "never closed')).toBeNull()
    expect(parseAgentTraffic('[Orbital] Updates from your agents:')).toBeNull()
  })
})

describe('delegatedTo', () => {
  const call = (over: Partial<Extract<TurnItem, { kind: 'tool' }>>): Extract<TurnItem, { kind: 'tool' }> => ({
    kind: 'tool',
    id: 't1',
    tool: 'mcp__orbital__delegate',
    toolKind: 'mcp',
    status: 'ok',
    input: { brief: 'Do the thing' },
    output: { text: 'Started @3 in worktree api-auth (repo raptor, branch feat/api-auth, path C:/w/api-auth).\n{"handle":"@3"}' },
    ...over
  })

  it('reads the handle and the worktree from what a delegate call answered', () => {
    expect(delegatedTo(call({}))).toEqual({ handle: '@3', worktree: 'api-auth' })
  })

  it('is null for a call that failed, has not come back, or is some other tool', () => {
    expect(delegatedTo(call({ status: 'error' }))).toBeNull()
    expect(delegatedTo(call({ status: 'running', output: undefined }))).toBeNull()
    expect(delegatedTo(call({ output: { text: 'Limit reached: 6 open children.', isError: true } }))).toBeNull()
    expect(delegatedTo(call({ tool: 'mcp__orbital__list_agents' }))).toBeNull()
  })
})
