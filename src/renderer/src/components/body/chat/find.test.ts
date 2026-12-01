import { describe, expect, it } from 'vitest'
import { fixtureItems, longHistory } from './fixtures'
import { findHits, itemSearchText, openPathFor, paintFindHighlights, rowOf, textRanges } from './find'

describe('findHits', () => {
  it('counts every occurrence across the conversation, in order, caselessly by default', () => {
    const hits = findHits(fixtureItems, 'status', false)
    // The prompt says it once; the reply says it many times.
    expect(hits[0]).toEqual({ itemId: 'u1', nth: 0 })
    expect(hits.filter((h) => h.itemId === 'a2').map((h) => h.nth)).toEqual(
      Array.from({ length: hits.filter((h) => h.itemId === 'a2').length }, (_, i) => i)
    )
    expect(findHits(fixtureItems, 'STATUS', true)).toEqual([])
    expect(findHits(fixtureItems, '', false)).toEqual([])
  })

  it('reaches into tool output, thinking and plans, which the page keeps folded', () => {
    expect(findHits(fixtureItems, 'AssertionError', true)).toEqual([{ itemId: 't-test-fail', nth: 0 }])
    expect(findHits(fixtureItems, 'who calls', false)).toEqual([{ itemId: 'th1', nth: 0 }])
    expect(findHits(fixtureItems, 'tab strip in the app', false)).toEqual([{ itemId: 'plan1', nth: 0 }])
  })

  it('stays quick over a long history', () => {
    const items = longHistory(3000)
    const started = performance.now()
    const hits = findHits(items, 'haystack', false)
    expect(hits).toHaveLength(Math.ceil(3000 / 7))
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('itemSearchText', () => {
  it('covers a tool’s title and output', () => {
    const tool = fixtureItems.find((i) => i.id === 't-grep')!
    expect(itemSearchText(tool)).toContain('statusReported')
    expect(itemSearchText(tool)).toContain('hooks.ts:44')
  })
})

describe('openPathFor', () => {
  it('names the item and every tool call it is nested under', () => {
    expect([...openPathFor(fixtureItems, 't-task-read')]).toEqual(['t-task-read', 't-task'])
    expect([...openPathFor(fixtureItems, 'a2')]).toEqual(['a2'])
    expect(openPathFor(fixtureItems, null).size).toBe(0)
  })
})

describe('painting', () => {
  const page = (): HTMLElement => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-item-id="a"><p>alpha beta</p><div data-item-id="child"><p>beta inside</p></div><p>BETA again</p></div>' +
      '<div data-find-skip><input value="beta"><span>beta</span></div>' +
      '<div data-item-id=\'q"1\'><p>gamma</p></div>'
    return root
  }

  it('ranges every rendered occurrence, skipping find’s own controls', () => {
    const root = page()
    expect(textRanges(root, 'beta', false)).toHaveLength(3)
    expect(textRanges(root, 'beta', true)).toHaveLength(2)
    expect(textRanges(root, 'beta', false).map((r) => r.toString())).toEqual(['beta', 'beta', 'BETA'])
  })

  it('points at the nth occurrence that belongs to the hit’s own row, not a nested one', () => {
    const root = page()
    const target = paintFindHighlights(root, 'beta', false, { itemId: 'a', nth: 1 })
    expect(target).toBeInstanceOf(Range)
    expect((target as Range).toString()).toBe('BETA')
    const nested = paintFindHighlights(root, 'beta', false, { itemId: 'child', nth: 0 })
    expect((nested as Range).startContainer.parentElement?.closest('[data-item-id]')?.getAttribute('data-item-id')).toBe('child')
  })

  it('falls back to the row when the page cannot show the occurrence, and to null when the row is not mounted', () => {
    const root = page()
    expect(paintFindHighlights(root, '**', false, { itemId: 'a', nth: 0 })).toBe(rowOf(root, 'a'))
    expect(paintFindHighlights(root, 'beta', false, { itemId: 'not-here', nth: 0 })).toBeNull()
  })

  it('finds a row whose id needs quoting', () => {
    expect(rowOf(page(), 'q"1')?.textContent).toBe('gamma')
  })
})
