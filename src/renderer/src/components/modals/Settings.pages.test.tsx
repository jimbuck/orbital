import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Settings as SettingsModel, SettingsPatch } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { useStore } from '@renderer/store'

import Settings from './Settings'
import { matchesQuery, queryWords } from './settings/kit'

/**
 * The window's shape: a page per area behind tabs on the left, a search that
 * reaches every page, and the default permission level new chats start in.
 */

const setSettings = vi.fn(async (patch: SettingsPatch) => patch as SettingsModel)
const realCloseModal = useStore.getState().closeModal

function seed(over: Partial<SettingsModel> = {}, page?: string): void {
  useStore.setState({
    repos: [],
    worktrees: [],
    activeRepoId: null,
    activeWorktreeId: null,
    workspace: null,
    modalStack: page ? [{ type: 'settings', data: { page } }] : [],
    settings: { ...DEFAULT_SETTINGS, agents: [{ id: 'claude', name: 'Claude', provider: 'claude' }], ...over }
  } as unknown as Parameters<typeof useStore.setState>[0])
}

beforeEach(() => {
  setSettings.mockClear()
  vi.stubGlobal('orbital', {
    setSettings,
    inspectProfileDir: vi.fn(async () => null),
    openLogFolder: vi.fn(),
    claudeHooksStatus: vi.fn(async () => ({ installed: false, settingsPath: '~/.claude/settings.json' })),
    claudeSkillStatus: vi.fn(async () => ({ installed: false, skillPath: '~/.claude/skills/orbital/SKILL.md' })),
    agentSetupCheck: vi.fn(() => new Promise(() => {})),
    agentApiKeyStatus: vi.fn(async () => ({ set: false })),
    onAgentSetupStatus: vi.fn(() => () => {})
  })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  useStore.setState({ closeModal: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useStore.setState({ closeModal: realCloseModal, modalStack: [] })
})

const visiblePage = (): HTMLElement => screen.getByRole('tabpanel')

async function save(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await act(async () => {
    await Promise.resolve()
  })
}

describe('search matching', () => {
  it('needs every word, in any order, anywhere in the texts', () => {
    expect(matchesQuery(queryWords('perm level'), 'Default permission level')).toBe(true)
    expect(matchesQuery(queryWords('level perm'), 'Default', 'permission level')).toBe(true)
    expect(matchesQuery(queryWords('perm shell'), 'Default permission level')).toBe(false)
    expect(matchesQuery(queryWords('   '), 'anything')).toBe(true)
  })
})

describe('Settings pages', () => {
  it('opens on General, and a tab shows its page alone', () => {
    seed()
    render(<Settings />)
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true')
    expect(within(visiblePage()).getByRole('heading', { name: 'General' })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Terminal' }))
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
    expect(within(visiblePage()).getByRole('heading', { name: 'Terminal' })).toBeTruthy()
  })

  it('opens on the page it was asked for', () => {
    seed({}, 'appearance')
    render(<Settings />)
    expect(within(visiblePage()).getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
  })

  it('lists each agent profile under Agents, each with a page of its own', () => {
    seed({
      agents: [
        { id: 'claude', name: 'Claude', provider: 'claude' },
        { id: 'claude-work', name: 'Work Claude', provider: 'claude' }
      ]
    })
    render(<Settings />)
    fireEvent.click(screen.getByRole('tab', { name: 'Work Claude' }))
    expect(within(visiblePage()).getByRole('heading', { name: 'Work Claude' })).toBeTruthy()
    expect((within(visiblePage()).getByLabelText('Profile name') as HTMLInputElement).value).toBe('Work Claude')
  })

  it('removes a profile from its page and goes back to the list', async () => {
    seed({
      agents: [
        { id: 'claude', name: 'Claude', provider: 'claude' },
        { id: 'claude-work', name: 'Work Claude', provider: 'claude' }
      ]
    })
    render(<Settings />)
    fireEvent.click(screen.getByRole('tab', { name: 'Work Claude' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Work Claude' }))
    expect(screen.queryByRole('tab', { name: 'Work Claude' })).toBeNull()
    expect(within(visiblePage()).getByRole('heading', { name: 'Agents' })).toBeTruthy()
    await save()
    expect(setSettings.mock.calls[0][0].agents).toEqual([{ id: 'claude', name: 'Claude', provider: 'claude' }])
  })
})

describe('Settings search', () => {
  it('shows the matching settings from every page, and counts them in the tabs', () => {
    seed()
    render(<Settings />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'shell' } })
    // Only Terminal has a match: the other pages are hidden, and so are the unmatched rows.
    const pages = screen.getAllByRole('tabpanel')
    expect(pages).toHaveLength(1)
    expect(within(pages[0]).getByRole('combobox', { name: 'Default shell' })).toBeTruthy()
    // The words that matched are marked.
    expect(within(pages[0]).getAllByText('shell', { selector: 'mark' }).length).toBeGreaterThan(0)
    expect(within(screen.getByRole('tab', { name: /Terminal/ })).getByText('1')).toBeTruthy()
  })

  it('matches on a page or section name too', () => {
    seed()
    render(<Settings />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'notifications' } })
    expect(within(screen.getByRole('tabpanel')).getByRole('switch', { name: 'Sound' })).toBeTruthy()
  })

  it('says when nothing matches', () => {
    seed()
    render(<Settings />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'zzzz nothing' } })
    expect(screen.getByText(/No settings match/)).toBeTruthy()
    expect(screen.queryAllByRole('tabpanel')).toHaveLength(0)
  })

  it('clears on Escape before the window would close, and a tab click leaves the search', () => {
    seed()
    render(<Settings />)
    const box = screen.getByRole('searchbox', { name: 'Search settings' }) as HTMLInputElement
    fireEvent.change(box, { target: { value: 'sound' } })
    // false: the press was claimed, so ModalRoot leaves the window open.
    expect(fireEvent.keyDown(box, { key: 'Escape' })).toBe(false)
    expect(box.value).toBe('')

    fireEvent.change(box, { target: { value: 'sound' } })
    fireEvent.click(screen.getByRole('tab', { name: /Git/ }))
    expect(box.value).toBe('')
    expect(within(visiblePage()).getByRole('heading', { name: 'Git & Worktrees' })).toBeTruthy()
  })

  it('keeps what was typed in a field that the search hid', () => {
    seed()
    render(<Settings />)
    fireEvent.change(screen.getByLabelText('External editor'), { target: { value: 'cursor' } })
    const box = screen.getByRole('searchbox', { name: 'Search settings' })
    fireEvent.change(box, { target: { value: 'shell' } })
    fireEvent.change(box, { target: { value: '' } })
    expect((screen.getByLabelText('External editor') as HTMLInputElement).value).toBe('cursor')
  })
})

describe('Settings: default permission level', () => {
  it('shows the stored level, and saves a new one as the only change', async () => {
    seed({ agentPermissionMode: 'acceptEdits' })
    render(<Settings />)
    fireEvent.click(screen.getByRole('tab', { name: 'Agents' }))
    const group = screen.getByRole('radiogroup', { name: 'Default permission level' })
    expect((within(group).getByRole('radio', { name: /Accept edits/ }) as HTMLInputElement).checked).toBe(true)

    fireEvent.click(within(group).getByRole('radio', { name: /Auto/ }))
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    await save()
    expect(setSettings).toHaveBeenCalledWith({ agentPermissionMode: 'auto' })
  })

  it('is found by searching for permissions', () => {
    seed()
    render(<Settings />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'permission' } })
    expect(within(screen.getAllByRole('tabpanel')[0]).getByRole('radiogroup', { name: 'Default permission level' })).toBeTruthy()
  })
})

describe('Settings: delegation', () => {
  it('saves a changed limit as a number, and ignores one left empty', async () => {
    seed()
    render(<Settings />)
    fireEvent.click(screen.getByRole('tab', { name: 'Delegation' }))
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Deepest tree' }), { target: { value: '2' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Wakes per tree' }), { target: { value: '' } })
    await save()
    expect(setSettings).toHaveBeenCalledWith({ delegation: { ...DEFAULT_SETTINGS.delegation, maxDepth: 2 } })
  })
})
