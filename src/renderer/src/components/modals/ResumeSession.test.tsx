import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ResumableSession } from '@shared/chat'
import { useStore } from '@renderer/store'
import ResumeSession, { ago, sessionMeta } from './ResumeSession'

const NOW = Date.parse('2026-12-04T12:00:00Z')

const closed: ResumableSession = {
  key: 'closed:t1',
  source: 'closed',
  title: 'Fix the login bug',
  at: NOW - 2 * 60 * 60 * 1000,
  agentId: 'claude',
  agentName: 'Claude',
  provider: 'claude',
  messages: 3
}
const claude: ResumableSession = {
  key: 'claude:claude:11111111-1111-1111-1111-111111111111',
  source: 'claude',
  title: 'Add a dark theme',
  at: NOW - 3 * 24 * 60 * 60 * 1000,
  agentId: 'claude',
  agentName: 'Claude',
  provider: 'claude',
  size: 2 * 1024 * 1024,
  branch: 'feat/theme'
}

describe('labels', () => {
  it('says how long ago, coarsely', () => {
    expect(ago(NOW - 10_000, NOW)).toBe('just now')
    expect(ago(NOW - 12 * 60_000, NOW)).toBe('12m ago')
    expect(ago(NOW - 3 * 3600_000, NOW)).toBe('3h ago')
    expect(ago(NOW - 4 * 86400_000, NOW)).toBe('4d ago')
  })
  it('describes each kind of session', () => {
    expect(sessionMeta(closed, NOW)).toBe('Claude · 3 messages · closed 2h ago')
    expect(sessionMeta(claude, NOW)).toBe('Claude · feat/theme · 2.0 MB · 3d ago')
  })
})

describe('the picker', () => {
  let bridge: Record<string, ReturnType<typeof vi.fn>>
  let closedModal: number
  let named: ((e: { key: string; title: string }) => void) | null = null

  beforeEach(() => {
    closedModal = 0
    bridge = {
      listResumableSessions: vi.fn(async () => [closed, claude]),
      resumeSession: vi.fn(async () => ({ id: 'new' })),
      forgetClosedChat: vi.fn(async () => undefined),
      onSessionNamed: vi.fn((cb: (e: { key: string; title: string }) => void) => {
        named = cb
        return () => undefined
      })
    }
    vi.stubGlobal('orbital', bridge)
    useStore.setState({
      modalData: { worktreeId: 'w1', paneId: 'p1' },
      worktrees: [{ id: 'w1', name: 'main', panes: [] }],
      closeModal: () => {
        closedModal++
      }
    } as never)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('lists closed chats, then Claude sessions, under their own headings', async () => {
    render(<ResumeSession />)
    await screen.findByText('Fix the login bug')
    const text = screen.getByRole('list', { name: 'Sessions' }).textContent ?? ''
    expect(text.indexOf('Recently closed')).toBeLessThan(text.indexOf('Fix the login bug'))
    expect(text.indexOf('Fix the login bug')).toBeLessThan(text.indexOf('Claude sessions in this folder'))
    expect(text.indexOf('Claude sessions in this folder')).toBeLessThan(text.indexOf('Add a dark theme'))
    expect(bridge.listResumableSessions).toHaveBeenCalledWith('w1')
  })

  it('filters as you type, and Enter resumes the highlighted one', async () => {
    render(<ResumeSession />)
    await screen.findByText('Fix the login bug')
    const box = screen.getByRole('textbox', { name: 'Filter sessions' })
    fireEvent.change(box, { target: { value: 'theme' } })
    expect(screen.queryByText('Fix the login bug')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(bridge.resumeSession).toHaveBeenCalledWith('w1', claude.key, 'p1'))
    await waitFor(() => expect(closedModal).toBe(1))
  })

  it('moves with the arrow keys', async () => {
    render(<ResumeSession />)
    await screen.findByText('Fix the login bug')
    const box = screen.getByRole('textbox', { name: 'Filter sessions' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(bridge.resumeSession).toHaveBeenCalledWith('w1', claude.key, 'p1'))
  })

  it('removes a closed chat from the list, but offers no remove for Claude’s own', async () => {
    render(<ResumeSession />)
    await screen.findByText('Fix the login bug')
    expect(screen.queryByRole('button', { name: /Remove “Add a dark theme”/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Remove “Fix the login bug”/ }))
    await waitFor(() => expect(screen.queryByText('Fix the login bug')).toBeNull())
    expect(bridge.forgetClosedChat).toHaveBeenCalledWith('w1', closed.key)
  })

  it('shows why a resume failed, and stays open', async () => {
    bridge.resumeSession.mockRejectedValueOnce(new Error('That chat is no longer kept.'))
    render(<ResumeSession />)
    fireEvent.click(await screen.findByText('Fix the login bug'))
    await screen.findByText(/no longer kept/)
    expect(closedModal).toBe(0)
  })

  it('says when there is nothing to resume', async () => {
    bridge.listResumableSessions.mockResolvedValueOnce([])
    render(<ResumeSession />)
    await screen.findByText(/Nothing to resume here yet/)
  })

  it('puts in the name Claude gives a session as it lands', async () => {
    render(<ResumeSession />)
    await screen.findByText('Add a dark theme')
    act(() => named?.({ key: claude.key, title: 'Dark theme tokens and toggle' }))
    expect(screen.getByText('Dark theme tokens and toggle')).toBeTruthy()
    expect(screen.queryByText('Add a dark theme')).toBeNull()
    expect(screen.getByText('Fix the login bug')).toBeTruthy()
  })
})
