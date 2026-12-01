import { create } from 'zustand'
import {
  activate as activateIn,
  movePanel,
  normalize,
  setRatio as setRatioIn,
  type GroupSlot,
  type PanelId,
  type RightLayout
} from './rightPanelLayout'

/**
 * The right side panel's view state, outside the component so the rest of the
 * app can reach it — the palette's "Show Git" has to expand a collapsed panel
 * and bring Git forward. Both halves persist in localStorage:
 *
 * - the layout (groups, tabs, split ratio) under `orbital.rightPanelLayout`;
 * - the collapsed flag under `orbital.rightPanelWidth.collapsed`, the key
 *   `usePanelWidth` has always used for this panel, so the setting carries over.
 *
 * The width itself stays with `usePanelWidth`.
 */

export const LAYOUT_KEY = 'orbital.rightPanelLayout'
export const COLLAPSED_KEY = 'orbital.rightPanelWidth.collapsed'

function read(key: string): string | null {
  try {
    return window.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage?.setItem(key, value)
  } catch {
    // Storage unavailable or full: the layout still works for this session.
  }
}

function readLayout(): RightLayout {
  const raw = read(LAYOUT_KEY)
  if (!raw) return normalize(null)
  try {
    return normalize(JSON.parse(raw))
  } catch {
    return normalize(null)
  }
}

interface RightPanelState {
  layout: RightLayout
  collapsed: boolean
}

export const useRightPanel = create<RightPanelState>(() => ({
  layout: readLayout(),
  collapsed: read(COLLAPSED_KEY) === '1'
}))

function setLayout(fn: (l: RightLayout) => RightLayout): void {
  const prev = useRightPanel.getState().layout
  const next = fn(prev)
  if (next === prev) return
  useRightPanel.setState({ layout: next })
  write(LAYOUT_KEY, JSON.stringify(next))
}

export function setRightPanelCollapsed(collapsed: boolean): void {
  if (useRightPanel.getState().collapsed === collapsed) return
  useRightPanel.setState({ collapsed })
  write(COLLAPSED_KEY, collapsed ? '1' : '0')
}

export function toggleRightPanelCollapsed(): void {
  setRightPanelCollapsed(!useRightPanel.getState().collapsed)
}

/** Bring a panel into view: expand the side panel if needed and show the panel's tab. */
export function showPanel(id: PanelId): void {
  setRightPanelCollapsed(false)
  setLayout((l) => activateIn(l, id))
}

/** Re-read both values from storage (tests, and anything that rewrites them behind our back). */
export function reloadRightPanel(): void {
  useRightPanel.setState({ layout: readLayout(), collapsed: read(COLLAPSED_KEY) === '1' })
}

const actions = {
  activate: (id: PanelId): void => setLayout((l) => activateIn(l, id)),
  move: (id: PanelId, target: GroupSlot, slot?: number): void => setLayout((l) => movePanel(l, id, target, slot)),
  setRatio: (ratio: number): void => setLayout((l) => setRatioIn(l, ratio))
}

/** The persisted layout plus its transitions, for the panel components. */
export function useRightPanelLayout(): { layout: RightLayout } & typeof actions {
  const layout = useRightPanel((s) => s.layout)
  return { layout, ...actions }
}
