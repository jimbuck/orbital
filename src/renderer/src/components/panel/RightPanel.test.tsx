import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { DEFAULT_LAYOUT } from '@renderer/lib/rightPanelLayout'
import { LAYOUT_KEY, COLLAPSED_KEY, reloadRightPanel, showPanel, useRightPanel } from '@renderer/lib/useRightPanelLayout'

import RightPanel from './RightPanel'

// The panels themselves have their own tests; here they only need to say
// where they are and how often they mount.
const mounts = { git: 0, tasks: 0, files: 0 }
vi.mock('./GitPanel', () => ({
  default: function Git() {
    useEffect(() => void mounts.git++, [])
    return <div>git body</div>
  }
}))
vi.mock('./TaskTracker', () => ({
  default: function Tasks() {
    useEffect(() => void mounts.tasks++, [])
    return <div>tasks body</div>
  }
}))
vi.mock('./FilesPanel', () => ({
  default: function Files({ active }: { active: boolean }) {
    useEffect(() => void mounts.files++, [])
    return <div>files body {active ? 'shown' : 'hidden'}</div>
  }
}))

let storage: Map<string, string>

beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear()
  })
  mounts.git = mounts.tasks = mounts.files = 0
  reloadRightPanel()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const strip = (name: 'Top panels' | 'Bottom panels'): HTMLElement => screen.getByRole('tablist', { name })
const tabNames = (name: 'Top panels' | 'Bottom panels'): string[] =>
  within(strip(name))
    .getAllByRole('tab')
    .map((t) => t.textContent ?? '')
/** The panel body showing (not hidden) under that label. */
const shown = (label: string): HTMLElement | null => screen.queryByRole('tabpanel', { name: label })

describe('RightPanel', () => {
  it('starts with Files + Git on top (Git showing) and Tasks below', () => {
    render(<RightPanel />)
    expect(tabNames('Top panels')).toEqual(['Files', 'Git'])
    expect(tabNames('Bottom panels')).toEqual(['Tasks'])
    expect(within(strip('Top panels')).getByRole('tab', { selected: true }).textContent).toBe('Git')
    expect(shown('Git')).toBeTruthy()
    expect(shown('Tasks')).toBeTruthy()
    expect(shown('Files')).toBeNull()
    expect(screen.getByRole('separator', { name: 'Resize panel groups' })).toBeTruthy()
    // Every panel is mounted, once, even the hidden one.
    expect(screen.getByText('files body hidden')).toBeTruthy()
    expect(mounts).toEqual({ git: 1, tasks: 1, files: 1 })
  })

  it('switches tabs without remounting the panels', () => {
    render(<RightPanel />)
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }))
    expect(shown('Files')).toBeTruthy()
    expect(shown('Git')).toBeNull()
    expect(screen.getByText('files body shown')).toBeTruthy()
    expect(screen.getByText('git body')).toBeTruthy()
    expect(mounts).toEqual({ git: 1, tasks: 1, files: 1 })
    expect(JSON.parse(storage.get(LAYOUT_KEY)!).top.active).toBe('files')
  })

  it('moves a panel to the bottom group from its menu, keeping it mounted', () => {
    render(<RightPanel />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Git' }))
    const toTop = screen.getByRole('menuitem', { name: 'Move to top' }) as HTMLButtonElement
    expect(toTop.disabled).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to bottom' }))

    expect(tabNames('Top panels')).toEqual(['Files'])
    expect(tabNames('Bottom panels')).toEqual(['Tasks', 'Git'])
    expect(within(strip('Bottom panels')).getByRole('tab', { selected: true }).textContent).toBe('Git')
    expect(shown('Files')).toBeTruthy()
    expect(shown('Git')).toBeTruthy()
    expect(shown('Tasks')).toBeNull()
    expect(mounts).toEqual({ git: 1, tasks: 1, files: 1 })
    expect(JSON.parse(storage.get(LAYOUT_KEY)!).bottom.panels).toEqual(['tasks', 'git'])
  })

  it('folds into one group when the bottom group empties', () => {
    render(<RightPanel />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: 'Tasks' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to top' }))
    expect(tabNames('Top panels')).toEqual(['Files', 'Git', 'Tasks'])
    expect(screen.queryByRole('tablist', { name: 'Bottom panels' })).toBeNull()
    expect(screen.queryByRole('separator', { name: 'Resize panel groups' })).toBeNull()
  })

  it('recovers from a corrupt persisted layout', () => {
    storage.set(LAYOUT_KEY, '{not json')
    reloadRightPanel()
    expect(useRightPanel.getState().layout).toEqual(DEFAULT_LAYOUT)

    storage.set(LAYOUT_KEY, JSON.stringify({ top: { panels: ['tasks', 'bogus', 'tasks'], active: 'nope' }, ratio: 'x' }))
    reloadRightPanel()
    render(<RightPanel />)
    expect(tabNames('Top panels')).toEqual(['Tasks', 'Files', 'Git'])
    expect(screen.queryByRole('tablist', { name: 'Bottom panels' })).toBeNull()
    expect(shown('Tasks')).toBeTruthy()
    expect(mounts).toEqual({ git: 1, tasks: 1, files: 1 })
  })

  it('collapses, and "show panel" expands it again with that panel showing', () => {
    render(<RightPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse side panel' }))
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(storage.get(COLLAPSED_KEY)).toBe('1')

    act(() => showPanel('files'))
    expect(storage.get(COLLAPSED_KEY)).toBe('0')
    expect(shown('Files')).toBeTruthy()
    expect(within(strip('Top panels')).getByRole('tab', { selected: true }).textContent).toBe('Files')
  })
})
