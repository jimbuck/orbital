import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AgentSetupStatus, AgentView, ApiKeyStatus } from '@shared/chat'
import { AgentChatPanel, AgentDefaultViewRow, LOGIN_GUIDANCE, billingLabel } from './ChatSettings'

function status(over: Partial<AgentSetupStatus> = {}): AgentSetupStatus {
  return {
    agentId: 'claude',
    ok: true,
    stage: 'ok',
    message: 'Ready. Using your Claude subscription (max).',
    version: '2.1.332',
    billing: 'subscription',
    subscriptionType: 'max',
    checkedAt: 1,
    ...over
  }
}

const LOGGED_OUT = status({
  ok: false,
  stage: 'logged_out',
  message: "This profile isn't signed in to Claude Code. Run `claude` and `/login` in a terminal, then check again.",
  billing: 'unknown',
  subscriptionType: undefined
})

/** What main would refuse a pasted subscription token with, as Electron wraps it. */
const OAT_REJECTION =
  "That is a Claude subscription token, not an API key. Orbital doesn't accept or store those. Use a Console key (sk-ant-api…)."

let setupListener: ((s: AgentSetupStatus) => void) | null = null
const unsubscribe = vi.fn()
const orbital = {
  agentSetupCheck: vi.fn(async (_agentId: string, _refresh?: boolean): Promise<AgentSetupStatus> => status()),
  agentApiKeyStatus: vi.fn(async (_agentId: string): Promise<ApiKeyStatus> => ({ set: false })),
  agentSetApiKey: vi.fn(
    async (_agentId: string, key: string | null): Promise<ApiKeyStatus> => (key ? { set: true, last4: key.slice(-4) } : { set: false })
  ),
  onAgentSetupStatus: vi.fn((cb: (s: AgentSetupStatus) => void) => {
    setupListener = cb
    return unsubscribe
  })
}

beforeEach(() => {
  setupListener = null
  unsubscribe.mockClear()
  for (const fn of Object.values(orbital)) fn.mockClear()
  vi.stubGlobal('orbital', orbital)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The API key input, once the key status has loaded. */
const keyInput = (): Promise<HTMLInputElement> => screen.findByLabelText(/^API key/) as Promise<HTMLInputElement>

describe('billingLabel', () => {
  it('names a subscription with its plan', () => {
    expect(billingLabel({ billing: 'subscription', subscriptionType: 'max' })).toBe('Subscription (Max)')
    expect(billingLabel({ billing: 'subscription' })).toBe('Subscription')
  })

  it('shows only the end of an API key', () => {
    expect(billingLabel({ billing: 'api-key', apiKeyLast4: 'ab12' })).toBe('API key …ab12')
    expect(billingLabel({ billing: 'api-key' })).toBe('API key')
  })

  it('says nothing when the check could not tell', () => {
    expect(billingLabel({ billing: 'unknown' })).toBeNull()
    expect(billingLabel({})).toBeNull()
  })
})

describe('AgentChatPanel: setup status', () => {
  it('shows a checking state while the check runs, then the result', async () => {
    let finish: (s: AgentSetupStatus) => void = () => {}
    orbital.agentSetupCheck.mockImplementationOnce(() => new Promise<AgentSetupStatus>((resolve) => (finish = resolve)))
    render(<AgentChatPanel agentId="claude" provider="claude" />)

    expect(screen.getByText('Checking…')).toBeTruthy()
    expect(screen.getByText(/takes a few seconds/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(true)
    // The cached result is asked for on open; a real call is only made on request.
    expect(orbital.agentSetupCheck).toHaveBeenCalledWith('claude', false)

    await act(async () => finish(status()))
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.getByText('Ready. Using your Claude subscription (max).')).toBeTruthy()
    expect(screen.getByText('2.1.332')).toBeTruthy()
    expect(screen.getByText('Subscription (Max)')).toBeTruthy()
  })

  it('re-runs the full check from Check again', async () => {
    render(<AgentChatPanel agentId="claude" provider="claude" />)
    await screen.findByText('Ready')
    orbital.agentSetupCheck.mockResolvedValueOnce(status({ billing: 'api-key', apiKeyLast4: 'ab12', subscriptionType: undefined }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(orbital.agentSetupCheck).toHaveBeenLastCalledWith('claude', true)
    expect(await screen.findByText('API key …ab12')).toBeTruthy()
  })

  it('tells a logged-out profile the command to run, and offers no way to sign in', async () => {
    orbital.agentSetupCheck.mockResolvedValueOnce(LOGGED_OUT)
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    expect(await screen.findByText('Signed out')).toBeTruthy()
    expect(container.textContent).toContain('Run claude and /login in a terminal')
    // The commands are set as code, so they can be read as what to type.
    expect([...container.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['claude', '/login'])
    // Policy: Orbital never presents a login of its own.
    const controls = [...container.querySelectorAll('button, a')].map((el) => el.textContent ?? '')
    expect(controls.some((text) => /log ?in|sign ?in/i.test(text))).toBe(false)
  })

  it('adds the command itself if a logged-out result arrives without it', async () => {
    orbital.agentSetupCheck.mockResolvedValueOnce({ ...LOGGED_OUT, message: 'Not signed in.' })
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    await screen.findByText('Signed out')
    expect(container.textContent).toContain(LOGIN_GUIDANCE.replace(/`/g, ''))
  })

  it('does not suggest /login when it is the API key that was refused', async () => {
    const message = "The API key ending zz99 was not accepted. Check it in Settings, or remove it to use the profile's Claude login."
    orbital.agentSetupCheck.mockResolvedValueOnce({ ...LOGGED_OUT, message, apiKeyLast4: 'zz99', billing: 'api-key' })
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    expect(await screen.findByText(message)).toBeTruthy()
    expect(container.textContent).not.toContain('/login')
  })

  it.each([
    ['missing', 'Not installed'],
    ['rate_limited', 'Rate limited'],
    ['timeout', 'Timed out'],
    ['failed', 'Check failed']
  ] as const)('badges %s as "%s" and shows main’s message as it is', async (stage, label) => {
    orbital.agentSetupCheck.mockResolvedValueOnce(status({ ok: false, stage, message: `Message for ${stage}.` }))
    render(<AgentChatPanel agentId="claude" provider="claude" />)
    expect(await screen.findByText(label)).toBeTruthy()
    expect(screen.getByText(`Message for ${stage}.`)).toBeTruthy()
  })

  it('follows status pushed from main, for this profile only', async () => {
    render(<AgentChatPanel agentId="claude" provider="claude" />)
    await screen.findByText('Ready')
    act(() => setupListener?.({ ...LOGGED_OUT, agentId: 'claude-2' }))
    expect(screen.getByText('Ready')).toBeTruthy()
    act(() => setupListener?.(LOGGED_OUT))
    expect(screen.getByText('Signed out')).toBeTruthy()
  })

  it('unsubscribes when it goes away', async () => {
    const view = render(<AgentChatPanel agentId="claude" provider="claude" />)
    await screen.findByText('Ready')
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('says so when the check itself cannot be run', async () => {
    orbital.agentSetupCheck.mockRejectedValueOnce(
      new Error("Error invoking remote method 'orbital:agentSetupCheck': Error: The database is locked.")
    )
    render(<AgentChatPanel agentId="claude" provider="claude" />)
    expect((await screen.findByRole('alert')).textContent).toBe('The database is locked.')
    expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('AgentChatPanel: API key', () => {
  it('takes the key in a password field and says what a key means', async () => {
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    const input = await keyInput()
    expect(input.type).toBe('password')
    expect(input.getAttribute('autocomplete')).toBe('off')
    expect(container.textContent).toContain('takes precedence over this profile’s Claude Code login'.replace('’', "'"))
    expect(container.textContent).toContain('billed to your Console account')
    expect(container.textContent).toContain('stored encrypted on this machine')
    expect((screen.getByRole('button', { name: 'Save key' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('saves a key, forgets what was typed, shows only its end, and re-runs the check', async () => {
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    const input = await keyInput()
    await screen.findByText('Ready')
    orbital.agentSetupCheck.mockClear()

    fireEvent.change(input, { target: { value: '  sk-ant-api03-secretsecretab12  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    await waitFor(() => expect(container.textContent).toContain('set · ends ab12'))

    expect(orbital.agentSetApiKey).toHaveBeenCalledWith('claude', 'sk-ant-api03-secretsecretab12')
    expect(input.value).toBe('')
    expect(container.innerHTML).not.toContain('secretsecret')
    // Main only invalidates its cache on a key change; the fresh check is ours to ask for.
    expect(orbital.agentSetupCheck).toHaveBeenCalledWith('claude', true)
  })

  it('saves on Enter', async () => {
    render(<AgentChatPanel agentId="claude" provider="claude" />)
    const input = await keyInput()
    fireEvent.change(input, { target: { value: 'sk-ant-api03-xyz9' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(orbital.agentSetApiKey).toHaveBeenCalledWith('claude', 'sk-ant-api03-xyz9'))
  })

  it('shows main’s refusal of a subscription token word for word, and stores nothing', async () => {
    orbital.agentSetApiKey.mockRejectedValueOnce(
      new Error(`Error invoking remote method 'orbital:agentSetApiKey': Error: ${OAT_REJECTION}`)
    )
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    const input = await keyInput()
    await screen.findByText('Ready')
    orbital.agentSetupCheck.mockClear()

    fireEvent.change(input, { target: { value: 'sk-ant-oat01-notakey' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))

    expect((await screen.findByRole('alert')).textContent).toBe(OAT_REJECTION)
    expect(container.textContent).not.toContain('set · ends')
    expect(orbital.agentSetupCheck).not.toHaveBeenCalled()
    // Typing again clears the complaint about the previous attempt.
    fireEvent.change(input, { target: { value: 'sk-ant-api' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a stored key only as "set · ends ab12"', async () => {
    orbital.agentApiKeyStatus.mockResolvedValueOnce({ set: true, last4: 'ab12' })
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    const input = await keyInput()
    expect(container.textContent).toContain('set · ends ab12')
    expect(input.value).toBe('')
    expect(screen.getByRole('button', { name: 'Replace key' })).toBeTruthy()
  })

  it('removes a key only after a second, explicit press, then re-runs the check', async () => {
    orbital.agentApiKeyStatus.mockResolvedValueOnce({ set: true, last4: 'ab12' })
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    await keyInput()
    await screen.findByText('Ready')
    orbital.agentSetupCheck.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(orbital.agentSetApiKey).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(container.textContent).toContain('set · ends ab12')

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
    await waitFor(() => expect(container.textContent).not.toContain('set · ends'))
    expect(orbital.agentSetApiKey).toHaveBeenCalledWith('claude', null)
    expect(orbital.agentSetupCheck).toHaveBeenCalledWith('claude', true)
  })

  it('offers no field when the machine cannot store a key', async () => {
    orbital.agentApiKeyStatus.mockResolvedValueOnce({ set: false, unavailable: true })
    const { container } = render(<AgentChatPanel agentId="claude" provider="claude" />)
    expect(await screen.findByText(/no secure key storage/)).toBeTruthy()
    expect(container.querySelector('input')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save key' })).toBeNull()
  })
})

describe('AgentChatPanel: other agents', () => {
  const UNSUPPORTED = status({
    agentId: 'cursor',
    ok: false,
    stage: 'unsupported',
    message: 'Chat is not available for this agent yet. Use the terminal view.',
    version: undefined,
    billing: undefined,
    subscriptionType: undefined
  })

  it('renders nothing for an agent with no chat', async () => {
    orbital.agentSetupCheck.mockResolvedValueOnce(UNSUPPORTED)
    const { container } = render(<AgentChatPanel agentId="cursor" provider="cursor" />)
    await waitFor(() => expect(orbital.agentSetupCheck).toHaveBeenCalled())
    await act(async () => {})
    expect(container.innerHTML).toBe('')
    // The key is an Anthropic one; it is never asked about for another provider.
    expect(orbital.agentApiKeyStatus).not.toHaveBeenCalled()
  })

  it('marks chat experimental for a non-Claude agent that has it, with no API key field', async () => {
    orbital.agentSetupCheck.mockResolvedValueOnce(
      status({ agentId: 'codex', message: 'Ready.', version: '0.48.0', billing: undefined, subscriptionType: undefined })
    )
    const { container } = render(<AgentChatPanel agentId="codex" provider="codex" />)
    expect(await screen.findByText('Experimental')).toBeTruthy()
    expect(container.textContent).toContain('Chat for this agent is experimental')
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(container.querySelector('input')).toBeNull()
  })
})

describe('AgentDefaultViewRow', () => {
  function Row({ onChange }: { onChange: (v: AgentView) => void }): JSX.Element {
    const [view, setView] = useState<AgentView>('chat')
    return (
      <AgentDefaultViewRow
        value={view}
        onChange={(v) => {
          setView(v)
          onChange(v)
        }}
      />
    )
  }

  it('is a two-way choice between chat and terminal', () => {
    const onChange = vi.fn()
    render(<Row onChange={onChange} />)
    const group = screen.getByRole('radiogroup', { name: 'Default view for new agent tabs' })
    expect(group.getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Chat' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('radio', { name: 'Terminal' }))
    expect(onChange).toHaveBeenCalledWith('terminal')
    expect(screen.getByRole('radio', { name: 'Terminal' }).getAttribute('aria-checked')).toBe('true')
  })
})
