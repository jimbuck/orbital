/**
 * The light Markdown the composer shows as you type: `code`, ```fenced
 * blocks```, **bold** and *italic*. Only colour and a background tint mark
 * them, never a different font, size or weight: the marks are drawn on a layer
 * behind the textarea, and anything that changed a glyph's width would put the
 * caret out of line with the text it sits in.
 */

export type MarkKind = 'plain' | 'mark' | 'code' | 'fence' | 'bold' | 'italic'

export interface MarkSegment {
  kind: MarkKind
  text: string
}

// Order matters: a fence before inline code, bold before italic.
const TOKEN = new RegExp(
  [
    '```[\\s\\S]*?(?:```|$)', // a fenced block, open to the end while it is being typed
    '`[^`\\n]+`', // inline code, on one line
    '\\*\\*(?=\\S)[^*\\n]*?\\S\\*\\*', // **bold**
    '(?<![*\\w])\\*(?=[^\\s*])(?:[^*\\n]*?[^\\s*])?\\*(?![*\\w])' // *italic* (one letter too), not inside a word
  ].join('|'),
  'g'
)

/** Split `text` into the runs the composer colours; joined back they are `text` exactly. */
export function composerMarks(text: string): MarkSegment[] {
  const out: MarkSegment[] = []
  const push = (kind: MarkKind, s: string): void => {
    if (!s) return
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.text += s
    else out.push({ kind, text: s })
  }
  let at = 0
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0]
    const start = m.index ?? 0
    push('plain', text.slice(at, start))
    if (t.startsWith('```')) push('fence', t)
    else if (t.startsWith('`')) {
      push('mark', '`')
      push('code', t.slice(1, -1))
      push('mark', '`')
    } else if (t.startsWith('**')) {
      push('mark', '**')
      push('bold', t.slice(2, -2))
      push('mark', '**')
    } else {
      push('mark', '*')
      push('italic', t.slice(1, -1))
      push('mark', '*')
    }
    at = start + t.length
  }
  push('plain', text.slice(at))
  return out
}
