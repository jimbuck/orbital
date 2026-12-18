import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Tab } from '@shared/types'
import type { WizardDefinition, WizardState, WizardStatePatch, WizardView, WizardWrite } from '@shared/wizard'
import { useStore } from '@renderer/store'
import WizardTab from './WizardTab'

// The wizard's chat and terminal are their own components; here they only have to be shown the right tab.
vi.mock('../chat/ChatView', () => ({
  default: ({ tab }: { tab: Tab }) => <div data-testid="chat-view" data-tab={tab.id} />
}))
vi.mock('../TerminalTab', () => ({
  default: ({ tab }: { tab: Tab }) => <div data-testid="terminal-view" data-tab={tab.id} />
}))
const addToComposer = vi.fn()
vi.mock('../chat/Composer', () => ({ addToComposer: (...args: unknown[]) => addToComposer(...args) }))

// The markdown renderer is the chat's business; here it only has to be handed the right text.
vi.mock('../chat/ChatMarkdown', () => ({
  ChatMarkdown: ({ markdown, tabId }: { markdown: string; tabId: string }) => (
    <div data-testid="markdown" data-tab={tabId}>
      {markdown}
    </div>
  )
}))

const SECRET = 'sk_test_do-not-leak'

const definition: WizardDefinition = {
  title: 'Set up Stripe',
  summary: 'Creates the test keys and stores them.',
  steps: [
    {
      id: 'account',
      title: 'Open the dashboard',
      body: 'Sign in before anything else.',
      links: [{ label: 'Stripe dashboard', url: 'https://dashboard.stripe.com/test/apikeys' }],
      commands: [{ label: 'Check the CLI', command: 'stripe --version' }],
      checklist: ['Signed in', 'Test mode is on']
    },
    {
      id: 'keys',
      title: 'Copy the API keys',
      fields: [
        { name: 'STRIPE_PUBLISHABLE_KEY', label: 'Publishable key', pattern: '^pk_test_', env: true, githubVariable: true },
        {
          name: 'STRIPE_SECRET_KEY',
          label: 'Secret key',
          help: 'Starts with sk_test_.',
          secret: true,
          pattern: '^sk_test_',
          env: true,
          githubSecret: true
        }
      ]
    },
    { id: 'rotate', title: 'Roll the old key', confirm: 'I understand the old key stops working at once.' }
  ]
}

const wizardTab: Tab = {
  id: 'T1',
  worktreeId: 'w1',
  paneId: 'pane1',
  type: 'wizard',
  status: null,
  position: 0,
  config: { wizardId: 'wiz-1' }
}

type Bridge = Record<string, ReturnType<typeof vi.fn>>

/**
 * A stand-in for main's wizard service: it keeps one wizard, applies patches
 * the way main does, and "writes" on completion, failing the writes named in
 * `failing`.
 */
function fakeMain(state: Partial<WizardState> = {}, over: Partial<WizardView> = {}) {
  let clock = 1000
  const wizard: WizardView = {
    id: 'wiz-1',
    worktreeId: 'w1',
    chatTabId: 'chat1',
    createdAt: 0,
    definition,
    state: { current: -1, steps: {}, values: {}, secretsSet: {}, writes: {}, updatedAt: clock, ...state },
    envFile: '.env',
    envValues: {},
    ...over
  }
  const listeners = new Set<(id: string) => void>()
  const failing = new Map<string, string>()
  const snapshot = (): WizardView => JSON.parse(JSON.stringify(wizard)) as WizardView
  const save = (): WizardView => {
    wizard.state.updatedAt = ++clock
    for (const fn of listeners) fn(wizard.id)
    return snapshot()
  }
  const nextOpen = (): number => {
    const at = wizard.definition.steps.findIndex((s) => !wizard.state.steps[s.id]?.doneAt && !wizard.state.steps[s.id]?.skipped)
    return at === -1 ? wizard.definition.steps.length : at
  }

  const bridge: Bridge = {
    wizardView: vi.fn(async () => snapshot()),
    wizardPatch: vi.fn(async (_id: string, patch: WizardStatePatch) => {
      const s = wizard.state
      if (typeof patch.current === 'number') s.current = patch.current
      if (patch.step) {
        const st = (s.steps[patch.step.id] ??= {})
        if (patch.step.checked) st.checked = patch.step.checked
        if (typeof patch.step.confirmed === 'boolean') st.confirmed = patch.step.confirmed
        if (patch.step.visited) st.visited = [...new Set([...(st.visited ?? []), ...patch.step.visited])]
        if (typeof patch.step.notes === 'string') st.notes = patch.step.notes
      }
      if (patch.values) Object.assign(s.values, patch.values)
      if (patch.reopen) {
        delete s.finishedAt
        s.current = -1
      }
      return save()
    }),
    wizardComplete: vi.fn(async (_id: string, stepId: string, inputs: Record<string, string>) => {
      const step = wizard.definition.steps.find((x) => x.id === stepId)
      if (!step) throw new Error('no such step')
      for (const field of step.fields ?? []) {
        const value = inputs[field.name]
        if (!value) continue
        if (!field.secret) wizard.state.values[field.name] = value
        else wizard.state.secretsSet[field.name] = clock
        const kinds: WizardWrite['kind'][] = []
        if (field.env) kinds.push('env')
        if (field.githubSecret) kinds.push('github-secret')
        if (field.githubVariable) kinds.push('github-variable')
        for (const kind of kinds) {
          const key = `${kind}:${field.name}`
          const error = failing.get(key)
          wizard.state.writes[key] = { kind, name: field.name, ok: !error, at: clock, ...(error ? { error } : {}) }
        }
      }
      wizard.state.steps[stepId] = { ...wizard.state.steps[stepId], doneAt: clock }
      wizard.state.current = nextOpen()
      return save()
    }),
    wizardSkip: vi.fn(async (_id: string, stepId: string) => {
      wizard.state.steps[stepId] = { ...wizard.state.steps[stepId], skipped: true }
      wizard.state.current = nextOpen()
      return save()
    }),
    wizardTellAgent: vi.fn(async () => undefined),
    onWizardChanged: vi.fn((cb: (id: string) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }),
    openExternal: vi.fn(async () => undefined),
    writeClipboard: vi.fn()
  }
  return {
    bridge,
    wizard,
    failing,
    /** Change the wizard behind the tab's back, as the agent revising it does. */
    change(fn: (w: WizardView) => void): void {
      fn(wizard)
      save()
    },
    emit: (id: string): void => listeners.forEach((fn) => fn(id))
  }
}

/** Let timers up to `ms` fire, and every promise they and the bridge left behind settle. */
async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

const stepDone = (at = 5): WizardState['steps'][string] => ({ doneAt: at })

describe('WizardTab', () => {
  let main: ReturnType<typeof fakeMain>

  function install(state: Partial<WizardState> = {}, over: Partial<WizardView> = {}): void {
    main = fakeMain(state, over)
    vi.stubGlobal('orbital', main.bridge)
  }

  async function mount(active = true): Promise<ReturnType<typeof render>> {
    const view = render(<WizardTab tab={wizardTab} active={active} />)
    await settle()
    return view
  }

  const nav = (): HTMLElement => screen.getByRole('navigation', { name: 'Wizard steps' })
  const heading = (name: string | RegExp): HTMLElement => screen.getByRole('heading', { level: 1, name })
  const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement
  const field = (label: string): HTMLInputElement => screen.getByLabelText(label) as HTMLInputElement
  const type = (label: string, value: string): void => {
    fireEvent.change(field(label), { target: { value } })
  }
  const patches = (): WizardStatePatch[] => main.bridge.wizardPatch.mock.calls.map((c) => c[1] as WizardStatePatch)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /* ---- The opening page ------------------------------------------------------ */

  it('opens on the title, the summary and the steps, and Start goes to the first step', async () => {
    install()
    await mount()
    expect(main.bridge.wizardView).toHaveBeenCalledWith('wiz-1')
    expect(heading('Set up Stripe')).toBeTruthy()
    expect(screen.getByTestId('markdown').textContent).toBe('Creates the test keys and stores them.')
    expect(screen.getByTestId('markdown').getAttribute('data-tab')).toBe('T1')
    const steps = within(screen.getByRole('list', { name: 'Steps' }))
    expect(steps.getByText('Copy the API keys')).toBeTruthy()
    expect(steps.getByText('2 values to enter')).toBeTruthy()

    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('0')
    expect(bar.getAttribute('aria-valuemax')).toBe('3')
    expect(within(nav()).getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBe('step')

    fireEvent.click(button('Start'))
    await settle()
    expect(patches()).toEqual([{ current: 0 }])
    expect(heading('Open the dashboard')).toBeTruthy()
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(within(nav()).getByRole('button', { name: 'Step 1: Open the dashboard, to do' }).getAttribute('aria-current')).toBe('step')
  })

  it('offers to continue where you left off once there is progress', async () => {
    install({ steps: { account: stepDone() } })
    await mount()
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1')
    expect(within(nav()).getByText('1 of 3 done')).toBeTruthy()
    fireEvent.click(button('Continue where you left off'))
    await settle()
    expect(patches()).toEqual([{ current: 1 }])
    expect(heading('Copy the API keys')).toBeTruthy()
  })

  it('comes back on the step it was left on', async () => {
    install({ current: 1, steps: { account: stepDone() }, values: { STRIPE_PUBLISHABLE_KEY: 'pk_test_draft' } })
    await mount()
    expect(heading('Copy the API keys')).toBeTruthy()
    expect(field('Publishable key').value).toBe('pk_test_draft')
    expect(within(nav()).getByRole('button', { name: 'Step 1: Open the dashboard, done' })).toBeTruthy()
  })

  it('jumps to any step from the outline', async () => {
    install()
    await mount()
    fireEvent.click(within(nav()).getByRole('button', { name: /^Step 3: Roll the old key/ }))
    await settle()
    expect(patches()).toEqual([{ current: 2 }])
    expect(heading('Roll the old key')).toBeTruthy()
  })

  /* ---- A step's own progress --------------------------------------------------- */

  it('opens a link in the browser and remembers it was opened; ticks are kept too', async () => {
    install({ current: 0 })
    await mount()
    fireEvent.click(button(/^Stripe dashboard/))
    await settle()
    expect(main.bridge.openExternal).toHaveBeenCalledWith('https://dashboard.stripe.com/test/apikeys')
    expect(screen.getByText('Opened')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('Test mode is on'))
    await settle()
    expect(patches()).toEqual([
      { step: { id: 'account', visited: ['https://dashboard.stripe.com/test/apikeys'] } },
      { step: { id: 'account', checked: [1] } }
    ])
    expect((screen.getByLabelText('Test mode is on') as HTMLInputElement).checked).toBe(true)

    fireEvent.click(button('Copy the command: Check the CLI'))
    expect(main.bridge.writeClipboard).toHaveBeenCalledWith('stripe --version')
  })

  it('saves notes a moment after typing stops', async () => {
    install({ current: 0 })
    await mount()
    fireEvent.click(button('Notes'))
    fireEvent.change(screen.getByLabelText('Notes for this step'), { target: { value: 'Using the acme-test account' } })
    await settle(200)
    expect(patches()).toEqual([])
    await settle(600)
    expect(patches()).toEqual([{ step: { id: 'account', notes: 'Using the acme-test account' } }])
  })

  /* ---- Fields and secrets ------------------------------------------------------ */

  it('saves a plain field as a draft, and never sends a secret through a patch', async () => {
    install({ current: 1 })
    await mount()
    const secret = field('Secret key')
    expect(secret.type).toBe('password')
    expect(field('Publishable key').type).toBe('text')

    type('Publishable key', 'pk_test_123')
    type('Secret key', SECRET)
    fireEvent.blur(secret)
    await settle(2000)

    expect(patches()).toEqual([{ values: { STRIPE_PUBLISHABLE_KEY: 'pk_test_123' } }])
    expect(JSON.stringify(main.bridge.wizardPatch.mock.calls)).not.toContain(SECRET)
    expect(JSON.stringify(main.wizard.state)).not.toContain(SECRET)

    // Moving to another step and back keeps what was typed, still without saving it anywhere.
    fireEvent.click(button('Back'))
    await settle()
    fireEvent.click(button('Skip'))
    await settle(2000)
    expect(field('Secret key').value).toBe(SECRET)
    expect(JSON.stringify(main.bridge.wizardPatch.mock.calls)).not.toContain(SECRET)

    fireEvent.click(button('Show Secret key'))
    expect(field('Secret key').type).toBe('text')
    fireEvent.click(button('Hide Secret key'))
    expect(field('Secret key').type).toBe('password')
  })

  it('says where each value goes, and what the env file already holds', async () => {
    install({ current: 1 }, { envValues: { STRIPE_PUBLISHABLE_KEY: 'pk_test_env', STRIPE_SECRET_KEY: null } })
    await mount()
    expect(field('Publishable key').value).toBe('pk_test_env')
    expect(screen.getByText('Already in .env')).toBeTruthy()
    expect(screen.getByText('Already in .env: leave blank to keep')).toBeTruthy()
    expect(field('Secret key').value).toBe('')
    expect(screen.getByText('GitHub secret')).toBeTruthy()
    expect(screen.getByText('GitHub variable')).toBeTruthy()
    expect(screen.getAllByText('.env')).toHaveLength(2)
    expect(screen.getByText('Saves 2 values to .env, 1 GitHub secret and 1 GitHub variable')).toBeTruthy()
  })

  it('warns when git does not ignore the env file', async () => {
    install({ current: 1 }, { envIgnored: false })
    await mount()
    expect(screen.getByRole('note', { name: 'Warning' }).textContent).toMatch(/Git does not ignore \.env.*could be committed/)
  })

  it('checks a pattern before sending anything', async () => {
    install({ current: 1 })
    await mount()
    type('Publishable key', 'sk_live_oops')
    fireEvent.blur(field('Publishable key'))
    expect(screen.getByText("Doesn't match the expected format (^pk_test_).")).toBeTruthy()
    expect(field('Publishable key').getAttribute('aria-invalid')).toBe('true')

    fireEvent.click(button('Save & continue'))
    await settle()
    expect(main.bridge.wizardComplete).not.toHaveBeenCalled()
    // The secret was left empty: completing says it is needed.
    expect(screen.getByText('Needed to complete this step.')).toBeTruthy()
  })

  /* ---- Completing ------------------------------------------------------------ */

  it('completes a step with what was entered and moves on', async () => {
    install({ current: 1, steps: { account: stepDone() } })
    await mount()
    type('Publishable key', ' pk_test_123 ')
    type('Secret key', SECRET)
    fireEvent.click(button('Save & continue'))
    await settle()
    expect(main.bridge.wizardComplete).toHaveBeenCalledWith('wiz-1', 'keys', {
      STRIPE_PUBLISHABLE_KEY: 'pk_test_123',
      STRIPE_SECRET_KEY: SECRET
    })
    expect(heading('Roll the old key')).toBeTruthy()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2')
  })

  it('completes on Ctrl+Enter, showing it is busy until main answers', async () => {
    install({ current: 1 })
    await mount()
    let answer: (view: WizardView) => void = () => {}
    main.bridge.wizardComplete.mockImplementationOnce(
      () =>
        new Promise<WizardView>((resolve) => {
          answer = resolve
        })
    )
    type('Publishable key', 'pk_test_123')
    type('Secret key', SECRET)
    fireEvent.keyDown(field('Secret key'), { key: 'Enter', ctrlKey: true })
    await settle()
    expect(main.bridge.wizardComplete).toHaveBeenCalledTimes(1)
    expect(button('Save & continue').disabled).toBe(true)
    expect(field('Secret key').closest('fieldset')?.disabled).toBe(true)

    // A second press while it is on its way does nothing.
    fireEvent.keyDown(field('Secret key'), { key: 'Enter', ctrlKey: true })
    expect(main.bridge.wizardComplete).toHaveBeenCalledTimes(1)

    main.wizard.state.steps.keys = { doneAt: 9 }
    main.wizard.state.current = 0
    main.wizard.state.updatedAt += 1
    answer(JSON.parse(JSON.stringify(main.wizard)) as WizardView)
    await settle()
    expect(heading('Open the dashboard')).toBeTruthy()
  })

  it('shows why main refused to complete the step, and stays on it', async () => {
    install({ current: 1 })
    await mount()
    main.bridge.wizardComplete.mockRejectedValueOnce(
      new Error("Error invoking remote method 'wizard:complete': Error: Secret key doesn't look right (expected ^sk_test_).")
    )
    type('Publishable key', 'pk_test_123')
    type('Secret key', SECRET)
    fireEvent.click(button('Save & continue'))
    await settle()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe("Secret key doesn't look right (expected ^sk_test_).")
    expect(heading('Copy the API keys')).toBeTruthy()
    // What was typed is still there to correct.
    expect(field('Secret key').value).toBe(SECRET)
    expect(button('Save & continue').disabled).toBe(false)

    type('Secret key', `${SECRET}2`)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stays on a step whose write failed and says which one', async () => {
    install({ current: 1, steps: { account: stepDone() } })
    await mount()
    main.failing.set('github-secret:STRIPE_SECRET_KEY', 'gh: not logged in. Set it by hand: gh secret set STRIPE_SECRET_KEY')
    type('Publishable key', 'pk_test_123')
    type('Secret key', SECRET)
    fireEvent.click(button('Save & continue'))
    await settle()

    expect(heading('Copy the API keys')).toBeTruthy()
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText("One value wasn't saved")).toBeTruthy()
    expect(alert.textContent).toContain('STRIPE_SECRET_KEY to GitHub secret: gh: not logged in.')
    expect(within(nav()).getByRole('button', { name: 'Step 2: Copy the API keys, done, with a write that failed' })).toBeTruthy()
    // The value that didn't land is kept for another try; the step can be saved again.
    expect(field('Secret key').value).toBe(SECRET)
    expect(button('Save again')).toBeTruthy()
    expect(main.wizard.state.current).toBe(1)
  })

  it('keeps an irreversible step locked until its statement is ticked', async () => {
    install({ current: 2 })
    await mount()
    expect(button('Complete step').disabled).toBe(true)
    expect(screen.getByText('Tick the confirmation to go on')).toBeTruthy()
    fireEvent.keyDown(heading('Roll the old key'), { key: 'Enter', ctrlKey: true })
    expect(main.bridge.wizardComplete).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('I understand the old key stops working at once.'))
    await settle()
    expect(patches()).toEqual([{ step: { id: 'rotate', confirmed: true } }])
    expect(button('Complete step').disabled).toBe(false)
    fireEvent.click(button('Complete step'))
    await settle()
    expect(main.bridge.wizardComplete).toHaveBeenCalledWith('wiz-1', 'rotate', {})
  })

  it('skips a step', async () => {
    install({ current: 0 })
    await mount()
    fireEvent.click(button('Skip'))
    await settle()
    expect(main.bridge.wizardSkip).toHaveBeenCalledWith('wiz-1', 'account')
    expect(heading('Copy the API keys')).toBeTruthy()
    expect(within(nav()).getByRole('button', { name: 'Step 1: Open the dashboard, skipped' })).toBeTruthy()
  })

  /* ---- The summary ----------------------------------------------------------- */

  const finished = (): Partial<WizardState> => ({
    current: 3,
    finishedAt: 50,
    steps: { account: { skipped: true }, keys: stepDone(), rotate: stepDone() },
    values: { STRIPE_PUBLISHABLE_KEY: 'pk_test_123' },
    secretsSet: { STRIPE_SECRET_KEY: 40 },
    writes: {
      'env:STRIPE_PUBLISHABLE_KEY': { kind: 'env', name: 'STRIPE_PUBLISHABLE_KEY', ok: true, at: 40 },
      'github-variable:STRIPE_PUBLISHABLE_KEY': { kind: 'github-variable', name: 'STRIPE_PUBLISHABLE_KEY', ok: true, at: 40 },
      'env:STRIPE_SECRET_KEY': { kind: 'env', name: 'STRIPE_SECRET_KEY', ok: true, at: 40 },
      'github-secret:STRIPE_SECRET_KEY': {
        kind: 'github-secret',
        name: 'STRIPE_SECRET_KEY',
        ok: false,
        error: 'gh: not logged in. Set it by hand: gh secret set STRIPE_SECRET_KEY',
        at: 40
      }
    }
  })

  it('lists what failed or was skipped as still to do, with the way back to each step', async () => {
    install(finished())
    await mount()
    expect(heading('Finished, with 2 things still to do by hand')).toBeTruthy()
    const counts = within(screen.getByRole('list', { name: 'Steps by status' }))
    expect(counts.getByText('2 done')).toBeTruthy()
    expect(counts.getByText('1 skipped')).toBeTruthy()

    const todo = within(screen.getByRole('region', { name: 'Still to do' }))
    expect(todo.getByText('Step 1: Open the dashboard')).toBeTruthy()
    expect(todo.getByText('Skipped')).toBeTruthy()
    expect(todo.getByText('STRIPE_SECRET_KEY was not saved to GitHub secret')).toBeTruthy()
    expect(todo.getByText('gh: not logged in. Set it by hand: gh secret set STRIPE_SECRET_KEY')).toBeTruthy()

    // What did get written: the env file's lines (the secret blanked) and the GitHub variable.
    const env = within(screen.getByRole('region', { name: 'Saved to .env' }))
    expect(env.getByText('pk_test_123')).toBeTruthy()
    expect(env.getByText('STRIPE_SECRET_KEY')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'GitHub variables set' })).getByText('STRIPE_PUBLISHABLE_KEY')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'GitHub secrets set' })).toBeNull()

    fireEvent.click(todo.getByRole('button', { name: 'Go to step 2: Copy the API keys' }))
    await settle()
    expect(patches()).toEqual([{ current: 1 }])
    expect(heading('Copy the API keys')).toBeTruthy()
  })

  it('says so when nothing is left', async () => {
    install({ current: 3, finishedAt: 50, steps: { account: stepDone(), keys: stepDone(), rotate: stepDone() } })
    await mount()
    expect(heading('Everything is done')).toBeTruthy()
    expect(screen.getByText('Nothing is left to do by hand.')).toBeTruthy()
  })

  it('tells the agent, and shows why when it could not', async () => {
    install(finished())
    await mount()
    main.bridge.wizardTellAgent.mockRejectedValueOnce(
      new Error("Error invoking remote method 'wizard:tellAgent': Error: The conversation that opened this wizard is closed.")
    )
    fireEvent.click(button('Tell the agent'))
    await settle()
    expect(main.bridge.wizardTellAgent).toHaveBeenCalledWith('wiz-1')
    expect(screen.getByRole('alert').textContent).toBe('The conversation that opened this wizard is closed.')

    fireEvent.click(button('Tell the agent'))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/^Sent to the agent/)
  })

  it('starts over from the summary', async () => {
    install(finished())
    await mount()
    fireEvent.click(button('Start over'))
    await settle()
    expect(patches()).toEqual([{ reopen: true }])
    expect(heading('Set up Stripe')).toBeTruthy()
  })

  /* ---- Staying current --------------------------------------------------------- */

  it('reads again when its wizard changes, and not for another one', async () => {
    install({ current: 0 })
    await mount()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(1)

    main.emit('wiz-other')
    await settle()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(1)

    // The agent revised the step's title.
    main.change((w) => {
      w.definition = { ...w.definition, steps: w.definition.steps.map((s) => (s.id === 'account' ? { ...s, title: 'Sign in to Stripe' } : s)) }
    })
    await settle()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(2)
    expect(heading('Sign in to Stripe')).toBeTruthy()
  })

  it('reads when it is shown, and again each time it comes back to the front', async () => {
    install({ current: 0 })
    const { rerender } = await mount(false)
    expect(main.bridge.wizardView).not.toHaveBeenCalled()

    rerender(<WizardTab tab={wizardTab} active />)
    await settle()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(1)
    expect(heading('Open the dashboard')).toBeTruthy()

    rerender(<WizardTab tab={wizardTab} active={false} />)
    main.change((w) => {
      w.state.current = 2
    })
    await settle()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(1)

    rerender(<WizardTab tab={wizardTab} active />)
    await settle()
    expect(main.bridge.wizardView).toHaveBeenCalledTimes(2)
    expect(heading('Roll the old key')).toBeTruthy()
  })

  it('says why the wizard could not be read, and tries again', async () => {
    install()
    main.bridge.wizardView.mockRejectedValueOnce(new Error("Error invoking remote method 'wizard:view': Error: That wizard no longer exists."))
    await mount()
    expect(screen.getByRole('alert').textContent).toContain('That wizard no longer exists.')
    fireEvent.click(button('Try again'))
    await settle()
    expect(heading('Set up Stripe')).toBeTruthy()
  })

  describe('its chat and terminal', () => {
    const embedded = (id: string, role: 'chat' | 'terminal'): Tab => ({
      id,
      worktreeId: 'w1',
      paneId: 'pane1',
      type: role === 'chat' ? 'agent' : 'terminal',
      status: 'idle',
      position: 1,
      config: { embed: { wizardId: 'wiz-1', role } }
    })
    /** Main made the panel's tab: the next state broadcast lists it under the pane. */
    const madeTabs = (...tabs: Tab[]): void => {
      act(() => {
        useStore.setState({
          worktrees: [{ id: 'w1', panes: [{ id: 'pane1', worktreeId: 'w1', activeTabId: 'T1', tabs: [wizardTab], embedded: tabs }] }]
        } as never)
      })
    }

    beforeEach(() => {
      const kept = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void kept.set(k, String(v)),
        removeItem: (k: string) => void kept.delete(k),
        clear: () => kept.clear()
      })
      addToComposer.mockClear()
      useStore.setState({ worktrees: [] } as never)
    })

    function installPanels(state: Partial<WizardState> = {}): void {
      install(state)
      main.bridge.wizardEmbed = vi.fn(async (_tab: string, role: string) => (role === 'chat' ? 'chatT' : 'termT'))
      main.bridge.wizardRunCommand = vi.fn(async () => 'termT')
      main.bridge.wizardTerminalText = vi.fn(async () => 'PS> stripe --version\nstripe : The term is not recognized')
    }

    it('opens the chat beside the steps, and remembers it is open', async () => {
      installPanels({ current: 0 })
      await mount()
      expect(screen.queryByRole('complementary', { name: 'Wizard chat' })).toBeNull()
      fireEvent.click(button('Chat'))
      await settle()
      expect(main.bridge.wizardEmbed).toHaveBeenCalledWith('T1', 'chat')
      expect(screen.getByRole('complementary', { name: 'Wizard chat' }).textContent).toContain("Starting the wizard's chat")
      madeTabs(embedded('chatT', 'chat'))
      expect(screen.getByTestId('chat-view').dataset.tab).toBe('chatT')
      expect(JSON.parse(localStorage.getItem('orbital.wizardPanels.wiz-1') ?? '{}')).toMatchObject({ chat: true })

      // Hidden again, it stays made: showing it doesn't ask main for another.
      fireEvent.click(button('Hide the chat'))
      expect(screen.queryByRole('complementary', { name: 'Wizard chat' })).toBeNull()
      fireEvent.click(button('Chat'))
      await settle()
      expect(main.bridge.wizardEmbed).toHaveBeenCalledTimes(1)
    })

    it('puts the step in the chat when the human is stuck', async () => {
      installPanels({ current: 0 })
      await mount()
      fireEvent.click(button('Stuck?'))
      await settle()
      expect(addToComposer).toHaveBeenCalledWith('chatT', 'I\'m stuck on step 1, "Open the dashboard". ')
    })

    it("runs a step's command in the terminal, and sends what it printed to the chat", async () => {
      installPanels({ current: 0 })
      await mount()
      fireEvent.click(button('Run in the terminal: Check the CLI'))
      await settle()
      expect(main.bridge.wizardRunCommand).toHaveBeenCalledWith('T1', 'stripe --version')
      expect(screen.getByText('Starting the terminal')).toBeTruthy()
      madeTabs(embedded('termT', 'terminal'))
      expect(screen.getByTestId('terminal-view').dataset.tab).toBe('termT')

      fireEvent.click(button('Send output to chat'))
      await settle()
      expect(main.bridge.wizardTerminalText).toHaveBeenCalledWith('T1', 60)
      expect(addToComposer).toHaveBeenCalledWith('chatT', expect.stringContaining('stripe : The term is not recognized'))
    })

    it('brings back the panels that were open last time', async () => {
      installPanels({ current: 0 })
      localStorage.setItem('orbital.wizardPanels.wiz-1', JSON.stringify({ chat: true, terminal: true, height: 300 }))
      await mount()
      expect(main.bridge.wizardEmbed).toHaveBeenCalledWith('T1', 'chat')
      expect(main.bridge.wizardEmbed).toHaveBeenCalledWith('T1', 'terminal')
    })

    it('remembers how wide the chat was dragged', async () => {
      installPanels({ current: 0 })
      localStorage.setItem('orbital.wizardPanels.wiz-1', JSON.stringify({ chat: true, width: 520 }))
      await mount()
      madeTabs(embedded('chatT', 'chat'))
      const aside = screen.getByRole('complementary', { name: 'Wizard chat' })
      expect(aside.style.getPropertyValue('--chat-w')).toBe('520px')
      expect(screen.getByRole('separator', { name: 'Resize the chat' })).toBeTruthy()
    })
  })
})
