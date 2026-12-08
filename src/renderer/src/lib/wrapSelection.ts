/**
 * Typing a bracket, quote or Markdown marker over selected text wraps the
 * selection instead of replacing it, in every text box in the app (the chat
 * composer, the commit message, a task's title and notes): select a word,
 * type ` and it is `code`; type * twice and it is **bold**. The wrapped text
 * stays selected, so marks stack.
 *
 * One listener on the document, so no box has to opt in. Code editors
 * (CodeMirror, contenteditable) and the terminal's hidden textarea keep their
 * own behaviour.
 */

/** Opening character → closing character. */
export const WRAP_PAIRS: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '`': '`',
  '"': '"',
  "'": "'",
  '*': '*',
  _: '_',
  '~': '~'
}

/** The result of wrapping `value`'s selection [start, end) with `open`: the new value and the inner selection. */
export function wrapped(
  value: string,
  start: number,
  end: number,
  open: string
): { value: string; start: number; end: number } | null {
  const close = WRAP_PAIRS[open]
  if (close === undefined || start === end) return null
  const inner = value.slice(start, end)
  return { value: value.slice(0, start) + open + inner + close + value.slice(end), start: start + open.length, end: end + open.length }
}

type TextField = HTMLTextAreaElement | HTMLInputElement

const TEXT_INPUTS = new Set(['text', 'search', 'url', ''])

/** A plain text box this applies to. */
function textField(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) {
    // xterm.js types through a hidden textarea; the terminal is not a text box.
    if (target.classList.contains('xterm-helper-textarea')) return null
  } else if (!(target instanceof HTMLInputElement) || !TEXT_INPUTS.has(target.type)) return null
  if (target.readOnly || target.disabled || target.dataset.noWrapSelection !== undefined) return null
  return target
}

/**
 * Replace the selection with `text` the way typing would: through the
 * browser's own editing, so it lands on the undo stack and frameworks see an
 * ordinary input event. Where that is unavailable (tests), set the value and
 * announce it.
 */
function insertText(field: TextField, text: string): void {
  const doc = field.ownerDocument
  if (typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text)) return
  field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Wrap the field's selection with `open` if there is one. True when it did. */
export function wrapFieldSelection(field: TextField, open: string): boolean {
  const start = field.selectionStart
  const end = field.selectionEnd
  if (start === null || end === null) return false
  const next = wrapped(field.value, start, end, open)
  if (!next) return false
  insertText(field, open + field.value.slice(start, end) + WRAP_PAIRS[open])
  field.setSelectionRange(next.start, next.end)
  return true
}

/** Install the listener on `doc`; returns an uninstall. */
export function installWrapSelection(doc: Document = document): () => void {
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    if (WRAP_PAIRS[e.key] === undefined) return
    const field = textField(e.target)
    if (!field || field.selectionStart === field.selectionEnd) return
    if (wrapFieldSelection(field, e.key)) e.preventDefault()
  }
  doc.addEventListener('keydown', onKeyDown, true)
  return () => doc.removeEventListener('keydown', onKeyDown, true)
}
