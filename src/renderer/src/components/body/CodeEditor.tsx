import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  findError,
  findMatches,
  nextMatchIndex,
  replacementFor,
  selectionQuery,
  type FindMatch
} from '@renderer/lib/findInFile'
import { foldProjection, NO_FOLDS } from '@renderer/lib/folding'
import FindBar, { type FindToggles } from './FindBar'
import { useThemeId } from '@renderer/lib/theme'
import { editCopy, editCut, editPaste, editSelectAll } from '@renderer/lib/editActions'
import { clampMenuPos, type MenuPos } from '../rail/menu'
import EditorContextMenu, { EDITOR_MENU_HEIGHT, EDITOR_MENU_WIDTH, type EditorAction } from './EditorContextMenu'
import { HIGHLIGHT_MAX, highlightHtml, langFor } from '@renderer/lib/highlight'
import { useTextSurface } from '@renderer/lib/textSurface'
import { shortcutLabel } from '@renderer/lib/platform'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/* ---- Syntax highlighting (shiki, loaded lazily) -------------------------- */

/**
 * Editable source view with live syntax highlighting: a transparent-text
 * textarea (caret + input) stacked over a shiki-rendered mirror of the draft,
 * with a line-number gutter down the left and highlight layers on top. Where
 * each of those goes, and how it follows the scroll, is lib/textSurface's
 * business: every layer takes its box and its scroll follower from there. Falls
 * back to a plain visible textarea when the grammar is unknown or the file is
 * too large to highlight.
 *
 * The gutter is painted LAST (on top) with an opaque background: padding
 * scrolls with content in a textarea, so on a horizontal scroll the text would
 * otherwise slide out under the numbers. It ignores the pointer, so clicks
 * there still land in the textarea.
 */
/**
 * Highlight rectangles are cheap but not free, and a one-character query in a
 * large file can match thousands of times. Past this the count is still exact —
 * it is only the painting that stops, plus the current match, which is drawn
 * however far down the list it is.
 */
const MAX_HIGHLIGHTS = 1000

/** Lines in a text, without splitting it. */
function countLines(text: string): number {
  let n = 1
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++
  return n
}

export default function CodeEditor({
  path,
  value,
  onChange,
  reveal,
  findSeq = 0,
  replaceSeq = 0
}: {
  path: string
  value: string
  onChange: (next: string) => void
  /**
   * Scroll a 1-based line into view and flash it — where a content-search hit
   * lands. `seq` makes asking for the same line twice a fresh request.
   */
  reveal?: { line: number; seq: number }
  /**
   * Bumped to open the find bar (Ctrl+F), which is caught at the tab level so
   * it works from the file tree too. A counter rather than a boolean for the
   * same reason `reveal` carries one: asking twice has to mean something, here
   * "re-select what is already in the box".
   */
  findSeq?: number
  /** Bumped to open the bar with its replace row showing (Ctrl+H). */
  replaceSeq?: number
}): JSX.Element {
  const [html, setHtml] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ pos: MenuPos; hasSelection: boolean } | null>(null)
  // The display row the flash band of a revealed line is over, while it shows.
  const [bandRow, setBandRow] = useState<number | null>(null)
  const theme = useThemeId()
  // Find state. The query and the case toggle are kept SEPARATELY from whether
  // the bar is open, so closing it and reopening picks up what you last looked
  // for rather than an empty box.
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findToggles, setFindToggles] = useState<FindToggles>({ caseSensitive: false, wholeWord: false, regex: false })
  const [matchIndex, setMatchIndex] = useState(0)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replacement, setReplacement] = useState('')
  // Which box a Ctrl+F / Ctrl+H should leave focus in. One counter for both, so
  // whichever was pressed last wins.
  const [findFocus, setFindFocus] = useState<{ seq: number; target: 'find' | 'replace' }>({ seq: 0, target: 'find' })
  // Set by Replace: once the edit has landed and the matches are recomputed,
  // move on to the next one, the way VS Code's Replace does.
  const stepAfterReplaceRef = useRef(false)
  // The selection, for highlighting its other occurrences. Display offsets.
  const [sel, setSel] = useState<{ start: number; end: number } | null>(null)
  const selTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // wrap="off" on the textarea means a source line is exactly one visual line,
  // so a plain count is all the gutter's width needs.
  const lineCount = useMemo(() => countLines(value), [value])
  const surface = useTextSurface(lineCount)
  const { geometry, tabSize } = surface
  const taRef = surface.textareaRef

  // Folding. `foldState` holds the DOCUMENT lines of the folded ranges, tagged
  // with the file so switching files starts unfolded. `view` is the text with
  // those folded away, and the only thing here that knows how a position in the
  // textarea (the DISPLAY: `view.text`, its rows and offsets) relates to one in
  // `value` — see lib/folding. Whatever speaks to the textarea — the selection,
  // find matches, highlight rows — is in display terms; whatever outlives a
  // change of folds — the fold lines, a caret being carried across — is in
  // document terms.
  const [foldState, setFoldState] = useState<{ path: string; starts: ReadonlySet<number> }>({ path, starts: NO_FOLDS })
  const lang = langFor(path)
  const rawFolds = foldState.path === path ? foldState.starts : NO_FOLDS
  const view = useMemo(() => foldProjection(value, rawFolds, { tabSize, lang }), [value, rawFolds, tabSize, lang])
  const display = view.text
  // An edit can leave a fold pointing at a line that no longer starts a block.
  useEffect(() => {
    if (view.folds.size !== rawFolds.size) setFoldState({ path, starts: view.folds })
  }, [view, rawFolds, path])
  // What to put back after the display text is swapped under the caret:
  // document offsets, and the scroll position when it should not move.
  const pendingSelRef = useRef<{ start: number; end: number; top: number | null } | null>(null)

  // Find works on what is on screen: a match inside a fold has nowhere to be
  // drawn, and unfolding to reach it would fight the person who folded it.
  const findOptions = useMemo(() => ({ ...findToggles, tabSize }), [findToggles, tabSize])
  const matches = useMemo(
    () => (findOpen ? findMatches(display, findQuery, findOptions) : []),
    [findOpen, findQuery, findOptions, display]
  )
  const queryError = findOpen ? findError(findQuery, findOptions) : null

  // Selection highlight: every OTHER place the selected text appears, the way
  // VS Code lights them up. Case-sensitive, since a selection is an exact
  // string. Off while the find bar is open, which draws its own highlights
  // (and selects each match it lands on, so the two would double up).
  const selText = !findOpen && sel ? selectionQuery(display, sel.start, sel.end) : null
  const occurrences = useMemo(
    () =>
      selText && sel
        ? findMatches(display, selText, { caseSensitive: true, tabSize }).filter((m) => m.start !== sel.start)
        : [],
    [selText, sel, display, tabSize]
  )
  // An edit can shrink the match list under the current index.
  const current = matches.length === 0 ? -1 : Math.min(matchIndex, matches.length - 1)

  const lineNumbers = useMemo(() => Array.from({ length: view.rowCount }, (_, row) => view.lineAt(row) + 1).join('\n'), [view])

  useEffect(() => {
    const lang = langFor(path)
    if (!lang || value.length > HIGHLIGHT_MAX) {
      setHtml(null)
      return
    }
    let alive = true
    // Tiny debounce so fast typing doesn't queue a highlight per keystroke.
    const t = setTimeout(() => {
      // The trailing newline keeps the mirror's height in step with the
      // textarea when the draft ends mid-newline.
      void highlightHtml(value + '\n', lang, theme)
        .then((h) => {
          if (alive) setHtml(h)
        })
        .catch(() => {
          if (alive) setHtml(null)
        })
    }, 30)
    return () => {
      alive = false
      clearTimeout(t)
    }
    // theme is a dep so the mirror re-highlights when the app theme flips.
  }, [path, value, theme])
  const shownHtml = useMemo(() => (html === null ? null : view.filterHtml(html)), [html, view])

  // Centre the requested line and flash it. Runs on `seq` so the same line can
  // be asked for again; the band clears itself after a beat.
  const revealSeq = reveal?.seq ?? 0
  const revealLine = reveal?.line
  // A hit inside a fold opens the fold(s) around it first.
  const revealRow = revealLine === undefined ? 0 : view.rowOf(revealLine - 1)
  const revealHidden = revealRow === -1
  useEffect(() => {
    const ta = taRef.current
    if (!ta || revealLine === undefined || revealLine < 1) return
    if (revealHidden) {
      setFoldState({ path, starts: view.reveal(revealLine - 1) })
      return
    }
    const row = revealRow
    surface.centreRow(row)
    setBandRow(row)
    const timer = setTimeout(() => setBandRow(null), 1800)
    return () => clearTimeout(timer)
    // Keyed on the request alone: re-running on every fold or keystroke would
    // re-scroll away from wherever the user had moved to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealSeq, revealLine, revealHidden])

  /**
   * Swap folds, keeping the caret and scroll position. The textarea's value is
   * about to change under it, which would otherwise dump the caret at the end,
   * so the selection is carried across in DOCUMENT offsets and re-applied by
   * the layout effect below once the new display text is in.
   */
  const commitFolds = (next: ReadonlySet<number>): void => {
    const ta = taRef.current
    if (ta) {
      pendingSelRef.current = {
        start: view.toDocument(ta.selectionStart),
        end: view.toDocument(ta.selectionEnd),
        top: ta.scrollTop
      }
    }
    setFoldState({ path, starts: next })
  }
  const toggleFold = (line: number): void => commitFolds(view.toggle(line))
  /** Ctrl+Shift+[ folds the block around the caret, Ctrl+Shift+] opens the one on its line. */
  const foldAtCaret = (fold: boolean): void => {
    const ta = taRef.current
    if (!ta) return
    const line = view.lineAtOffset(ta.selectionStart)
    if (fold) {
      const next = view.fold(line)
      if (next) commitFolds(next)
    } else if (view.folds.has(line)) {
      toggleFold(line)
    }
  }
  useLayoutEffect(() => {
    const pending = pendingSelRef.current
    pendingSelRef.current = null
    const ta = taRef.current
    if (!pending || !ta) return
    const start = view.toDisplay(pending.start)
    const end = view.toDisplay(pending.end)
    if (ta.selectionStart !== start || ta.selectionEnd !== end) ta.setSelectionRange(start, end)
    if (pending.top !== null) ta.scrollTop = pending.top
    // Keyed on the display text only: it is the swap that needs the caret put back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display])
  // A selection nobody consumed (the swap changed nothing) must not linger.
  useEffect(() => {
    pendingSelRef.current = null
  })

  // Fold markers, drawn in the strip just right of the line numbers.
  const markers = useMemo(
    () =>
      view.markers.map(({ row, line, folded: isFolded }) => (
        <button
          key={line}
          type="button"
          tabIndex={-1}
          data-testid="fold-marker"
          data-folded={isFolded ? 'true' : 'false'}
          aria-label={isFolded ? 'Unfold' : 'Fold'}
          title={shortcutLabel(isFolded ? 'Unfold (Ctrl+Shift+])' : 'Fold (Ctrl+Shift+[)')}
          // Keep focus (and the caret) in the textarea.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleFold(line)}
          style={geometry.rowBox(row)}
          className={`pointer-events-auto inset-x-0 flex items-center justify-center hover:text-accent ${
            isFolded ? 'text-accent' : 'text-faint opacity-0 group-hover:opacity-100'
          }`}
        >
          {isFolded ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
        </button>
      )),
    // toggleFold closes over the current view, which is already in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, geometry]
  )

  /**
   * Put a match on screen and leave the caret on it.
   *
   * The selection is set even though focus is in the find box (Chromium paints
   * no selection on an unfocused textarea, which is why the highlights are
   * drawn by hand at all) — it is what makes closing the bar leave you at the
   * match, ready to type over it.
   *
   * Scrolling only happens when the match is actually off screen. Stepping
   * between two matches you can already see should not yank the viewport.
   */
  const goToMatch = (index: number): void => {
    const ta = taRef.current
    const match = matches[index]
    setMatchIndex(index)
    if (!ta || !match) return
    ta.setSelectionRange(match.start, match.end)
    surface.showCell(match.line - 1, match.column, match.width)
  }

  const step = (forward: boolean): void => {
    const ta = taRef.current
    // From where the caret is, so Enter carries on from wherever you were —
    // and forward/back read from opposite ends of the selection so stepping
    // does not land on the match you are already sitting on.
    const caret = ta ? (forward ? ta.selectionEnd : ta.selectionStart) : 0
    const index = nextMatchIndex(matches, caret, forward)
    if (index !== -1) goToMatch(index)
  }

  const closeFind = (): void => {
    setFindOpen(false)
    const ta = taRef.current
    if (!ta) return
    ta.focus()
    // Focus coming back fires no selection event, and the caret is wherever the
    // last match left it — pick it up so its occurrences light up straight away.
    setSel({ start: ta.selectionStart, end: ta.selectionEnd })
  }

  /**
   * Swap display ranges for new text. `spans` are in display offsets, in order,
   * and never overlap.
   *
   * The textarea's own insertText is used where it can be, so a replace is one
   * native undo step like any other edit. That needs the edit to be a single
   * contiguous range of what is on screen — always true unfolded, and true for
   * one span (a match is one line). Replace All across folds would have that
   * range swallow the hidden lines, so it is applied to the document instead.
   */
  const replaceSpans = (spans: readonly { start: number; end: number; text: string }[]): void => {
    const ta = taRef.current
    if (!ta || spans.length === 0) return
    const first = spans[0]
    const last = spans[spans.length - 1]
    let stitched = ''
    for (let i = 0; i < spans.length; i++) {
      stitched += spans[i].text + (i + 1 < spans.length ? display.slice(spans[i].end, spans[i + 1].start) : '')
    }

    if (!view.isFolded || spans.length === 1) {
      const back = document.activeElement as HTMLElement | null
      ta.focus()
      ta.setSelectionRange(first.start, last.end)
      let ok = false
      try {
        ok = document.execCommand(stitched ? 'insertText' : 'delete', false, stitched)
      } catch {
        ok = false
      }
      if (back && back !== ta) back.focus()
      if (ok) return
    }

    // Fallback (or across folds): rebuild the document and put the caret back.
    let next = ''
    let done = 0
    for (const s of spans) {
      next += value.slice(done, view.toDocument(s.start)) + s.text
      done = view.toDocument(s.end)
    }
    next += value.slice(done)
    const caret = done + (next.length - value.length)
    pendingSelRef.current = { start: caret, end: caret, top: ta.scrollTop }
    onChange(next)
  }

  /**
   * Replace the match under the selection and move to the next one. With the
   * selection somewhere else it only moves — VS Code's rule, so the first press
   * shows you what the second will change.
   */
  const replaceOne = (): void => {
    const ta = taRef.current
    if (!ta || queryError) return
    const match = matches.find((m) => m.start === ta.selectionStart && m.end === ta.selectionEnd)
    if (!match) {
      step(true)
      return
    }
    const text = replacementFor(display, match, findQuery, replacement, findOptions)
    // Nothing to change: no edit means no recomputed matches to step on from.
    if (text === display.slice(match.start, match.end)) {
      step(true)
      return
    }
    stepAfterReplaceRef.current = true
    replaceSpans([{ start: match.start, end: match.end, text }])
  }

  const replaceEvery = (): void => {
    if (matches.length === 0 || queryError) return
    // Expanded against the whole text in one go, so a regex's `$1` and its
    // lookarounds see exactly what they saw when the match was found.
    const spans = matches.map((m: FindMatch) => ({
      start: m.start,
      end: m.end,
      text: replacementFor(display, m, findQuery, replacement, findOptions)
    }))
    replaceSpans(spans)
  }

  useEffect(() => {
    if (!stepAfterReplaceRef.current) return
    stepAfterReplaceRef.current = false
    const ta = taRef.current
    const index = nextMatchIndex(matches, ta ? ta.selectionEnd : 0, true)
    if (index === -1) setMatchIndex(0)
    else goToMatch(index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches])

  /**
   * Ctrl+F / Ctrl+H (caught at the tab, so they work with focus in the tree
   * too). Seeds from the selection the way every find box does; a multi-line
   * selection is not a query, so that one is left out and the last query
   * stands. In regex mode the selection is escaped, so it still finds itself.
   */
  const openFind = (target: 'find' | 'replace'): void => {
    const ta = taRef.current
    const selected = ta ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : ''
    if (selected && !selected.includes('\n')) {
      setFindQuery(findToggles.regex ? selected.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') : selected)
    }
    if (target === 'replace') setReplaceOpen(true)
    setFindFocus((f) => ({ seq: f.seq + 1, target }))
    setFindOpen(true)
  }
  useEffect(() => {
    if (findSeq > 0) openFind('find')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findSeq])
  useEffect(() => {
    if (replaceSeq > 0) openFind('replace')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaceSeq])

  /**
   * Find as you type: every change to the query (or the case toggle, or a
   * fresh Ctrl+F) lands on the first match from wherever the caret is.
   *
   * Deliberately NOT keyed on `value`: an effect that re-selected on every
   * keystroke in the FILE would fight the person editing it, dragging their
   * caret back to a match each time they typed a character. Editing updates the
   * count and the highlights and leaves the caret alone.
   */
  useEffect(() => {
    if (!findOpen) return
    const ta = taRef.current
    const index = nextMatchIndex(matches, ta ? ta.selectionStart : 0, true)
    if (index === -1) setMatchIndex(0)
    else goToMatch(index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery, findToggles, findFocus.seq])

  const openMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    const ta = taRef.current
    if (!ta) return
    setMenu({
      pos: clampMenuPos(e, EDITOR_MENU_WIDTH, EDITOR_MENU_HEIGHT),
      hasSelection: ta.selectionStart !== ta.selectionEnd
    })
  }

  /**
   * The menu's buttons don't take focus, so the textarea is normally still the
   * active element; focus() is belt-and-braces (it keeps the selection range
   * either way) so the focus-dispatched edit helpers can't miss.
   */
  const runAction = (action: EditorAction): void => {
    setMenu(null)
    const ta = taRef.current
    if (!ta) return
    ta.focus()
    switch (action) {
      case 'undo':
        document.execCommand('undo')
        break
      case 'redo':
        document.execCommand('redo')
        break
      case 'cut':
        editCut()
        break
      case 'copy':
        editCopy()
        break
      case 'paste':
        editPaste()
        break
      case 'selectAll':
        editSelectAll()
        break
    }
  }

  return (
    <div className="group relative h-full w-full font-mono text-[12px] leading-[1.6]">
      {shownHtml !== null && (
        <div
          aria-hidden
          data-testid="highlight-mirror"
          className="shiki-view pointer-events-none absolute inset-0 overflow-hidden whitespace-pre pr-4"
          style={geometry.textBox}
        >
          {/* The follower is this wrapper, not shiki's own <pre>: the markup is
              replaced on every re-highlight, and a transform on the old <pre>
              would go with it. */}
          <div ref={surface.follow.both} dangerouslySetInnerHTML={{ __html: shownHtml }} />
        </div>
      )}
      <textarea
        ref={taRef}
        value={display}
        onChange={(e) => {
          // The selection's text just changed under it; the next select event
          // says where it is now.
          setSel(null)
          if (!view.isFolded) {
            onChange(e.target.value)
            return
          }
          // Folded: the textarea holds the display text, so map the edit back.
          const edit = view.edit(e.target.value)
          pendingSelRef.current = { start: edit.caret, end: edit.caret, top: null }
          setFoldState({ path, starts: edit.folds })
          if (!edit.rejected) onChange(edit.value)
        }}
        onScroll={surface.sync}
        onSelect={(e) => {
          const { selectionStart: start, selectionEnd: end } = e.currentTarget
          if (selTimerRef.current) clearTimeout(selTimerRef.current)
          // A collapsed caret clears at once; a selection waits a beat, so
          // dragging across a large file doesn't rescan it on every mouse move.
          if (start === end) setSel(null)
          else selTimerRef.current = setTimeout(() => setSel({ start, end }), 60)
        }}
        onContextMenu={openMenu}
        onKeyDown={(e) => {
          // Tab indents instead of moving focus; execCommand keeps native undo.
          if (e.key === 'Tab') {
            e.preventDefault()
            document.execCommand('insertText', false, '  ')
          } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
            e.preventDefault()
            foldAtCaret(e.code === 'BracketLeft')
          } else if (e.key === 'F3' && findOpen) {
            // The other half of the convention: F3 steps without the bar
            // having to hold focus, so you can search and keep editing.
            e.preventDefault()
            step(!e.shiftKey)
          } else if (e.key === 'Escape' && findOpen) {
            e.preventDefault()
            closeFind()
          }
        }}
        spellCheck={false}
        wrap="off"
        style={geometry.textBox}
        className={`allow-select absolute inset-0 h-full w-full resize-none whitespace-pre bg-transparent pr-4 font-mono text-[12px] leading-[1.6] ${
          shownHtml !== null
            ? 'text-transparent caret-text'
            : 'text-text-2'
        } ${FOCUS}`}
      />
      {/* In the same font context as the textarea, which is what they measure. */}
      {surface.probes}
      {findOpen && matches.length > 0 && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
          <div ref={surface.follow.both} className="absolute left-0 top-0">
            {(current >= MAX_HIGHLIGHTS && matches[current]
              ? [...matches.slice(0, MAX_HIGHLIGHTS), matches[current]]
              : matches.slice(0, MAX_HIGHLIGHTS)
            ).map((m, i) => (
              <span
                key={m.start}
                data-testid={i === current ? 'find-match-current' : 'find-match'}
                style={geometry.cellBox(m.line - 1, m.column, m.width)}
                className={`rounded-[2px] ${
                  i === current ? 'bg-amber/45 ring-1 ring-amber/70' : 'bg-amber/20'
                }`}
              />
            ))}
          </div>
        </div>
      )}
      {occurrences.length > 0 && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
          <div ref={surface.follow.both} className="absolute left-0 top-0">
            {occurrences.slice(0, MAX_HIGHLIGHTS).map((m) => (
              <span
                key={m.start}
                data-testid="selection-match"
                style={geometry.cellBox(m.line - 1, m.column, m.width)}
                className="rounded-[2px] bg-accent/20 ring-1 ring-accent/35"
              />
            ))}
          </div>
        </div>
      )}
      {findOpen && (
        <FindBar
          query={findQuery}
          onQuery={setFindQuery}
          toggles={findToggles}
          onToggles={setFindToggles}
          error={queryError}
          count={matches.length}
          index={current}
          focus={findFocus}
          replaceOpen={replaceOpen}
          onReplaceOpen={setReplaceOpen}
          replacement={replacement}
          onReplacement={setReplacement}
          onStep={step}
          onReplace={replaceOne}
          onReplaceAll={replaceEvery}
          onClose={closeFind}
        />
      )}
      {view.chips.length > 0 && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[4] overflow-hidden">
          <div ref={surface.follow.both} className="absolute left-0 top-0">
            {view.chips.map((c) => (
              // The anchor takes the box and so keeps the editor's font (see
              // lib/textSurface); only the chip inside it gets the label size.
              <span
                key={c.line}
                data-testid="fold-chip-anchor"
                style={geometry.cellBox(c.row, c.column)}
                className="flex items-center"
              >
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="fold-chip"
                  title={`${c.hidden} lines folded - click to unfold`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleFold(c.line)}
                  className="pointer-events-auto rounded-[3px] bg-accent/15 px-1.5 text-[10px] leading-[1.2] text-accent hover:bg-accent/30"
                >
                  ...
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {bandRow !== null && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
          <div ref={surface.follow.vertical} className="absolute inset-x-0 top-0">
            <div
              data-testid="reveal-band"
              style={{ ...geometry.rowBox(bandRow), animation: 'revealFade 1.8s ease-out forwards' }}
              className="inset-x-0 border-y border-accent/40 bg-accent/15"
            />
          </div>
        </div>
      )}
      <div
        aria-hidden
        data-testid="line-gutter"
        style={geometry.gutterBox}
        className="pointer-events-none absolute inset-y-0 left-0 z-10 select-none overflow-hidden whitespace-pre border-r border-line bg-pane pr-2 text-right text-faint"
      >
        <div ref={surface.follow.vertical}>{lineNumbers}</div>
      </div>
      {/* The fold strip: opaque like the gutter, so horizontally scrolled text
          slides under it rather than through the chevrons. Sits between the
          gutter rule and the first column of text. */}
      {markers.length > 0 && (
        <div
          data-testid="fold-strip"
          className="pointer-events-none absolute inset-y-0 z-10 overflow-hidden bg-pane"
          style={geometry.foldStripBox}
        >
          <div ref={surface.follow.vertical} className="absolute inset-x-0 top-0">
            {markers}
          </div>
        </div>
      )}

      {menu && (
        <EditorContextMenu
          pos={menu.pos}
          hasSelection={menu.hasSelection}
          onAction={runAction}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
