import { describe, expect, it } from 'vitest'
import { diffLines, editStat, editToFileDiff } from './editDiff'

describe('diffLines', () => {
  it('keeps shared lines and marks what was removed and added', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc')).toEqual([
      { op: 'same', text: 'a' },
      { op: 'del', text: 'b' },
      { op: 'add', text: 'B' },
      { op: 'same', text: 'c' }
    ])
  })

  it('finds an insertion in the middle without touching the rest', () => {
    const ops = diffLines('one\ntwo\nthree', 'one\ntwo\ninserted\nthree')
    expect(ops.filter((o) => o.op !== 'same')).toEqual([{ op: 'add', text: 'inserted' }])
  })

  it('treats a trailing newline as ending the last line, and CRLF as LF', () => {
    expect(diffLines('a\r\nb\r\n', 'a\nb')).toEqual([
      { op: 'same', text: 'a' },
      { op: 'same', text: 'b' }
    ])
  })

  it('diffs against nothing in either direction', () => {
    expect(diffLines('', 'x\ny')).toEqual([
      { op: 'add', text: 'x' },
      { op: 'add', text: 'y' }
    ])
    expect(diffLines('x', '')).toEqual([{ op: 'del', text: 'x' }])
  })

  it('falls back to remove-all, add-all for a pair too large to align', () => {
    const a = Array.from({ length: 1300 }, (_, i) => `a${i}`).join('\n')
    const b = Array.from({ length: 1300 }, (_, i) => `b${i}`).join('\n')
    const ops = diffLines(a, b)
    expect(ops).toHaveLength(2600)
    expect(ops[0].op).toBe('del')
    expect(ops[2599].op).toBe('add')
  })
})

describe('editToFileDiff', () => {
  it('signs every line, so DiffView does not eat a context line’s indentation', () => {
    const diff = editToFileDiff({ path: 'a.ts', edits: [{ old: '  keep\n  old', new: '  keep\n  new' }] })
    expect(diff.lines.map((l) => [l.type, l.text])).toEqual([
      ['context', '   keep'],
      ['del', '-  old'],
      ['add', '+  new']
    ])
    expect(diff).toMatchObject({ path: 'a.ts', additions: 1, deletions: 1, binary: false })
  })

  it('leaves line numbers blank for a replacement: they would be positions in the snippet, not the file', () => {
    const diff = editToFileDiff({ path: 'a.ts', edits: [{ old: 'a\nb', new: 'a\nc' }] })
    expect(diff.lines.every((l) => l.oldNo === null && l.newNo === null)).toBe(true)
  })

  it('numbers a created file from 1', () => {
    const diff = editToFileDiff({ path: 'new.ts', created: true, edits: [{ old: '', new: 'one\ntwo\n' }] })
    expect(diff.lines.map((l) => [l.type, l.newNo])).toEqual([
      ['add', 1],
      ['add', 2]
    ])
    expect(diff.additions).toBe(2)
  })

  it('drops unchanged lines far from a change and marks where it skipped', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`)
    const changed = lines.map((l, i) => (i === 2 || i === 17 ? `${l} changed` : l))
    const diff = editToFileDiff({ path: 'a.ts', edits: [{ old: lines.join('\n'), new: changed.join('\n') }] })
    const kinds = diff.lines.map((l) => l.type)
    expect(kinds.filter((k) => k === 'hunk')).toHaveLength(1)
    // 3 lines of context either side of each change, and nothing from the middle.
    expect(diff.lines.some((l) => l.text === ' line 10')).toBe(false)
    expect(diff.lines.some((l) => l.text === ' line 5')).toBe(true)
    expect(diff.additions).toBe(2)
    expect(diff.deletions).toBe(2)
  })

  it('heads each replacement of a multi-edit with its place in the set', () => {
    const diff = editToFileDiff({
      path: 'a.ts',
      edits: [
        { old: 'a', new: 'b' },
        { old: 'c', new: 'd' }
      ]
    })
    expect(diff.lines.filter((l) => l.type === 'hunk').map((l) => l.text)).toEqual(['change 1 of 2', 'change 2 of 2'])
  })
})

describe('editStat', () => {
  it('counts added and removed lines across every replacement', () => {
    expect(
      editStat({
        path: 'a.ts',
        edits: [
          { old: 'a\nb', new: 'a\nc\nd' },
          { old: 'x', new: '' }
        ]
      })
    ).toEqual({ additions: 2, deletions: 2 })
  })
})
