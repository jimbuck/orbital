import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Settings as SettingsModel, SettingsPatch } from '@shared/types'
import type { AgentSetupStatus } from '@shared/chat'
import { useStore } from '@renderer/store'

import Settings from './Settings'

/** Render Settings and open one of its pages, the way a click on its tab does. */
function renderAt(page: string): void {
  render(<Settings />)
  fireEvent.click(screen.getByRole('tab', { name: page }))
}

/**
 * The chat settings where they live: the default view as one more working copy
 * of the modal's, and the per-profile chat panel under the same "saved profile
 * only" rule as the install panels beside it.
 */

const READY: AgentSetupStatus = {
  agentId: 'claude',
  ok: true,
  stage: 'ok',
  message: 'Ready. Using your Claude subscription (max).',
  version: '2.1.332',
  billing: 'subscription',
  subscriptionType: 'max',
  checkedAt: 1
}

const setSettings = vi.fn(async (patch: SettingsPatch) => patch as SettingsModel)
const agentSetupCheck = vi.fn(async () => READY)

function seed(over: Partial<SettingsModel> = {}): void {
  useStore.setState({
    repos: [],
    worktrees: [],
    activeRepoId: null,
    activeWorktreeId: null,
    workspace: null,
    settings: {
      defaultShell: 'pwsh.exe',
      alerts: { indicator: true, sound: true, taskbarBadge: false, taskbarFlash: false },
      envSyncPatterns: ['**/.env'],
      periodicFetch: true,
      debugLogging: false,
      agents: [{ id: 'claude', name: 'Claude', provider: 'claude' }],
      theme: 'dark',
      defaultOpenAction: 'right',
      externalEditor: '',
      worktreeBranchPrefix: 'feature/',
      accentColor: null,
      agentDefaultView: 'chat',
      ...over
    }
  } as unknown as Parameters<typeof useStore.setState>[0])
}

const realCloseModal = useStore.getState().closeModal

beforeEach(() => {
  setSettings.mockClear()
  agentSetupCheck.mockClear()
  vi.stubGlobal('orbital', {
    setSettings,
    inspectProfileDir: vi.fn(async () => null),
    openLogFolder: vi.fn(),
    claudeHooksStatus: vi.fn(async () => ({ installed: false, settingsPath: '~/.claude/settings.json' })),
    claudeSkillStatus: vi.fn(async () => ({ installed: false, skillPath: '~/.claude/skills/orbital/SKILL.md' })),
    agentSetupCheck,
    agentApiKeyStatus: vi.fn(async () => ({ set: false })),
    onAgentSetupStatus: vi.fn(() => () => {})
  })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  useStore.setState({ closeModal: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useStore.setState({ closeModal: realCloseModal })
})

describe('Settings: default view for new agent tabs', () => {
  it('shows the stored view', () => {
    seed({ agentDefaultView: 'terminal' })
    renderAt('Agents')
    expect(screen.getByRole('radio', { name: 'Terminal' }).getAttribute('aria-checked')).toBe('true')
  })

  it('is saved with the rest of the form, as the one key that changed', async () => {
    seed()
    renderAt('Agents')
    fireEvent.click(screen.getByRole('radio', { name: 'Terminal' }))
    // A working copy like its neighbours: nothing is written until Save.
    expect(setSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(setSettings).toHaveBeenCalledWith({ agentDefaultView: 'terminal' }))
  })

  it('is left out of the patch when it was not touched', async () => {
    seed()
    renderAt('Agents')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(setSettings).toHaveBeenCalled())
    expect(setSettings.mock.calls[0][0]).not.toHaveProperty('agentDefaultView')
  })
})

describe('Settings: chat panel on a profile card', () => {
  it('checks a saved profile and shows the result', async () => {
    seed()
    renderAt('Agents')
    expect(await screen.findByText('Ready. Using your Claude subscription (max).')).toBeTruthy()
    expect(agentSetupCheck).toHaveBeenCalledWith('claude', false)
  })

  it('goes away while the profile has unsaved changes to where it points', async () => {
    seed()
    renderAt('Agents')
    await screen.findByText('Ready. Using your Claude subscription (max).')
    // The check and the key belong to the SAVED profile; an edited directory is not that profile yet.
    fireEvent.change(screen.getByLabelText(/^Profile directory/), { target: { value: '~/.claude-work' } })
    expect(screen.queryByText('Ready. Using your Claude subscription (max).')).toBeNull()
    expect(screen.queryByLabelText(/^API key/)).toBeNull()
  })
})
