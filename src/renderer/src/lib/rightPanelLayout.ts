import { placeTab } from '@shared/tabOrder'

/**
 * The right side panel's layout: three panels (Files, Git, Tasks) shown as
 * tabs in a top group and an optional bottom group, split by a ratio. Pure
 * data and transitions; `useRightPanelLayout` persists it and the panel
 * components render it.
 *
 * Invariant (kept by every function here, repaired by `normalize`): each
 * PanelId appears exactly once across the groups, no group is empty, each
 * group's `active` is one of its own panels, and the ratio sits in range.
 */

export type PanelId = 'files' | 'git' | 'tasks'
export type GroupSlot = 'top' | 'bottom'
export type Group = { panels: PanelId[]; active: PanelId }
export type RightLayout = { top: Group; bottom: Group | null; ratio: number }

export const PANEL_IDS: readonly PanelId[] = ['files', 'git', 'tasks']

export const RATIO_MIN = 0.15
export const RATIO_MAX = 0.85
const DEFAULT_RATIO = 0.55

export const DEFAULT_LAYOUT: RightLayout = {
  top: { panels: ['files', 'git'], active: 'git' },
  bottom: { panels: ['tasks'], active: 'tasks' },
  ratio: DEFAULT_RATIO
}

export function isPanelId(v: unknown): v is PanelId {
  return typeof v === 'string' && (PANEL_IDS as readonly string[]).includes(v)
}

/** The group holding `id`. Always defined for a normalized layout. */
export function groupOf(layout: RightLayout, id: PanelId): GroupSlot {
  return layout.bottom?.panels.includes(id) ? 'bottom' : 'top'
}

/** Is `id` the panel showing in its group? */
export function isShowing(layout: RightLayout, id: PanelId): boolean {
  const g = layout[groupOf(layout, id)]
  return g?.active === id
}

/** Show `id` in whichever group holds it. */
export function activate(layout: RightLayout, id: PanelId): RightLayout {
  const which = groupOf(layout, id)
  const g = layout[which]
  if (!g || !g.panels.includes(id) || g.active === id) return layout
  return { ...layout, [which]: { ...g, active: id } }
}

/** Drop empty groups: an empty top promotes the bottom; an empty bottom goes away. */
function collapse(top: Group | null, bottom: Group | null, ratio: number): RightLayout {
  if (top && top.panels.length > 0) {
    return { top, bottom: bottom && bottom.panels.length > 0 ? bottom : null, ratio }
  }
  if (bottom && bottom.panels.length > 0) return { top: bottom, bottom: null, ratio }
  return DEFAULT_LAYOUT
}

/**
 * Move `id` into the `target` group at `slot` (an insertion point in the
 * target's list as it is before the move; the end when omitted), and show it
 * there. Moving into a bottom group that doesn't exist creates it; a group the
 * move empties collapses (an empty top promotes the bottom).
 */
export function movePanel(layout: RightLayout, id: PanelId, target: GroupSlot, slot?: number): RightLayout {
  const from = groupOf(layout, id)
  const src = layout[from]
  if (!src) return layout

  if (from === target) {
    const panels = slot === undefined ? src.panels : (placeTab(src.panels, id, slot) as PanelId[])
    return { ...layout, [from]: { panels, active: id } }
  }

  const idx = src.panels.indexOf(id)
  const left = src.panels.filter((p) => p !== id)
  const srcNext: Group = {
    panels: left,
    active: src.active === id ? left[Math.min(idx, left.length - 1)] : src.active
  }
  const dst = layout[target]
  const into = dst ? [...dst.panels] : []
  const at = slot === undefined ? into.length : Math.max(0, Math.min(into.length, slot))
  into.splice(at, 0, id)
  const dstNext: Group = { panels: into, active: id }

  const top = from === 'top' ? srcNext : dstNext
  const bottom = from === 'top' ? dstNext : srcNext
  return collapse(top, bottom, layout.ratio)
}

/** The top group's share of the split, clamped; a non-number leaves it as is. */
export function setRatio(layout: RightLayout, ratio: number): RightLayout {
  if (!Number.isFinite(ratio)) return layout
  const r = Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio))
  return r === layout.ratio ? layout : { ...layout, ratio: r }
}

/**
 * Where a panel dropped on a group's body lands. With one group, the half of
 * the body under the pointer decides: the top half joins it, the bottom half
 * splits off a bottom group. With two, the body's own group takes it.
 */
export function dropTarget(layout: RightLayout, over: GroupSlot, half: GroupSlot): GroupSlot {
  return layout.bottom ? over : half
}

/**
 * Repair a layout read back from storage (or anything else): unknown and
 * repeated ids are dropped, missing ones are appended to the top group, empty
 * groups collapse, a stale `active` falls back to the group's first panel, and
 * the ratio is clamped. Anything unusable yields the default.
 */
export function normalize(raw: unknown): RightLayout {
  if (!raw || typeof raw !== 'object') return DEFAULT_LAYOUT
  const r = raw as { top?: unknown; bottom?: unknown; ratio?: unknown }
  const seen = new Set<PanelId>()

  const readGroup = (g: unknown): Group | null => {
    if (!g || typeof g !== 'object') return null
    const { panels, active } = g as { panels?: unknown; active?: unknown }
    if (!Array.isArray(panels)) return null
    const ids: PanelId[] = []
    for (const p of panels) {
      if (isPanelId(p) && !seen.has(p)) {
        seen.add(p)
        ids.push(p)
      }
    }
    if (ids.length === 0) return null
    return { panels: ids, active: isPanelId(active) && ids.includes(active) ? active : ids[0] }
  }

  let top = readGroup(r.top)
  const bottom = readGroup(r.bottom)
  if (!top && !bottom) return DEFAULT_LAYOUT

  const missing = PANEL_IDS.filter((p) => !seen.has(p))
  if (missing.length > 0) {
    if (top) top = { ...top, panels: [...top.panels, ...missing] }
    else top = { panels: [...missing], active: missing[0] }
  }

  const ratio =
    typeof r.ratio === 'number' && Number.isFinite(r.ratio)
      ? Math.min(RATIO_MAX, Math.max(RATIO_MIN, r.ratio))
      : DEFAULT_RATIO
  return collapse(top, bottom, ratio)
}
