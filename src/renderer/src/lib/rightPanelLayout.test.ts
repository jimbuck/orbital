import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LAYOUT,
  activate,
  dropTarget,
  groupOf,
  movePanel,
  normalize,
  setRatio,
  type RightLayout
} from './rightPanelLayout'

const single: RightLayout = { top: { panels: ['files', 'git', 'tasks'], active: 'git' }, bottom: null, ratio: 0.55 }

describe('rightPanelLayout', () => {
  it('defaults to Files + Git on top (Git showing) over Tasks', () => {
    expect(DEFAULT_LAYOUT).toEqual({
      top: { panels: ['files', 'git'], active: 'git' },
      bottom: { panels: ['tasks'], active: 'tasks' },
      ratio: 0.55
    })
    expect(groupOf(DEFAULT_LAYOUT, 'tasks')).toBe('bottom')
    expect(groupOf(DEFAULT_LAYOUT, 'files')).toBe('top')
  })

  it('activate shows a panel in its own group', () => {
    const next = activate(DEFAULT_LAYOUT, 'files')
    expect(next.top.active).toBe('files')
    expect(next.bottom).toEqual(DEFAULT_LAYOUT.bottom)
    expect(activate(next, 'files')).toBe(next)
  })

  it('moves a panel between groups and shows it there', () => {
    const next = movePanel(DEFAULT_LAYOUT, 'git', 'bottom', 0)
    expect(next.top).toEqual({ panels: ['files'], active: 'files' })
    expect(next.bottom).toEqual({ panels: ['git', 'tasks'], active: 'git' })
    expect(next.ratio).toBe(0.55)
  })

  it('appends when no slot is given', () => {
    expect(movePanel(DEFAULT_LAYOUT, 'files', 'bottom').bottom?.panels).toEqual(['tasks', 'files'])
  })

  it('reorders within a group by pre-move slot', () => {
    const next = movePanel(single, 'files', 'top', 3)
    expect(next.top).toEqual({ panels: ['git', 'tasks', 'files'], active: 'files' })
    expect(movePanel(single, 'tasks', 'top', 0).top.panels).toEqual(['tasks', 'files', 'git'])
  })

  it('creates the bottom group when moving into one that does not exist', () => {
    const next = movePanel(single, 'files', 'bottom')
    expect(next.top).toEqual({ panels: ['git', 'tasks'], active: 'git' })
    expect(next.bottom).toEqual({ panels: ['files'], active: 'files' })
  })

  it('falls back to a neighbour when the moved panel was showing', () => {
    const next = movePanel(single, 'git', 'bottom')
    expect(next.top.active).toBe('tasks')
    const last = movePanel(single, 'tasks', 'bottom')
    expect(last.top.active).toBe('git')
  })

  it('collapses an emptied bottom group', () => {
    const next = movePanel(DEFAULT_LAYOUT, 'tasks', 'top')
    expect(next.bottom).toBeNull()
    expect(next.top).toEqual({ panels: ['files', 'git', 'tasks'], active: 'tasks' })
  })

  it('promotes the bottom group when the top empties', () => {
    const two: RightLayout = {
      top: { panels: ['files'], active: 'files' },
      bottom: { panels: ['git', 'tasks'], active: 'tasks' },
      ratio: 0.4
    }
    const next = movePanel(two, 'files', 'bottom')
    expect(next.top).toEqual({ panels: ['git', 'tasks', 'files'], active: 'files' })
    expect(next.bottom).toBeNull()
    expect(next.ratio).toBe(0.4)
  })

  it('moving the only panel of a lone group to a new bottom changes nothing', () => {
    const lone: RightLayout = { top: { panels: ['git'], active: 'git' }, bottom: null, ratio: 0.5 }
    expect(movePanel(lone, 'git', 'bottom')).toEqual(lone)
  })

  it('clamps the ratio and ignores non-numbers', () => {
    expect(setRatio(DEFAULT_LAYOUT, 0.01).ratio).toBe(0.15)
    expect(setRatio(DEFAULT_LAYOUT, 0.99).ratio).toBe(0.85)
    expect(setRatio(DEFAULT_LAYOUT, 0.3).ratio).toBe(0.3)
    expect(setRatio(DEFAULT_LAYOUT, Number.NaN)).toBe(DEFAULT_LAYOUT)
  })

  it('drops on a body by half with one group, by group with two', () => {
    expect(dropTarget(single, 'top', 'bottom')).toBe('bottom')
    expect(dropTarget(single, 'top', 'top')).toBe('top')
    expect(dropTarget(DEFAULT_LAYOUT, 'top', 'bottom')).toBe('top')
    expect(dropTarget(DEFAULT_LAYOUT, 'bottom', 'top')).toBe('bottom')
  })

  describe('normalize', () => {
    it('falls back to the default for unusable input', () => {
      for (const raw of [null, undefined, 42, 'x', {}, { top: { panels: [] } }, { top: { panels: ['nope'] } }]) {
        expect(normalize(raw)).toEqual(DEFAULT_LAYOUT)
      }
    })

    it('keeps a valid layout as is', () => {
      expect(normalize(JSON.parse(JSON.stringify(DEFAULT_LAYOUT)))).toEqual(DEFAULT_LAYOUT)
    })

    it('drops unknown and repeated ids, appends missing ones to the top', () => {
      const next = normalize({
        top: { panels: ['git', 'bogus', 'git'], active: 'bogus' },
        bottom: { panels: ['git'], active: 'git' },
        ratio: 0.5
      })
      expect(next).toEqual({ top: { panels: ['git', 'files', 'tasks'], active: 'git' }, bottom: null, ratio: 0.5 })
    })

    it('builds a top group from the missing panels when only a bottom survives', () => {
      const next = normalize({ top: null, bottom: { panels: ['tasks'], active: 'tasks' }, ratio: 2 })
      expect(next.top).toEqual({ panels: ['files', 'git'], active: 'files' })
      expect(next.bottom).toEqual({ panels: ['tasks'], active: 'tasks' })
      expect(next.ratio).toBe(0.85)
    })

    it('defaults a missing ratio', () => {
      expect(normalize({ top: { panels: ['files', 'git', 'tasks'], active: 'tasks' } }).ratio).toBe(0.55)
    })
  })
})
