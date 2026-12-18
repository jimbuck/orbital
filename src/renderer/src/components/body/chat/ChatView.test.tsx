import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AgentSetupStatus, ChatAnswer, ChatEvent, ChatEventEnvelope, ChatInput, ChatSnapshot, ChatViewSwitch, TurnItem } from '@shared/chat'
import type { Tab, Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { __flushChat, __resetChatStore, chatState } from '@renderer/lib/chatStore'
import ChatView, { __resetDockedBeside } from './ChatView'
import { __resetDrafts } from './Composer'
import { __resetFileRefs } from './fileRefs'
import {
  FIXTURE_TAB,
  PIXEL_PNG,
  envelopes,
  fixtureItems,
  fixtureSnapshot,
  longHistory,
  pendingToolItem,
  permissionRequest,
  planRequest,
  questionRequest,
  streamingEvents
} from './fixtures'
import { __resetMarkdownCache } from './markdown'
import { KEY_GRACE_MS, NONE_CHOSEN } from './RequestCards'
import { ViewSwitchPrompt, useViewSwitch } from './viewSwitch'

/**
 * The chat view against a fixture conversation and a stubbed bridge: what a
 * user would see, and what reaches main when they act on it.
 */

// The artifact card and pane are another module's; here they only need to be placed.
vi.mock('./artifact/ArtifactCard', () => ({
  ArtifactCard: ({ item, onOpenArtifact }: { item: { id: string; title: string }; onOpenArtifact: (id: string) => void }) => (
    <div data-testid="artifact-card">
      {item.title}
      <button onClick={() => onOpenArtifact(item.id)}>Open in tab</button>
    </div>
  )
}))
vi.mock('./artifact/ArtifactPane', () => ({
  ArtifactPane: ({ item, onClose }: { item: { title: string }; onClose: () => void }) => (
    <div data-testid="artifact-pane">
      {item.title}
      <button onClick={onClose}>Close pane</button>
    </div>
  )
}))

const TAB = FIXTURE_TAB

const tab: Tab = { id: TAB, worktreeId: 'w1', paneId: 'p1', type: 'agent', status: 'idle', position: 0, config: { agentId: 'claude', view: 'chat' } }

const worktree = {
  id: 'w1',
  repoId: 'r1',
  kind: 'root',
  name: 'orbital',
  path: 'C:/repo/orbital',
  branch: 'main',
  status: 'idle',
  taskId: null,
  layout: { type: 'pane', paneId: 'p1' },
  createdAt: 0,
  panes: [{ id: 'p1', worktreeId: 'w1', activeTabId: TAB, tabs: [tab] }]
} as unknown as Worktree

let bridge: ((env: ChatEventEnvelope) => void) | null
let snapshot: ChatSnapshot
let setup: AgentSetupStatus
let seq: number
let viewSwitch: ChatViewSwitch

const chatSend = vi.fn(async (_tab: string, _input: ChatInput) => undefined)
const chatRespond = vi.fn(async (_tab: string, _id: string, _answer: ChatAnswer) => undefined)
const chatInterrupt = vi.fn(async () => undefined)
const chatSetModel = vi.fn(async () => undefined)
const chatSetEffort = vi.fn(async () => undefined)
const chatSetPermissionMode = vi.fn(async () => undefined)
const chatSetView = vi.fn(async () => viewSwitch)
const agentSetupCheck = vi.fn(async () => setup)
const chatMentionSearch = vi.fn(async () => [
  { path: 'src/renderer/src/store.ts', dir: false },
  { path: 'src/store/', dir: true },
  { path: 'src/renderer/src/store.test.ts', dir: false }
])
const chatCompletePath = vi.fn(async () => [
  { path: '../docs/', name: 'docs', dir: true },
  { path: '../README.md', name: 'README.md', dir: false }
])
const writeClipboard = vi.fn()

/** Send events as main would: numbered on from the snapshot, folded at once. */
function emit(...events: ChatEvent[]): void {
  act(() => {
    for (const env of envelopes(events, seq)) bridge?.(env)
    seq += events.length
    __flushChat(TAB)
  })
}

async function mount(overrides: Partial<ChatSnapshot> = {}): Promise<ReturnType<typeof render>> {
  snapshot = fixtureSnapshot(overrides)
  seq = snapshot.seq
  const view = render(<ChatView tab={tab} active />)
  await waitFor(() => expect(chatState(TAB)?.phase).toBe('live'))
  return view
}

const composer = (): HTMLTextAreaElement => screen.getByLabelText('Message to the agent') as HTMLTextAreaElement
const type = (text: string): void => {
  const el = composer()
  fireEvent.change(el, { target: { value: text, selectionStart: text.length } })
}

beforeEach(() => {
  __resetChatStore()
  __resetDrafts()
  __resetFileRefs()
  __resetMarkdownCache()
  __resetDockedBeside()
  vi.clearAllMocks()
  useViewSwitch.setState({ prompt: null, switching: null })
  bridge = null
  viewSwitch = { ok: true }
  setup = { agentId: 'claude', ok: true, stage: 'ok', message: '', checkedAt: 0 }
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('orbital', {
    onChatEvent: (cb: (env: ChatEventEnvelope) => void) => {
      bridge = cb
      return () => {
        bridge = null
      }
    },
    chatSnapshot: vi.fn(async () => snapshot),
    chatSend,
    chatRespond,
    chatInterrupt,
    chatSetQueued: vi.fn(async () => undefined),
    chatSetModel,
    chatSetEffort,
    chatSetPermissionMode,
    chatSetView,
    chatResolvePaths: vi.fn(async () => ({})),
    agentSetupCheck,
    onAgentSetupStatus: () => () => {},
    chatMentionSearch,
    chatCompletePath,
    writeClipboard,
    createTab: vi.fn(async () => ({ id: 'new' }) as never),
    splitPane: vi.fn(async () => ({ id: 'p2' }) as never),
    setActiveTab: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => undefined),
    pathForFile: (file: File) => (file.name === 'pasted.txt' ? '' : `C:/data/${file.name}`),
    chatSaveAttachment: vi.fn(async (name: string) => `C:/scratch/${name}`)
  })
  useStore.setState({ worktrees: [worktree], repos: [], activeWorktreeId: 'w1', settings: null } as never)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the conversation', () => {
  it('shows every kind of item, quietly: prompts, prose, a ledger of tool calls, a plan, a notice, an artifact', async () => {
    await mount()
    expect(screen.getByText(/The status dot on chat tabs never goes back to idle/)).toBeTruthy()
    expect(screen.getByText(/Found it\./)).toBeTruthy()
    // Tool calls are one line each, named by tool and summary.
    const grep = screen.getByRole('button', { name: /Grep.*statusReported/ })
    expect(grep.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: /Edit.*src\/main\/status\.ts.*\+2.*−0/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /orbital \/ screenshot/ })).toBeTruthy()
    // Only what went wrong is called out.
    expect(screen.getByRole('button', { name: /Bash.*npx vitest run.*failed/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Bash.*git push.*denied/ })).toBeTruthy()
    expect(grep.textContent).not.toMatch(/ok|done|✓/i)
    // Thinking is folded: the row is there, the thought is not.
    expect(screen.getByRole('button', { name: /Thought/ })).toBeTruthy()
    expect(screen.queryByText(/who calls statusReported/)).toBeNull()
    expect(screen.getByText('2 of 4 done')).toBeTruthy()
    expect(screen.getByText('A SessionStart hook took 4s to finish.')).toBeTruthy()
    expect(screen.getByTestId('artifact-card').textContent).toContain('Status flow')
    // The reply's markdown is rendered, not shown as source.
    expect(screen.getByRole('heading', { name: 'What changed' })).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    // A turn that is over, with nothing known about it, leaves no status line.
    expect(screen.queryByText('Working')).toBeNull()
  })

  it('opens an edit to its diff, and a failed command to what it printed', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: /Edit.*src\/main\/status\.ts/ }))
    expect(screen.getByText(/Chat tabs report through the driver/)).toBeTruthy()
    // Context lines keep their indentation through DiffView's sign stripping.
    const diffLines = Array.from(document.querySelectorAll('.whitespace-pre')).map((el) => el.textContent)
    expect(diffLines).toContain('    if (!tab) return')
    expect(diffLines).toContain('+   if (isChat(tab) && source === "hook") return')

    fireEvent.click(screen.getByRole('button', { name: /Bash.*npx vitest run.*failed/ }))
    expect(screen.getByText(/AssertionError: expected "working" to be "idle"/)).toBeTruthy()
    // The command in full, under its one-line summary.
    expect(screen.getAllByText('npx vitest run src/main/status.test.ts')).toHaveLength(2)
  })

  it('nests a subagent’s steps under its call, and shows a tool’s images', async () => {
    await mount()
    const task = screen.getByRole('button', { name: /Task.*Check every caller.*2 steps/ })
    expect(screen.queryByText('src/main/tabs.ts')).toBeNull()
    fireEvent.click(task)
    expect(screen.getByRole('button', { name: /Read.*src\/main\/tabs\.ts/ })).toBeTruthy()
    expect(screen.getByText(/Two call sites in/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /orbital \/ screenshot/ }))
    const thumb = screen.getByRole('button', { name: 'View image tab-strip.png' })
    expect(thumb.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${PIXEL_PNG}`)
    fireEvent.click(thumb)
    expect(screen.getByRole('dialog', { name: 'Image' })).toBeTruthy()
  })

  it('follows a turn as it streams: working, a running tool, the reply growing, then done', async () => {
    await mount()
    emit(streamingEvents[0], streamingEvents[1])
    expect(screen.getByText('Now run the tests again.')).toBeTruthy()
    expect(screen.getByText('Working')).toBeTruthy()

    emit(streamingEvents[2], streamingEvents[3])
    expect(screen.getByRole('button', { name: /Thinking.*Run the status suite/ })).toBeTruthy()
    emit(streamingEvents[4], streamingEvents[5])
    expect(screen.getAllByRole('button', { name: /^Thought/ })).toHaveLength(2)
    const running = screen.getByRole('button', { name: /Bash.*npx vitest run$/ })
    expect(running.querySelector('.spinner')).toBeTruthy()

    emit(streamingEvents[6], streamingEvents[7])
    expect(screen.getByText('All 29 tests pass.')).toBeTruthy()
    expect(document.querySelector('.chat-md[data-streaming="true"]')).toBeTruthy()
    emit(streamingEvents[8], streamingEvents[9], streamingEvents[10], streamingEvents[11])
    expect(screen.getByText(/for the new case\./)).toBeTruthy()
    expect(document.querySelector('.chat-md[data-streaming="true"]')).toBeNull()
    expect(screen.queryByText('Working')).toBeNull()
    // The footer labels a subscription's cost as an estimate.
    expect(screen.getAllByText('est. $0.03').length).toBeGreaterThan(0)
  })

  it('mounts only the tail of a long history, and the rest on request', async () => {
    await mount({ items: longHistory(200) })
    expect(screen.getByText('Question 199')).toBeTruthy()
    expect(screen.queryByText('Question 0')).toBeNull()
    expect(document.querySelectorAll('[data-item-id]').length).toBeLessThan(100)
    const more = screen.getByRole('button', { name: /Show earlier messages/ })
    fireEvent.click(more)
    expect(document.querySelectorAll('[data-item-id]').length).toBeGreaterThan(100)
    expect(screen.queryByText('Question 0')).toBeNull()
  })

  it('opens an artifact in a tab of its own, in the chat’s pane, and brings an open one forward', async () => {
    const items = fixtureSnapshot().items.map((i) =>
      i.kind === 'artifact' ? { ...i, source: { ...i.source, file: 'C:/data/chat-artifacts/art1.md' } } : i
    )
    await mount({ items })
    fireEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    await waitFor(() =>
      expect(window.orbital.createTab).toHaveBeenCalledWith('w1', 'p1', 'artifact', {
        title: 'Status flow',
        artifact: { itemId: 'art1', chatTabId: TAB, file: 'C:/data/chat-artifacts/art1.md' }
      })
    )
    // Not docked: the tab is the whole pane.
    expect(screen.queryByTestId('artifact-pane')).toBeNull()

    const artifactTab = { id: 'at1', worktreeId: 'w1', paneId: 'p1', type: 'artifact', status: 'idle', position: 1, config: { artifact: { itemId: 'art1', chatTabId: TAB, file: 'x' } } }
    useStore.setState({ worktrees: [{ ...worktree, panes: [{ ...worktree.panes[0], tabs: [tab, artifactTab] }] }] } as never)
    vi.mocked(window.orbital.createTab).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    await waitFor(() => expect(window.orbital.setActiveTab).toHaveBeenCalledWith('p1', 'at1'))
    expect(window.orbital.createTab).not.toHaveBeenCalled()
  })

  it('docks an artifact Orbital has no file for beside the conversation, and closes it again', async () => {
    await mount()
    expect(screen.queryByTestId('artifact-pane')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    expect(screen.getByTestId('artifact-pane').textContent).toContain('Status flow')
    expect(screen.getByRole('separator', { name: 'Resize the artifact pane' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close pane' }))
    expect(screen.queryByTestId('artifact-pane')).toBeNull()
  })

  it('keeps a docked artifact when the view remounts (a pane split or close)', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Open in tab' }))
    cleanup()
    await mount()
    expect(screen.getByTestId('artifact-pane').textContent).toContain('Status flow')
    fireEvent.click(screen.getByRole('button', { name: 'Close pane' }))
    cleanup()
    await mount()
    expect(screen.queryByTestId('artifact-pane')).toBeNull()
  })

  it('invites a first message when there is nothing yet', async () => {
    await mount({ items: [], turn: null })
    expect(screen.getByText(/Ask Claude to work in/)).toBeTruthy()
    expect(screen.getByText('mentions a file')).toBeTruthy()
  })

  it('puts the agents it started under the header, and draws what they sent as an update, not a prompt', async () => {
    const update = '[Orbital] Updates from your agents:\n- @1 (api-auth) finished: "Token refresh is merged."'
    useStore.setState({
      delegations: {
        agents: [
          {
            id: 'd1',
            seq: 1,
            projectId: 'pr1',
            parentTabId: TAB,
            childTabId: 'gone',
            rootTabId: TAB,
            depth: 1,
            brief: 'Add token refresh',
            outcome: 'reported',
            result: 'Token refresh is merged.',
            childStatus: 'idle',
            lastReport: null,
            updatedAt: 0
          }
        ],
        attention: {},
        inbox: {}
      }
    })
    await mount({ items: [...fixtureItems, { kind: 'user', id: 'u-update', text: update, origin: 'agent-update' }] })
    const card = screen.getByRole('region', { name: 'Subagents' })
    expect(within(card).getByText('@1')).toBeTruthy()
    expect(within(card).getByText('Token refresh is merged.')).toBeTruthy()
    // Between the header and the transcript, so the composer keeps its place.
    expect(card.compareDocumentPosition(screen.getByRole('log')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const item = document.querySelector('[data-item-id="u-update"]') as HTMLElement
    expect(within(item).getByText('Agent update')).toBeTruthy()
    expect(within(item).getByText('finished')).toBeTruthy()
    useStore.setState({ delegations: { agents: [], attention: {}, inbox: {} } })
  })
})

describe('requests', () => {
  it('asks permission above the composer, showing the call, and sends the decision', async () => {
    await mount({ turn: { turnId: 'turn-1', state: 'running' } })
    emit({ t: 'item', item: pendingToolItem }, { t: 'request', req: permissionRequest })
    const card = screen.getByRole('region', { name: 'Run: git push origin feature/claude-ui' })
    expect(within(card).getByText('Pushes the branch to the remote.')).toBeTruthy()
    expect(within(card).getByText('git push origin feature/claude-ui')).toBeTruthy()
    // Nothing else can be sent while the agent waits.
    expect(composer().disabled).toBe(true)
    expect(screen.getByText('Answer the request above to continue.')).toBeTruthy()
    expect(screen.getByText('Waiting for your answer')).toBeTruthy()

    fireEvent.click(within(card).getByRole('button', { name: 'Always allow' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-perm', { kind: 'permission', decision: 'allow_always' })

    emit({ t: 'request-done', id: 'req-perm' })
    expect(screen.queryByRole('region', { name: /git push/ })).toBeNull()
    expect(composer().disabled).toBe(false)
  })

  it('denies with a message, and offers "always" only when the driver can', async () => {
    await mount({ requests: [{ ...permissionRequest, canAlwaysAllow: false }] })
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Deny…' }))
    const message = screen.getByLabelText('Message to the agent with the denial')
    fireEvent.change(message, { target: { value: 'Open a PR instead' } })
    fireEvent.keyDown(message, { key: 'Enter' })
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-perm', { kind: 'permission', decision: 'deny', message: 'Open a PR instead' })
  })

  it('allows with one click, and says so when main refuses the answer', async () => {
    chatRespond.mockRejectedValueOnce(new Error('request expired'))
    await mount({ requests: [permissionRequest] })
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-perm', { kind: 'permission', decision: 'allow' })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('request expired'))
  })

  it('asks several questions one at a time, and sends every answer together at the end', async () => {
    await mount({ requests: [questionRequest] })
    const card = screen.getByRole('region', { name: 'The agent has 2 questions' })
    // Only the first question is on screen, and it can be neither skipped nor sent.
    expect(within(card).getByText('Which tabs should report status from the driver?')).toBeTruthy()
    expect(within(card).queryByText('Which checks should run before I finish?')).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Send answers' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Question 1: Scope' }).getAttribute('aria-current')).toBe('step')
    expect((within(card).getByRole('button', { name: 'Question 2: Checks' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(card).getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true)
    const next = within(card).getByRole('button', { name: 'Next' }) as HTMLButtonElement
    expect(next.disabled).toBe(true)

    // Chosen without the mouse (as the arrow keys do in a radio group): the step stays put.
    fireEvent.click(screen.getByRole('radio', { name: /Chat tabs only/ }))
    expect(within(card).getByText('Which tabs should report status from the driver?')).toBeTruthy()
    expect(next.disabled).toBe(false)
    fireEvent.click(next)

    expect(within(card).getByText('Which checks should run before I finish?')).toBeTruthy()
    expect(within(card).queryByRole('radio', { name: /Chat tabs only/ })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Question 1: Scope, answered' })).toBeTruthy()
    // A choose-any question is answered once it is on screen: nothing ticked is a fine answer.
    const send = within(card).getByRole('button', { name: 'Send answers' }) as HTMLButtonElement
    expect(send.disabled).toBe(false)
    expect(within(card).getByRole('button', { name: 'Question 2: Checks, answered' })).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Unit tests' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lint' }))
    fireEvent.change(screen.getByLabelText('Your own answer to: Which checks should run before I finish?'), {
      target: { value: 'A build' }
    })
    expect(send.disabled).toBe(false)
    expect(chatRespond).not.toHaveBeenCalled()
    fireEvent.click(send)
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', {
      kind: 'question',
      answers: {
        'Which tabs should report status from the driver?': 'Chat tabs only',
        'Which checks should run before I finish?': 'Unit tests, Lint, A build'
      }
    })
  })

  it('sends a choose-any question with nothing ticked, but not before it has been shown', async () => {
    await mount({ requests: [questionRequest] })
    const card = screen.getByRole('region', { name: 'The agent has 2 questions' })
    // Not yet reached, so not yet answered.
    expect((within(card).getByRole('button', { name: 'Question 2: Checks' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /Chat tabs only/ }))
    fireEvent.click(within(card).getByRole('button', { name: 'Next' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Send answers' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', {
      kind: 'question',
      answers: {
        'Which tabs should report status from the driver?': 'Chat tabs only',
        'Which checks should run before I finish?': NONE_CHOSEN
      }
    })
  })

  it('says when a question outlived its run, and lets it be dismissed', async () => {
    await mount({ requests: [{ ...questionRequest, stale: true }] })
    expect(screen.getByText(/Asked before the session was interrupted/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', { kind: 'dismiss' })
  })

  it('moves on when a single choice is clicked, and goes back to an answered step', async () => {
    await mount({ requests: [questionRequest] })
    const card = screen.getByRole('region', { name: 'The agent has 2 questions' })
    const pick = screen.getByRole('radio', { name: /Every agent tab/ })
    fireEvent.mouseDown(pick)
    fireEvent.click(pick)
    expect(within(card).getByText('Which checks should run before I finish?')).toBeTruthy()
    // The card keeps the keyboard when the control that had it goes with its step.
    expect(document.activeElement).toBe(card)

    fireEvent.click(within(card).getByRole('button', { name: 'Question 1: Scope, answered' }))
    expect((screen.getByRole('radio', { name: /Every agent tab/ }) as HTMLInputElement).checked).toBe(true)

    // Typing an answer of your own never moves on by itself; Enter does.
    const own = screen.getByLabelText('Your own answer to: Which tabs should report status from the driver?')
    fireEvent.change(own, { target: { value: 'Only Codex tabs' } })
    expect(within(card).getByText('Which tabs should report status from the driver?')).toBeTruthy()
    fireEvent.keyDown(own, { key: 'Enter' })
    expect(within(card).getByText('Which checks should run before I finish?')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Typecheck' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Send answers' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', {
      kind: 'question',
      answers: {
        'Which tabs should report status from the driver?': 'Only Codex tabs',
        'Which checks should run before I finish?': 'Typecheck'
      }
    })
  })

  it('answers from the keyboard, but not with keys typed as the request arrived', async () => {
    await mount({ requests: [questionRequest] })
    const card = screen.getByRole('region', { name: 'The agent has 2 questions' })
    // The tail of a sentence meant for the composer.
    fireEvent.keyDown(card, { key: '1' })
    fireEvent.keyDown(card, { key: 'Enter' })
    expect((screen.getByRole('radio', { name: /Chat tabs only/ }) as HTMLInputElement).checked).toBe(false)
    expect(within(card).getByText('Which tabs should report status from the driver?')).toBeTruthy()

    await new Promise((r) => setTimeout(r, KEY_GRACE_MS + 60))
    fireEvent.keyDown(card, { key: '2' })
    expect(within(card).getByText('Which checks should run before I finish?')).toBeTruthy()
    fireEvent.keyDown(card, { key: '1' })
    fireEvent.keyDown(card, { key: '3' })
    expect((screen.getByRole('checkbox', { name: 'Unit tests' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: 'Lint' }) as HTMLInputElement).checked).toBe(true)
    // One past the last option is "Something else": its number goes to the field, and digits typed there are text.
    fireEvent.keyDown(card, { key: '4' })
    const own = screen.getByLabelText('Your own answer to: Which checks should run before I finish?')
    expect(document.activeElement).toBe(own)
    fireEvent.keyDown(own, { key: '2' })
    expect((screen.getByRole('checkbox', { name: 'Typecheck' }) as HTMLInputElement).checked).toBe(false)

    fireEvent.keyDown(card, { key: 'Enter' })
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', {
      kind: 'question',
      answers: {
        'Which tabs should report status from the driver?': 'Every agent tab',
        'Which checks should run before I finish?': 'Unit tests, Lint'
      }
    })
  })

  it('lets a typed answer replace a single choice', async () => {
    await mount({ requests: [{ ...questionRequest, questions: [questionRequest.questions[0]] }] })
    // One question is one step: no stepper, no Back or Next.
    expect(screen.queryByRole('navigation', { name: 'Questions' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /Every agent tab/ }))
    fireEvent.change(screen.getByLabelText(/Your own answer to/), { target: { value: 'Only Codex tabs' } })
    expect((screen.getByRole('radio', { name: /Every agent tab/ }) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(chatRespond).toHaveBeenCalledWith(TAB, 'req-q', {
      kind: 'question',
      answers: { 'Which tabs should report status from the driver?': 'Only Codex tabs' }
    })
  })

  it('shows a proposed plan and approves it with a mode, or sends it back with feedback', async () => {
    await mount({ requests: [planRequest] })
    const card = screen.getByRole('region', { name: 'The agent proposes a plan' })
    expect(within(card).getByText(/Ignore hook events from chat tabs/)).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Approve, ask before edits' }))
    expect(chatRespond).toHaveBeenLastCalledWith(TAB, 'req-plan', { kind: 'plan', approve: true, mode: 'default' })
    await waitFor(() => expect((within(card).getByRole('button', { name: 'Approve, auto-accept edits' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(within(card).getByRole('button', { name: 'Approve, auto-accept edits' }))
    expect(chatRespond).toHaveBeenLastCalledWith(TAB, 'req-plan', { kind: 'plan', approve: true, mode: 'acceptEdits' })

    await waitFor(() => expect((within(card).getByRole('button', { name: 'Keep planning…' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(within(card).getByRole('button', { name: 'Keep planning…' }))
    fireEvent.change(screen.getByLabelText('Feedback on the plan'), { target: { value: 'Cover Codex too' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Keep planning' }))
    expect(chatRespond).toHaveBeenLastCalledWith(TAB, 'req-plan', { kind: 'plan', approve: false, feedback: 'Cover Codex too' })
  })

  it('takes requests one at a time, saying how many wait', async () => {
    await mount({ requests: [permissionRequest, planRequest] })
    expect(screen.getByText('1 of 2')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'The agent proposes a plan' })).toBeNull()
    emit({ t: 'request-done', id: 'req-perm' })
    expect(screen.getByRole('region', { name: 'The agent proposes a plan' })).toBeTruthy()
  })
})

describe('the composer', () => {
  it('sends on Enter, breaks the line on Shift+Enter, and clears', async () => {
    await mount()
    type('Add a test for it')
    fireEvent.keyDown(composer(), { key: 'Enter', shiftKey: true })
    expect(chatSend).not.toHaveBeenCalled()
    fireEvent.keyDown(composer(), { key: 'Enter' })
    expect(chatSend).toHaveBeenCalledWith(TAB, { text: 'Add a test for it', images: undefined })
    expect(composer().value).toBe('')
  })

  it('scrolls only past its tallest, and never when empty', async () => {
    await mount()
    const box = composer()
    expect(box.style.overflowY).toBe('hidden')
    let full = 500
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => full })
    type('a long message')
    expect(box.style.height).toBe('240px')
    expect(box.style.overflowY).toBe('auto')
    full = 40
    type('a short one')
    expect(box.style.height).toBe('40px')
    expect(box.style.overflowY).toBe('hidden')
    type('')
    expect(box.style.height).toBe('')
    expect(box.style.overflowY).toBe('hidden')
  })

  it('hands the words back when main refuses the send', async () => {
    chatSend.mockRejectedValueOnce(new Error('the session ended'))
    await mount()
    type('Lost?')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    await waitFor(() => expect(composer().value).toBe('Lost?'))
    expect(screen.getByText('Not sent: the session ended')).toBeTruthy()
  })

  it('queues what is typed during a turn, shows it, and sends it when the turn finishes', async () => {
    await mount({ turn: { turnId: 'turn-1', state: 'running' } })
    expect(screen.getByRole('button', { name: 'Queue message' })).toBeTruthy()
    type('Then update the docs')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    expect(chatSend).not.toHaveBeenCalled()
    expect(screen.getByText('Queued for when this turn finishes:')).toBeTruthy()
    expect(screen.getByText('Then update the docs')).toBeTruthy()

    emit({ t: 'turn', turnId: 'turn-1', state: 'done' })
    await waitFor(() => expect(chatSend).toHaveBeenCalledWith(TAB, { text: 'Then update the docs', images: undefined }))
    expect(screen.queryByText('Queued for when this turn finishes:')).toBeNull()
  })

  it('edits a queued message in place, holding it until saved', async () => {
    await mount({ turn: { turnId: 'turn-1', state: 'running' } })
    type('Then update the docs')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: /Edit queued message: Then update the docs/ }))
    const editor = screen.getByLabelText('Edit queued message') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Then update the README' } })

    emit({ t: 'turn', turnId: 'turn-1', state: 'done' })
    await new Promise((r) => setTimeout(r, 20))
    expect(chatSend).not.toHaveBeenCalled()

    fireEvent.keyDown(editor, { key: 'Enter' })
    await waitFor(() => expect(chatSend).toHaveBeenCalledWith(TAB, { text: 'Then update the README', images: undefined }))
  })

  it('attaches a dropped file by its path, and sends the path with the message', async () => {
    await mount()
    const box = composer().parentElement!
    const file = new File(['{"a":1}'], 'data.json', { type: 'application/json' })
    fireEvent.drop(box, { dataTransfer: { types: ['Files'], files: [file] } })
    await screen.findByRole('button', { name: 'Remove data.json' })
    type('What is in this?')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    await waitFor(() =>
      expect(chatSend).toHaveBeenCalledWith(TAB, { text: 'What is in this?\n\nAttached file:\n- C:/data/data.json', images: undefined })
    )
  })

  it('saves a file that has no path of its own before attaching it', async () => {
    await mount()
    fireEvent.drop(composer().parentElement!, { dataTransfer: { types: ['Files'], files: [new File(['hi'], 'pasted.txt', { type: 'text/plain' })] } })
    await screen.findByRole('button', { name: 'Remove pasted.txt' })
    fireEvent.keyDown(composer(), { key: 'Enter' })
    await waitFor(() => expect(chatSend).toHaveBeenCalledWith(TAB, { text: 'Attached file:\n- C:/scratch/pasted.txt', images: undefined }))
  })

  it('holds the queue after a stop, until the user sends it or takes it back', async () => {
    await mount({ turn: { turnId: 'turn-1', state: 'running' } })
    type('One more thing')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    emit({ t: 'turn', turnId: 'turn-1', state: 'interrupted' })
    expect(screen.getByText('Held, because the last turn did not finish:')).toBeTruthy()
    expect(chatSend).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(chatSend).toHaveBeenCalledTimes(1))
  })

  it('completes a slash command from the session’s list, by keyboard', async () => {
    await mount()
    type('/co')
    const list = screen.getByRole('listbox', { name: 'Commands' })
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('/compact'),
      expect.stringContaining('/code-review')
    ])
    fireEvent.keyDown(composer(), { key: 'ArrowDown' })
    fireEvent.keyDown(composer(), { key: 'Enter' })
    expect(chatSend).not.toHaveBeenCalled()
    expect(composer().value).toBe('/code-review ')
    expect(screen.queryByRole('listbox')).toBeNull()

    // With more typed, a description that mentions it counts too.
    type('/conversation')
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('/clear'),
      expect.stringContaining('/compact')
    ])

    type('/zzz')
    expect(screen.getByText('No command matches.')).toBeTruthy()
    fireEvent.keyDown(composer(), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('mentions a file from this Worktree with @', async () => {
    await mount()
    type('Look at @sto')
    await waitFor(() => expect(chatMentionSearch).toHaveBeenCalledWith('tab-chat', 'sto'))
    const list = await screen.findByRole('listbox', { name: 'Files and folders' })
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(3))
    fireEvent.keyDown(composer(), { key: 'Tab' })
    expect(composer().value).toBe('Look at @src/renderer/src/store.ts ')
  })

  it('browses outside the project once the mention looks like a path', async () => {
    await mount()
    type('See @../')
    await waitFor(() => expect(chatCompletePath).toHaveBeenCalledWith('tab-chat', '../'))
    const list = await screen.findByRole('listbox', { name: 'Files and folders' })
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(2))
    // A folder is left open so the menu carries on into it.
    fireEvent.keyDown(composer(), { key: 'Tab' })
    expect(composer().value).toBe('See @../docs/')
  })

  it('attaches a pasted image and sends it with the message', async () => {
    await mount()
    const file = new File([Uint8Array.from(atob(PIXEL_PNG), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' })
    fireEvent.paste(composer(), { clipboardData: { files: [file] } })
    await screen.findByText('shot.png')
    fireEvent.keyDown(composer(), { key: 'Enter' })
    expect(chatSend).toHaveBeenCalledWith(TAB, { text: '', images: [{ mediaType: 'image/png', data: PIXEL_PNG, name: 'shot.png' }] })
    expect(screen.queryByText('shot.png')).toBeNull()
  })

  describe('a long paste', () => {
    const long = Array.from({ length: 30 }, (_, i) => `log line ${i + 1}`).join(String.fromCharCode(10))
    const paste = (text: string): void => {
      fireEvent.paste(composer(), { clipboardData: { files: [], getData: () => text } })
    }

    it('goes in as a marker and an attachment, and is sent in full', async () => {
      await mount()
      type('See this: ')
      composer().setSelectionRange(10, 10)
      paste(long)
      await waitFor(() => expect(composer().value).toBe('See this: [Pasted text #1 +30 lines]'))
      const chips = screen.getByRole('list', { name: 'Attachments' })
      expect(within(chips).getByText('Pasted text #1 +30 lines')).toBeTruthy()
      // The hover preview shows the start of it.
      expect(within(chips).getByRole('tooltip').textContent).toContain('log line 1')
      fireEvent.keyDown(composer(), { key: 'Enter' })
      expect(chatSend).toHaveBeenCalledWith(TAB, { text: `See this: ${long}`, images: undefined })
    })

    it('leaves a short paste as text', async () => {
      await mount()
      paste('just a line')
      expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
    })

    it('goes in one Backspace, attachment and all', async () => {
      await mount()
      paste(long)
      await waitFor(() => expect(composer().value).toBe('[Pasted text #1 +30 lines]'))
      composer().setSelectionRange(composer().value.length, composer().value.length)
      fireEvent.keyDown(composer(), { key: 'Backspace' })
      expect(composer().value).toBe('')
      expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
    })

    it('goes from the text too when its attachment is removed', async () => {
      await mount()
      type('Before ')
      composer().setSelectionRange(7, 7)
      paste(long)
      await waitFor(() => expect(composer().value).toContain('[Pasted text #1'))
      fireEvent.click(screen.getByRole('button', { name: 'Remove pasted text #1' }))
      expect(composer().value).toBe('Before')
    })
  })

  it('keeps a draft across the view being torn down', async () => {
    const view = await mount()
    type('half a thought')
    view.unmount()
    await mount()
    expect(composer().value).toBe('half a thought')
  })
})

describe('the right-click menu', () => {
  const items: TurnItem[] = [
    { kind: 'user', id: 'u1', text: 'Fix the dot' },
    {
      kind: 'assistant',
      id: 'a1',
      markdown: 'The **status dot** is fixed.\n\nSee [the docs](https://example.com/docs).',
      final: true
    }
  ]

  /** Select the whole text of `el`, as a drag would. */
  function select(el: Node): void {
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  it('copies the selection, and quotes it into the reply', async () => {
    await mount({ items, turn: null })
    const strong = await screen.findByText('status dot')
    select(strong)
    fireEvent.contextMenu(strong)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Copy\s*(Ctrl|⌘)/ }))
    expect(writeClipboard).toHaveBeenCalledWith('status dot')

    select(strong)
    fireEvent.contextMenu(strong)
    fireEvent.click(screen.getByRole('menuitem', { name: /Quote in reply/ }))
    expect(composer().value).toBe('> status dot\n\n')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('offers what is under the pointer: the link, and the message as markdown', async () => {
    await mount({ items, turn: null })
    window.getSelection()?.removeAllRanges()
    const link = await screen.findByText('the docs')
    fireEvent.contextMenu(link)
    // Nothing selected: Copy stays, inert, and nothing is offered for a selection.
    expect((screen.getByRole('menuitem', { name: /^Copy\s*(Ctrl|⌘)/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('menuitem', { name: /Quote in reply/ })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy link address/ }))
    expect(writeClipboard).toHaveBeenCalledWith('https://example.com/docs')

    fireEvent.contextMenu(link)
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy message/ }))
    expect(writeClipboard).toHaveBeenLastCalledWith(items[1].kind === 'assistant' ? items[1].markdown : '')
  })

  it('leaves the composer its own menu', async () => {
    await mount({ items, turn: null })
    fireEvent.contextMenu(composer())
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('the header', () => {
  it('changes model and permission mode through the session', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Sonnet/ }))
    expect(chatSetModel).toHaveBeenCalledWith(TAB, 'sonnet')

    fireEvent.click(screen.getByRole('button', { name: 'Permission mode' }))
    expect(screen.getAllByRole('menuitemradio').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Ask first'),
      expect.stringContaining('Accept edits'),
      expect.stringContaining('Plan only'),
      expect.stringContaining('Skip permissions')
    ])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Plan only/ }))
    expect(chatSetPermissionMode).toHaveBeenCalledWith(TAB, 'plan')

    emit({ t: 'session', info: { permissionMode: 'plan', model: 'sonnet' } })
    expect(screen.getByRole('button', { name: 'Permission mode' }).textContent).toContain('Plan only')
    expect(screen.getByRole('button', { name: 'Model' }).textContent).toContain('Sonnet')
  })

  it("offers the model's effort levels and goes back to the default", async () => {
    await mount()
    const effort = (): HTMLElement => screen.getByRole('button', { name: 'Effort' })
    expect(effort().textContent).toContain('Default effort')
    fireEvent.click(effort())
    expect(screen.getAllByRole('menuitemradio').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Default effort'),
      expect.stringContaining('Low'),
      expect.stringContaining('Medium'),
      expect.stringContaining('High'),
      expect.stringContaining('Extra high'),
      expect.stringContaining('Max')
    ])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Extra high/ }))
    expect(chatSetEffort).toHaveBeenCalledWith(TAB, 'xhigh')

    emit({ t: 'session', info: { effort: 'xhigh' } })
    expect(effort().textContent).toContain('Extra high')
    fireEvent.click(effort())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Default effort/ }))
    expect(chatSetEffort).toHaveBeenLastCalledWith(TAB, null)

    // A model without effort levels has no effort picker.
    emit({ t: 'session', info: { model: 'haiku' } })
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull()
  })

  it('shows only the controls the driver supports', async () => {
    const caps = {
      ...fixtureSnapshot().session.capabilities,
      setModel: false,
      setEffort: false,
      setPermissionMode: false,
      interrupt: false,
      terminalView: false
    }
    await mount({ session: { ...fixtureSnapshot().session, capabilities: caps }, turn: { turnId: 't', state: 'running' } })
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Permission mode' })).toBeNull()
    expect(screen.queryByTitle('Stop the agent')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Switch to terminal view' })).toBeNull()
  })

  it('offers Stop only while a turn runs', async () => {
    await mount()
    expect(screen.queryByTitle('Stop the agent')).toBeNull()
    emit({ t: 'turn', turnId: 'turn-2', state: 'running' })
    fireEvent.click(screen.getAllByTitle('Stop the agent')[0])
    expect(chatInterrupt).toHaveBeenCalledWith(TAB)
  })

  it('reports usage, and labels cost as an estimate on a subscription', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Usage and session details' }))
    const details = screen.getByRole('dialog', { name: 'Usage and session details' })
    expect(details.textContent).toContain('84.2k of 200k tokens (42%)')
    expect(details.textContent).toContain('5-hour window')
    expect(details.textContent).toContain('37% used')
    expect(details.textContent).toContain('est. $0.41')
    expect(details.textContent).toContain('An estimate at API prices')
    expect(details.textContent).toContain('Subscription')

    emit({ t: 'session', info: { billing: 'api-key', apiKeyLast4: '9f2c' } })
    expect(details.textContent).toContain('API key ending 9f2c')
    expect(details.textContent).not.toContain('est.')
  })

  it('says when the usage limit is reached', async () => {
    await mount()
    emit({ t: 'session', info: { rateLimit: { status: 'rejected', type: 'five_hour' } } })
    expect(screen.getByRole('button', { name: 'Usage and session details' }).textContent).toContain('Limit reached')
  })
})

describe('switching to the terminal', () => {
  it('asks main to switch, and asks the user first when a turn is running', async () => {
    await mount()
    render(<ViewSwitchPrompt pane={worktree.panes[0]} />)
    viewSwitch = { ok: false, reason: 'busy' }
    fireEvent.click(screen.getByRole('button', { name: 'Switch to terminal view' }))
    expect(chatSetView).toHaveBeenCalledWith(TAB, 'terminal', false)
    const prompt = await screen.findByRole('alertdialog')
    expect(prompt.textContent).toContain('Interrupt it and switch to the terminal?')
    // The safe answer has the keyboard.
    expect(document.activeElement?.textContent).toBe('Keep it running')

    viewSwitch = { ok: true }
    fireEvent.click(within(prompt).getByRole('button', { name: 'Interrupt and switch' }))
    expect(chatSetView).toHaveBeenLastCalledWith(TAB, 'terminal', true)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('says why when the switch is refused', async () => {
    await mount()
    render(<ViewSwitchPrompt pane={worktree.panes[0]} />)
    viewSwitch = { ok: false, reason: 'unsupported', message: 'This agent cannot resume a session in a terminal.' }
    fireEvent.click(screen.getByRole('button', { name: 'Switch to terminal view' }))
    const prompt = await screen.findByRole('alertdialog')
    expect(prompt.textContent).toContain('This agent cannot resume a session in a terminal.')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('setup problems', () => {
  it('says what is wrong and what to do, blocks the composer, and offers the terminal', async () => {
    setup = { agentId: 'claude', ok: false, stage: 'logged_out', message: 'Run `claude` and use /login to sign in.', checkedAt: 0 }
    await mount({ items: [], turn: null })
    const problem = await screen.findByRole('alert')
    expect(problem.textContent).toContain('The agent is not signed in')
    expect(problem.textContent).toContain('Run `claude` and use /login to sign in.')
    expect(composer().disabled).toBe(true)
    expect(screen.queryByText(/Ask Claude to work in/)).toBeNull()

    fireEvent.click(within(problem).getByRole('button', { name: 'Open in terminal' }))
    expect(chatSetView).toHaveBeenCalledWith(TAB, 'terminal', false)

    setup = { agentId: 'claude', ok: true, stage: 'ok', message: '', checkedAt: 1 }
    fireEvent.click(within(problem).getByRole('button', { name: 'Check again' }))
    expect(agentSetupCheck).toHaveBeenLastCalledWith('claude', true)
    await waitFor(() => expect(composer().disabled).toBe(false))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers a retry when the conversation cannot be loaded', async () => {
    const chatSnapshot = vi.fn().mockRejectedValueOnce(new Error('chat is not running for this tab'))
    chatSnapshot.mockResolvedValue(fixtureSnapshot())
    ;(window.orbital as unknown as { chatSnapshot: unknown }).chatSnapshot = chatSnapshot
    render(<ChatView tab={tab} active />)
    const problem = await screen.findByRole('alert')
    expect(problem.textContent).toContain('The conversation could not be loaded')
    expect(problem.textContent).toContain('chat is not running for this tab')
    fireEvent.click(within(problem).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText(/Found it\./)).toBeTruthy())
  })
})

describe('find in conversation', () => {
  const openFind = (): HTMLInputElement => {
    fireEvent.keyDown(screen.getByRole('log'), { key: 'f', ctrlKey: true })
    return screen.getByRole('textbox', { name: 'Find in conversation' }) as HTMLInputElement
  }

  it('opens on Ctrl+F, counts across the conversation, steps with Enter and closes on Escape', async () => {
    await mount()
    const input = openFind()
    fireEvent.change(input, { target: { value: 'driver' } })
    const total = fixtureItems.reduce((n, i) => n + (JSON.stringify(i).toLowerCase().split('driver').length - 1), 0)
    expect(total).toBeGreaterThan(2)
    await waitFor(() => expect(screen.getByTestId('chat-find-count').textContent).toMatch(/^1 of \d+$/))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('chat-find-count').textContent).toMatch(/^2 of \d+$/)
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(screen.getByTestId('chat-find-count').textContent).toMatch(/^1 of \d+$/)

    fireEvent.change(input, { target: { value: 'no such words' } })
    await waitFor(() => expect(screen.getByTestId('chat-find-count').textContent).toBe('no results'))
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('search')).toBeNull()
  })

  it('opens the folded row a hit is inside, and whatever that row is nested under', async () => {
    await mount()
    expect(screen.queryByText(/AssertionError/)).toBeNull()
    const input = openFind()
    fireEvent.change(input, { target: { value: 'AssertionError' } })
    await waitFor(() => expect(screen.getByText(/AssertionError: expected/)).toBeTruthy())

    fireEvent.change(input, { target: { value: 'src/main/tabs.ts' } })
    await waitFor(() => expect(screen.getByRole('button', { name: /Read.*src\/main\/tabs\.ts/ })).toBeTruthy())
    // Closing find folds them back.
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /Read.*src\/main\/tabs\.ts/ })).toBeNull())
  })

  it('moves the window to a hit far above it, without mounting everything in between', async () => {
    await mount({ items: longHistory(200) })
    const row = (id: string): Element | null => document.querySelector(`[data-item-id="${id}"]`)
    expect(row('la30')).toBeNull()
    const input = openFind()
    fireEvent.change(input, { target: { value: 'Answer 30 ' } })
    await waitFor(() => expect(row('la30')?.textContent).toContain('Answer 30 mentions'))
    // A window around the hit: neither the top of the history nor its tail.
    expect(row('lu0')).toBeNull()
    expect(row('la199')).toBeNull()
    expect(document.querySelectorAll('[data-item-id]').length).toBeLessThan(120)
    expect(screen.getByRole('button', { name: /Show later messages/ })).toBeTruthy()

    // The way back to the tail is always there while the tail is not on the page.
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }))
    expect(row('la199')).toBeTruthy()
    expect(row('la30')).toBeNull()
  })

  it('grows the window to a hit just above it', async () => {
    await mount({ items: longHistory(60) })
    const row = (id: string): Element | null => document.querySelector(`[data-item-id="${id}"]`)
    // 180 blocks, the last 60 mounted: block 119 (la39) is one above the window.
    expect(row('la39')).toBeNull()
    fireEvent.change(openFind(), { target: { value: 'Answer 39 ' } })
    await waitFor(() => expect(row('la39')).toBeTruthy())
    expect(row('la59')).toBeTruthy()
  })
})

describe('message actions', () => {
  const forkable = { ...fixtureSnapshot().session, capabilities: { ...fixtureSnapshot().session.capabilities, fork: true } }
  const items: TurnItem[] = [
    { kind: 'user', id: 'u1', text: 'What is in src?' },
    { kind: 'assistant', id: 'a1', markdown: 'Mostly **TypeScript**.', final: true },
    { kind: 'user', id: 'u2', text: 'Rewrite it all in Rust' }
  ]

  it('copies a message you sent, and a reply', async () => {
    await mount({ items })
    const copies = screen.getAllByRole('button', { name: 'Copy message' })
    expect(copies).toHaveLength(3)
    fireEvent.click(copies[0])
    expect(writeClipboard).toHaveBeenCalledWith('What is in src?')
    fireEvent.click(copies[1])
    expect(writeClipboard).toHaveBeenLastCalledWith('Mostly **TypeScript**.')
  })

  it('forks from a reply into a new tab, when the agent can', async () => {
    const chatFork = vi.fn(async () => 'tab-2')
    vi.stubGlobal('orbital', { ...window.orbital, chatFork })
    await mount({ items, session: forkable })
    fireEvent.click(screen.getByRole('button', { name: 'Fork from here' }))
    await waitFor(() => expect(chatFork).toHaveBeenCalledWith(TAB, 'a1'))
  })

  it('offers no fork to an agent that can’t, and says why a fork failed', async () => {
    await mount({ items })
    expect(screen.queryByRole('button', { name: 'Fork from here' })).toBeNull()
    cleanup()
    vi.stubGlobal('orbital', { ...window.orbital, chatFork: vi.fn(async () => Promise.reject(new Error("Error invoking remote method 'chat:fork': Error: Couldn’t find that reply"))) })
    await mount({ items, session: forkable })
    fireEvent.click(screen.getByRole('button', { name: 'Fork from here' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t find that reply')
  })

  it('edits a stopped message: takes it back and puts its words in the composer', async () => {
    const chatRewind = vi.fn(async () => ({ text: 'Rewrite it all in Rust' }))
    vi.stubGlobal('orbital', { ...window.orbital, chatRewind })
    await mount({ items, session: forkable, turn: { turnId: 'turn-1', state: 'interrupted' } })
    // Only the last message, the one the stopped turn ran on.
    expect(screen.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }))
    await waitFor(() => expect(chatRewind).toHaveBeenCalledWith(TAB, 'u2'))
    await waitFor(() => expect(composer().value).toBe('Rewrite it all in Rust'))
  })

  it('deletes a stopped message, and offers neither after a turn that finished', async () => {
    const chatRewind = vi.fn(async () => ({ text: 'Rewrite it all in Rust' }))
    vi.stubGlobal('orbital', { ...window.orbital, chatRewind })
    await mount({ items, session: forkable, turn: { turnId: 'turn-1', state: 'error', error: 'boom' } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete message' }))
    await waitFor(() => expect(chatRewind).toHaveBeenCalledWith(TAB, 'u2'))
    expect(composer().value).toBe('')
    cleanup()
    await mount({ items, session: forkable })
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete message' })).toBeNull()
  })
})
