// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '@shared/types'
import type { Wizard, WizardDefinition } from '@shared/wizard'

const hoisted = vi.hoisted(() => ({
  wizard: null as Wizard | null,
  revised: [] as WizardDefinition[],
  assist: [] as [string, string | undefined][],
  worktree: null as unknown,
  terminalText: vi.fn((_id: string, _n: number) => 'PS> ./setup.ps1\nAccess denied')
}))

vi.mock('./services/wizards', () => ({
  wizards: () => ({
    get: (id: string) => (hoisted.wizard?.id === id ? hoisted.wizard : null),
    status: (id: string) => `Wizard ${id}: 0 of 2 steps done`,
    revise: (id: string, def: WizardDefinition) => {
      hoisted.revised.push(def)
      return { ok: true, value: { ...hoisted.wizard!, id, definition: def } }
    },
    setAssistSession: (id: string, sessionId: string | undefined) => hoisted.assist.push([id, sessionId])
  })
}))
vi.mock('./runtime', () => ({
  runtime: { terminals: { text: hoisted.terminalText }, broadcastState: vi.fn() },
  tables: { worktrees: { get: () => hoisted.worktree }, tabs: { get: () => undefined } }
}))
vi.mock('./services/agents/chat/fork', () => ({ forkConversation: vi.fn() }))
vi.mock('./services/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }))

import { editWizardStep, noteWizardChatSession, wizardChatContext, wizardChatGuidance, wizardEmbeds, wizardTerminalText } from './wizard-assist'

const tab = (id: string, config: Tab['config'], type: Tab['type'] = 'agent'): Tab => ({
  id,
  worktreeId: 'w1',
  paneId: 'p1',
  type,
  status: 'idle',
  position: 0,
  config
})
const chat = tab('c1', { view: 'chat', embed: { wizardId: 'wiz-1', role: 'chat' } })
const terminal = tab('t1', { embed: { wizardId: 'wiz-1', role: 'terminal' } }, 'terminal')
const otherWizards = tab('c2', { view: 'chat', embed: { wizardId: 'wiz-2', role: 'chat' } })

beforeEach(() => {
  hoisted.revised = []
  hoisted.assist = []
  hoisted.wizard = {
    id: 'wiz-1',
    worktreeId: 'w1',
    chatTabId: 'origin',
    createdAt: 0,
    definition: {
      title: 'Set up the runner',
      steps: [
        {
          id: 'script',
          title: 'Run the setup script',
          body: 'Registers the runner.',
          commands: [{ label: 'Setup', command: './setup.ps1' }],
          checklist: ['Admin shell', 'Token copied']
        },
        { id: 'verify', title: 'Check it shows up' }
      ]
    },
    state: { current: 0, steps: { script: { checked: [1], notes: 'Tried twice' } }, values: {}, secretsSet: {}, writes: {}, updatedAt: 1 }
  }
  hoisted.worktree = { id: 'w1', panes: [{ id: 'p1', tabs: [], embedded: [chat, terminal, otherWizards] }] }
})

describe('a wizard’s own chat', () => {
  it('finds the tabs embedded in a wizard, and only that wizard’s', () => {
    expect(wizardEmbeds('w1', 'wiz-1').map((t) => t.id)).toEqual(['c1', 't1'])
  })

  it('tells the agent the step on screen, what is ticked, and the progress', () => {
    const text = wizardChatContext(chat)!
    expect(text).toContain('Wizard "Set up the runner" (id wiz-1)')
    expect(text).toContain('Step 1 of 2: Run the setup script (script)')
    expect(text).toContain('Command (Setup): ./setup.ps1')
    expect(text).toContain('[ ] Admin shell')
    expect(text).toContain('[x] Token copied')
    expect(text).toContain('Their notes: Tried twice')
    expect(text).toContain('Wizard wiz-1: 0 of 2 steps done')

    hoisted.wizard!.state.current = 2
    expect(wizardChatContext(chat)).toContain('They are on the summary page.')
  })

  it('adds nothing for any other chat', () => {
    const plain = tab('x', { view: 'chat' })
    expect(wizardChatContext(plain)).toBeNull()
    expect(wizardChatGuidance(plain)).toBeNull()
    expect(wizardChatGuidance(chat)).toContain('wizard_terminal')
  })

  it('reads the wizard’s terminal, within bounds', () => {
    expect(wizardTerminalText('w1', 'wiz-1')).toContain('Access denied')
    expect(hoisted.terminalText).toHaveBeenLastCalledWith('t1', 120)
    wizardTerminalText('w1', 'wiz-1', 50_000)
    expect(hoisted.terminalText).toHaveBeenLastCalledWith('t1', 1000)
    expect(wizardTerminalText('w1', 'wiz-3')).toBeNull()
  })

  it('edits one step and keeps the rest of the wizard', () => {
    editWizardStep('wiz-1', 'script', { commands: [{ command: 'pwsh -ExecutionPolicy Bypass ./setup.ps1' }] })
    const [def] = hoisted.revised
    expect(def.steps[0]).toMatchObject({ id: 'script', title: 'Run the setup script', commands: [{ command: 'pwsh -ExecutionPolicy Bypass ./setup.ps1' }] })
    expect(def.steps[1]).toEqual({ id: 'verify', title: 'Check it shows up' })
    expect(() => editWizardStep('wiz-1', 'nope', { title: 'x' })).toThrow(/no step nope/)
  })

  it('keeps the chat’s session on the wizard, and nobody else’s', () => {
    noteWizardChatSession(chat, 'sess-2')
    noteWizardChatSession(terminal, 'sess-3')
    noteWizardChatSession(tab('x', { view: 'chat' }), 'sess-4')
    expect(hoisted.assist).toEqual([['wiz-1', 'sess-2']])
  })
})
