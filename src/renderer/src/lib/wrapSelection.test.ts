import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installWrapSelection, wrapped } from './wrapSelection'

describe('wrapped', () => {
  it('wraps the selection with the pair and keeps the inner text selected', () => {
    expect(wrapped('call foo now', 5, 8, '(')).toEqual({ value: 'call (foo) now', start: 6, end: 9 })
    expect(wrapped('x', 0, 1, '`')).toEqual({ value: '`x`', start: 1, end: 2 })
  })
  it('does nothing with no selection, or a key that is not a pair', () => {
    expect(wrapped('abc', 1, 1, '(')).toBeNull()
    expect(wrapped('abc', 0, 2, 'a')).toBeNull()
  })
})

describe('typing over a selection', () => {
  let uninstall: () => void
  let input: string[]

  beforeEach(() => {
    uninstall = installWrapSelection(document)
    input = []
  })
  afterEach(() => {
    uninstall()
    document.body.innerHTML = ''
  })

  const field = <T extends HTMLTextAreaElement | HTMLInputElement>(el: T, value: string, start: number, end: number): T => {
    el.value = value
    document.body.appendChild(el)
    el.addEventListener('input', () => input.push(el.value))
    el.setSelectionRange(start, end)
    return el
  }
  const key = (el: Element, k: string, init: KeyboardEventInit = {}): boolean =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))

  it('wraps in a textarea, twice for bold, and says so with an input event', () => {
    const ta = field(document.createElement('textarea'), 'make it bold', 8, 12)
    expect(key(ta, '*')).toBe(false)
    expect(key(ta, '*')).toBe(false)
    expect(ta.value).toBe('make it **bold**')
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([10, 14])
    expect(input).toEqual(['make it *bold*', 'make it **bold**'])
  })

  it('wraps in a text input too', () => {
    const el = field(document.createElement('input'), 'fix login', 4, 9)
    key(el, '`')
    expect(el.value).toBe('fix `login`')
  })

  it('types normally with nothing selected, with a modifier, or in the terminal', () => {
    const ta = field(document.createElement('textarea'), 'abc', 1, 1)
    expect(key(ta, '(')).toBe(true)
    ta.setSelectionRange(0, 3)
    expect(key(ta, '(', { ctrlKey: true })).toBe(true)
    const term = field(document.createElement('textarea'), 'ls', 0, 2)
    term.className = 'xterm-helper-textarea'
    expect(key(term, '(')).toBe(true)
    expect(input).toEqual([])
  })
})
