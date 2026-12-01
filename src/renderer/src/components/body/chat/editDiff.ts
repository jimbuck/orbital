import type { DiffLine, FileDiff } from '@shared/types'
import type { ToolEdit } from '@shared/chat'

/**
 * A `FileDiff` for a tool's edit, so an Edit / Write card can go through the
 * same `DiffView` as the git panel.
 *
 * What a tool reports is not a diff of the file. It is the text it replaced
 * and the text it put there (`old` → `new`), once per replacement, with no
 * word of where in the file that was. So:
 *
 *  - each replacement is line-diffed on its own, and becomes one hunk;
 *  - line numbers are left blank for a replacement, since any number here
 *    would be a position in the snippet dressed up as a position in the file.
 *    A created file is the exception: its one "replacement" IS the file, so
 *    its lines are numbered from 1;
 *  - unchanged lines far from a change are dropped, as git would drop them.
 *
 * `text` carries the leading sign (`+`, `-`, space) because `DiffView` strips
 * one: without it, every context line would lose its first column of
 * indentation.
 */

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 3

/** Above this many cell comparisons the LCS table is skipped (see `diffLines`). */
const MAX_CELLS = 1_500_000

export type LineOp = { op: 'same' | 'del' | 'add'; text: string }

function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  // A trailing newline ends the last line; it does not start an empty one.
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
}

/**
 * Line-level diff of two texts: a longest-common-subsequence walk over the
 * lines that differ once the shared head and tail are set aside. Tool edits are
 * small, so the quadratic table is the simple right answer; a pair too large
 * for it (a whole generated file rewritten) falls back to "all of the old, then
 * all of the new", which is still a correct diff, just not a minimal one.
 */
export function diffLines(oldText: string, newText: string): LineOp[] {
  const a = splitLines(oldText)
  const b = splitLines(newText)

  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++

  const out: LineOp[] = []
  for (let i = 0; i < head; i++) out.push({ op: 'same', text: a[i] })

  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  const n = am.length
  const m = bm.length

  if (n * m > MAX_CELLS) {
    for (const text of am) out.push({ op: 'del', text })
    for (const text of bm) out.push({ op: 'add', text })
  } else if (n > 0 || m > 0) {
    // lcs[i][j] = length of the LCS of am[i..] and bm[j..], flattened.
    const w = m + 1
    const lcs = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        out.push({ op: 'same', text: am[i] })
        i++
        j++
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
        out.push({ op: 'del', text: am[i++] })
      } else {
        out.push({ op: 'add', text: bm[j++] })
      }
    }
    while (i < n) out.push({ op: 'del', text: am[i++] })
    while (j < m) out.push({ op: 'add', text: bm[j++] })
  }

  for (let i = a.length - tail; i < a.length; i++) out.push({ op: 'same', text: a[i] })
  return out
}

/** Which ops survive: every change, and `CONTEXT` unchanged lines either side of one. */
function keepMask(ops: readonly LineOp[]): boolean[] {
  const keep = new Array<boolean>(ops.length).fill(false)
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].op === 'same') continue
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k++) keep[k] = true
  }
  return keep
}

/** Build the diff a tool card shows for `edit`. */
export function editToFileDiff(edit: ToolEdit): FileDiff {
  const lines: DiffLine[] = []
  let additions = 0
  let deletions = 0
  const many = edit.edits.length > 1

  edit.edits.forEach((change, index) => {
    const ops = diffLines(change.old, change.new)
    // A new file is shown whole and numbered; a replacement is not (see above).
    const whole = change.old === '' && (edit.created === true || edit.edits.length === 1)
    const keep = whole ? ops.map(() => true) : keepMask(ops)

    if (many) lines.push({ type: 'hunk', oldNo: null, newNo: null, text: `change ${index + 1} of ${edit.edits.length}` })

    let newNo = 0
    let gap = false
    let shown = 0
    ops.forEach((op, i) => {
      if (op.op !== 'del') newNo++
      if (!keep[i]) {
        gap = true
        return
      }
      // Lines were skipped between two shown stretches of one replacement.
      if (gap && shown > 0) lines.push({ type: 'hunk', oldNo: null, newNo: null, text: '' })
      gap = false
      shown++
      if (op.op === 'add') {
        additions++
        lines.push({ type: 'add', oldNo: null, newNo: whole ? newNo : null, text: `+${op.text}` })
      } else if (op.op === 'del') {
        deletions++
        lines.push({ type: 'del', oldNo: null, newNo: null, text: `-${op.text}` })
      } else {
        lines.push({ type: 'context', oldNo: null, newNo: whole ? newNo : null, text: ` ${op.text}` })
      }
    })
  })

  return { path: edit.path, additions, deletions, lines, binary: false }
}

/** Added and removed line counts, for the collapsed card (no hunk building). */
export function editStat(edit: ToolEdit): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const change of edit.edits) {
    for (const op of diffLines(change.old, change.new)) {
      if (op.op === 'add') additions++
      else if (op.op === 'del') deletions++
    }
  }
  return { additions, deletions }
}
