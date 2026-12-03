/**
 * Long pastes in the composer, held as attachments.
 *
 * A paste over a few lines (or a few screens of one line) goes into the box as
 * a short marker, `[Pasted text #1 +42 lines]`, with the text itself kept
 * beside it and shown as an attachment chip. The marker is one unit to the
 * keyboard: Backspace at its end or Delete at its start takes the whole of it,
 * and the paste with it. On send each marker still in the text is swapped for
 * what it stands for; a paste whose marker was deleted or edited away is not
 * sent.
 */

export interface Paste {
  /** Numbered from 1 within the draft, in the order pasted. */
  id: number
  text: string
}

/** Pastes at or over either limit are condensed. */
const MIN_LINES = 8
const MIN_CHARS = 1000

export function shouldCondense(text: string): boolean {
  return text.length >= MIN_CHARS || lineCount(text) >= MIN_LINES
}

export function lineCount(text: string): number {
  return text.replace(/\n$/, '').split('\n').length
}

/** What a paste is called in the text and on its chip. */
export function pasteLabel(p: Paste): string {
  const lines = lineCount(p.text)
  return lines > 1 ? `Pasted text #${p.id} +${lines} lines` : `Pasted text #${p.id} · ${p.text.length.toLocaleString()} chars`
}

export function pasteMarker(p: Paste): string {
  return `[${pasteLabel(p)}]`
}

/** The next id for a paste added to this draft. */
export function nextPasteId(pastes: readonly Paste[]): number {
  return pastes.reduce((max, p) => Math.max(max, p.id), 0) + 1
}

/** Where each paste's marker sits in the text, in text order. */
export function markerRanges(text: string, pastes: readonly Paste[]): { paste: Paste; start: number; end: number }[] {
  const out: { paste: Paste; start: number; end: number }[] = []
  for (const p of pastes) {
    const m = pasteMarker(p)
    for (let i = text.indexOf(m); i !== -1; i = text.indexOf(m, i + m.length)) out.push({ paste: p, start: i, end: i + m.length })
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * The marker a Backspace (`back`) or Delete at `caret` would cut into, so the
 * key takes it whole. Backspace: the caret is at its end or inside it; Delete:
 * at its start or inside it.
 */
export function markerAt(
  text: string,
  pastes: readonly Paste[],
  caret: number,
  dir: 'back' | 'forward'
): { paste: Paste; start: number; end: number } | null {
  for (const r of markerRanges(text, pastes)) {
    if (dir === 'back' ? caret > r.start && caret <= r.end : caret >= r.start && caret < r.end) return r
  }
  return null
}

/** The pastes whose marker is still in the text. */
export function livePastes(text: string, pastes: readonly Paste[]): Paste[] {
  return pastes.filter((p) => text.includes(pasteMarker(p)))
}

/** The text to send: every marker replaced by the text it stands for. */
export function expandPastes(text: string, pastes: readonly Paste[]): string {
  let out = text
  for (const p of pastes) out = out.split(pasteMarker(p)).join(p.text)
  return out
}

/** Take a paste's marker out of the text (every copy of it), tidying the space it leaves. */
export function removeMarker(text: string, p: Paste): string {
  const m = pasteMarker(p)
  let out = text
  for (let i = out.indexOf(m); i !== -1; i = out.indexOf(m, i)) {
    // A marker between two spaces takes one of them with it; other spacing is left be.
    const spaced = out[i - 1] === ' ' && (out[i + m.length] === ' ' || i + m.length === out.length)
    out = out.slice(0, spaced ? i - 1 : i) + out.slice(i + m.length)
  }
  return out
}
