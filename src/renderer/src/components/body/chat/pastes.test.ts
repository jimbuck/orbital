import { describe, expect, it } from 'vitest'
import { expandPastes, livePastes, markerAt, nextPasteId, pasteMarker, removeMarker, shouldCondense, type Paste } from './pastes'

const long = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')
const p1: Paste = { id: 1, text: long }
const p2: Paste = { id: 2, text: 'x'.repeat(1500) }

describe('pastes', () => {
  it('condenses many lines or many characters, and leaves a short paste alone', () => {
    expect(shouldCondense(long)).toBe(true)
    expect(shouldCondense(p2.text)).toBe(true)
    expect(shouldCondense('a few\nshort lines')).toBe(false)
  })

  it('names a paste by its lines, or its length when it is one line', () => {
    expect(pasteMarker(p1)).toBe('[Pasted text #1 +12 lines]')
    expect(pasteMarker(p2)).toBe('[Pasted text #2 · 1,500 chars]')
  })

  it('expands each marker into its text on send', () => {
    const text = `before ${pasteMarker(p1)} after`
    expect(expandPastes(text, [p1, p2])).toBe(`before ${long} after`)
  })

  it('finds the marker a Backspace or Delete would cut into', () => {
    const text = `ab ${pasteMarker(p1)} cd`
    const start = 3
    const end = start + pasteMarker(p1).length
    expect(markerAt(text, [p1], end, 'back')?.start).toBe(start)
    expect(markerAt(text, [p1], end - 4, 'back')?.end).toBe(end)
    expect(markerAt(text, [p1], start, 'back')).toBeNull()
    expect(markerAt(text, [p1], start, 'forward')?.end).toBe(end)
    expect(markerAt(text, [p1], end, 'forward')).toBeNull()
  })

  it('drops a paste whose marker is gone, and numbers the next one past the highest', () => {
    expect(livePastes(`only ${pasteMarker(p2)}`, [p1, p2])).toEqual([p2])
    expect(nextPasteId([p1, p2])).toBe(3)
    expect(nextPasteId([])).toBe(1)
  })

  it('removes a marker and the double space it leaves', () => {
    expect(removeMarker(`a ${pasteMarker(p1)} b`, p1)).toBe('a b')
  })
})
