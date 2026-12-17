import type {
  ChatEvent,
  ChatEventEnvelope,
  ChatSessionInfo,
  ChatSnapshot,
  PermissionRequest,
  PlanApprovalRequest,
  QuestionRequest,
  TurnItem
} from '@shared/chat'

/**
 * A conversation to test the chat view against: every kind of item, a
 * streaming reply as the envelopes main would send, and one of each request.
 *
 * It reads like a real session on purpose (an agent tracking down a status
 * bug in this app), because the bugs worth catching are the ones real content
 * provokes: a path with a line number in prose, an edit whose context lines are
 * indented, a command that failed, a subagent's steps nested under its call.
 */

export const FIXTURE_TAB = 'tab-chat'

/** A 1×1 PNG, for anything that needs image bytes. */
export const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

export const fixtureSession: ChatSessionInfo = {
  tabId: FIXTURE_TAB,
  agentId: 'claude',
  provider: 'claude',
  driver: 'claude-sdk',
  capabilities: {
    streaming: true,
    images: true,
    permissions: true,
    planMode: true,
    interrupt: true,
    resume: true,
    setModel: true,
    setEffort: true,
    setPermissionMode: true,
    slashCommands: true,
    terminalView: true,
    artifacts: true,
    publish: true
  },
  state: 'ready',
  sessionId: '5b0c1c5e-7a55-4c0e-9a57-3f1d2c0f8e21',
  model: 'opus',
  models: [
    { id: 'opus', label: 'Opus', description: 'Most capable, for hard problems', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'sonnet', label: 'Sonnet', description: 'Fast and capable, for everyday work', efforts: ['low', 'medium', 'high'] },
    { id: 'haiku', label: 'Haiku', description: 'Fastest, for small tasks' }
  ],
  permissionMode: 'default',
  commands: [
    { name: 'clear', description: 'Start a new conversation' },
    { name: 'compact', description: 'Summarize the conversation so far', argumentHint: '[instructions]' },
    { name: 'review', description: 'Review the changes on this branch' },
    { name: 'code-review', description: 'Review a pull request', argumentHint: '<pr>' },
    { name: 'init', description: 'Write a CLAUDE.md for this repo' }
  ],
  billing: 'subscription',
  version: '2.1.332',
  cwd: 'C:/repo/orbital',
  rateLimit: { status: 'allowed', type: 'five_hour', utilization: 0.37, resetsAt: 1795708800 },
  lastTurnUsage: {
    inputTokens: 18420,
    outputTokens: 2310,
    cacheReadTokens: 96100,
    costUsd: 0.412,
    durationMs: 94000,
    contextTokens: 84200,
    contextWindow: 200000
  }
}

const T0 = 1795700000000

const FINAL_REPLY = `The dot stayed on **working** because \`status.ts\` only cleared it from a hook event, and chat tabs no longer send those.

## What changed

- \`src/main/status.ts:130\` now clears a chat tab's status from the driver's \`turn\` event.
- The hook path is untouched for terminal tabs, see src/main/status.ts:168.

\`\`\`ts
if (event.t === 'turn' && event.state !== 'running') {
  status.set(tabId, 'idle')
}
\`\`\`

| Tab view | Status source |
| --- | --- |
| terminal | hook events |
| chat | driver events |

The [status legend](https://example.com/docs/status) covers the rest.`

export const fixtureItems: TurnItem[] = [
  {
    kind: 'user',
    id: 'u1',
    text: 'The status dot on chat tabs never goes back to idle after a turn. Can you find out why and fix it?',
    createdAt: T0
  },
  {
    kind: 'thinking',
    id: 'th1',
    text: 'The dot is driven from status.ts. Hook events used to set it.\nChat tabs do not run hooks through the PTY, so I should look at who calls statusReported.',
    final: true
  },
  {
    kind: 'tool',
    id: 't-grep',
    tool: 'Grep',
    toolKind: 'search',
    status: 'ok',
    title: 'statusReported',
    input: { pattern: 'statusReported', path: 'src/main' },
    output: { text: 'src/main/status.ts:130:  if (!tab || tab.status !== "needs_attention") return\nsrc/main/hooks.ts:44:  statusReported(tabId, "idle")' }
  },
  {
    kind: 'tool',
    id: 't-read',
    tool: 'Read',
    toolKind: 'read',
    status: 'ok',
    title: 'src/main/status.ts',
    input: { file_path: 'C:/repo/orbital/src/main/status.ts' },
    output: { text: 'export function statusReported(tabId: string, status: TerminalStatus): void {\n  // ...\n}' }
  },
  {
    kind: 'assistant',
    id: 'a1',
    markdown: 'Found it. `statusReported` is only called from the hook handler, so I will route the driver\'s turn events to it as well.',
    final: true
  },
  {
    kind: 'tool',
    id: 't-edit',
    tool: 'Edit',
    toolKind: 'edit',
    status: 'ok',
    title: 'src/main/status.ts',
    input: { file_path: 'C:/repo/orbital/src/main/status.ts' },
    edit: {
      path: 'src/main/status.ts',
      edits: [
        {
          old: '  if (!tab) return\n  if (tab.status === status) return\n  tabs.setStatus(tabId, status)',
          new: '  if (!tab) return\n  if (tab.status === status) return\n  // Chat tabs report through the driver, not hooks.\n  if (isChat(tab) && source === "hook") return\n  tabs.setStatus(tabId, status)'
        }
      ]
    },
    output: { text: 'The file was updated.' }
  },
  {
    kind: 'tool',
    id: 't-test-fail',
    tool: 'Bash',
    toolKind: 'exec',
    status: 'error',
    title: 'npx vitest run src/main/status.test.ts',
    input: { command: 'npx vitest run src/main/status.test.ts', description: 'Run the status tests' },
    output: {
      text: ' FAIL  src/main/status.test.ts > chat tabs > ignores hook events\nAssertionError: expected "working" to be "idle"\n\n Test Files  1 failed (1)',
      isError: true
    }
  },
  {
    kind: 'tool',
    id: 't-write',
    tool: 'Write',
    toolKind: 'edit',
    status: 'ok',
    title: 'src/main/chat-status.ts',
    input: { file_path: 'C:/repo/orbital/src/main/chat-status.ts' },
    edit: {
      path: 'src/main/chat-status.ts',
      created: true,
      edits: [{ old: '', new: 'export function turnToStatus(state: TurnState): TerminalStatus {\n  return state === "running" ? "working" : "idle"\n}\n' }]
    }
  },
  {
    kind: 'tool',
    id: 't-task',
    tool: 'Task',
    toolKind: 'task',
    status: 'ok',
    title: 'Check every caller of isPtyTabType',
    input: { description: 'Check every caller of isPtyTabType', subagent_type: 'Explore' },
    output: { text: 'All **11** call sites were checked. Two needed `hasAgentStatus` instead.' }
  },
  {
    kind: 'tool',
    id: 't-task-read',
    parentId: 't-task',
    tool: 'Read',
    toolKind: 'read',
    status: 'ok',
    title: 'src/main/tabs.ts',
    input: { file_path: 'C:/repo/orbital/src/main/tabs.ts' }
  },
  {
    kind: 'assistant',
    id: 'a-task',
    parentId: 't-task',
    markdown: 'Two call sites in `tabs.ts` assumed a PTY.',
    final: true
  },
  {
    kind: 'plan',
    id: 'plan1',
    entries: [
      { text: 'Find where the status is cleared', status: 'done' },
      { text: 'Route driver turn events to status', status: 'done' },
      { text: 'Run the status tests', status: 'active' },
      { text: 'Check the tab strip in the app', status: 'pending' }
    ]
  },
  {
    kind: 'tool',
    id: 't-shot',
    tool: 'mcp__orbital__screenshot',
    toolKind: 'mcp',
    status: 'ok',
    title: 'tab strip',
    input: { target: 'tab strip' },
    output: { images: [{ mediaType: 'image/png', data: PIXEL_PNG, name: 'tab-strip.png' }] }
  },
  {
    kind: 'tool',
    id: 't-denied',
    tool: 'Bash',
    toolKind: 'exec',
    status: 'denied',
    title: 'git push',
    input: { command: 'git push' }
  },
  {
    kind: 'artifact',
    id: 'art1',
    title: 'Status flow',
    source: { markdown: '# Status flow\n\nHook events, then driver events.' }
  },
  { kind: 'notice', id: 'n1', level: 'warn', text: 'A SessionStart hook took 4s to finish.' },
  { kind: 'assistant', id: 'a2', markdown: FINAL_REPLY, final: true, createdAt: T0 + 94000 }
]

export function fixtureSnapshot(overrides: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    tabId: FIXTURE_TAB,
    seq: 100,
    session: fixtureSession,
    turn: { turnId: 'turn-1', state: 'done' },
    items: fixtureItems,
    requests: [],
    ...overrides
  }
}

/** Number a run of events the way main does: one after another, from `after`. */
export function envelopes(events: ChatEvent[], after: number, tabId: string = FIXTURE_TAB): ChatEventEnvelope[] {
  return events.map((event, i) => ({ tabId, seq: after + 1 + i, event }))
}

/**
 * A second turn as it arrives: the user's message, thinking streamed and then
 * sent whole, a tool call going from running to done, a reply streamed in
 * pieces (splitting a code fence and a path mid-token) and then sent whole.
 */
export const streamingEvents: ChatEvent[] = [
  { t: 'item', item: { kind: 'user', id: 'u2', text: 'Now run the tests again.', createdAt: T0 + 120000 } },
  { t: 'turn', turnId: 'turn-2', state: 'running' },
  { t: 'delta', itemId: 'th2', kind: 'thinking', text: 'The edit is in. ' },
  { t: 'delta', itemId: 'th2', kind: 'thinking', text: 'Run the status suite.' },
  { t: 'item', item: { kind: 'thinking', id: 'th2', text: 'The edit is in. Run the status suite.', final: true } },
  {
    t: 'item',
    item: { kind: 'tool', id: 't-run2', tool: 'Bash', toolKind: 'exec', status: 'running', title: 'npx vitest run', input: { command: 'npx vitest run' } }
  },
  {
    t: 'item',
    item: {
      kind: 'tool',
      id: 't-run2',
      tool: 'Bash',
      toolKind: 'exec',
      status: 'ok',
      title: 'npx vitest run',
      input: { command: 'npx vitest run' },
      output: { text: ' Test Files  1 passed (1)\n      Tests  29 passed (29)' }
    }
  },
  { t: 'delta', itemId: 'a3', kind: 'assistant', text: 'All 29 tests pass.\n\n```ts\nconst done' },
  { t: 'delta', itemId: 'a3', kind: 'assistant', text: ' = true\n```\n\nSee src/main/sta' },
  { t: 'delta', itemId: 'a3', kind: 'assistant', text: 'tus.test.ts for the new case.' },
  {
    t: 'item',
    item: {
      kind: 'assistant',
      id: 'a3',
      markdown: 'All 29 tests pass.\n\n```ts\nconst done = true\n```\n\nSee src/main/status.test.ts for the new case.',
      final: true
    }
  },
  { t: 'turn', turnId: 'turn-2', state: 'done', usage: { inputTokens: 900, outputTokens: 120, costUsd: 0.03, durationMs: 21000 } }
]

export const permissionRequest: PermissionRequest = {
  kind: 'permission',
  id: 'req-perm',
  tool: 'Bash',
  toolUseId: 't-pending',
  input: { command: 'git push origin feature/claude-ui' },
  title: 'Run: git push origin feature/claude-ui',
  description: 'Pushes the branch to the remote.',
  canAlwaysAllow: true
}

/** The pending call a permission request points at, as it sits in the transcript. */
export const pendingToolItem: TurnItem = {
  kind: 'tool',
  id: 't-pending',
  tool: 'Bash',
  toolKind: 'exec',
  status: 'pending',
  title: 'git push origin feature/claude-ui',
  input: { command: 'git push origin feature/claude-ui' }
}

export const questionRequest: QuestionRequest = {
  kind: 'question',
  id: 'req-q',
  questions: [
    {
      question: 'Which tabs should report status from the driver?',
      header: 'Scope',
      options: [
        { label: 'Chat tabs only', description: 'Terminal tabs keep using hooks.' },
        { label: 'Every agent tab', description: 'Drop the hook path entirely.' }
      ]
    },
    {
      question: 'Which checks should run before I finish?',
      header: 'Checks',
      multiSelect: true,
      options: [{ label: 'Unit tests' }, { label: 'Typecheck' }, { label: 'Lint' }]
    }
  ]
}

export const planRequest: PlanApprovalRequest = {
  kind: 'plan',
  id: 'req-plan',
  plan: '## Plan\n\n1. Route `turn` events to `statusReported`.\n2. Ignore hook events from chat tabs.\n3. Add a test for each.'
}

/** A long, plain history: `turns` exchanges of a prompt, some tool calls and a reply. */
export function longHistory(turns: number): TurnItem[] {
  const items: TurnItem[] = []
  for (let i = 0; i < turns; i++) {
    items.push({ kind: 'user', id: `lu${i}`, text: `Question ${i}` })
    items.push({ kind: 'tool', id: `lt${i}`, tool: 'Read', toolKind: 'read', status: 'ok', title: `src/file${i}.ts`, input: {} })
    items.push({ kind: 'assistant', id: `la${i}`, markdown: `Answer ${i} mentions needle${i % 7 === 0 ? ' and haystack' : ''}.`, final: true })
  }
  return items
}
