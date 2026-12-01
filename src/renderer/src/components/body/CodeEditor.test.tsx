import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FALLBACK_METRICS, textGeometry } from '@renderer/lib/textSurface'
import CodeEditor from './CodeEditor'

beforeEach(() => {
  // Node 26 ships its own localStorage, unset without --localstorage-file,
  // which shadows jsdom's unless NODE_OPTIONS=--no-experimental-webstorage.
  // A map stands in.
  if (window.localStorage) window.localStorage.clear()
  else {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear()
    })
  }
})

const noop = (): void => {}

describe('CodeEditor', () => {
  const writeClipboard = vi.fn()
  const readClipboard = vi.fn((): string => '')
  const execCommand = vi.fn((): boolean => true)

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    vi.stubGlobal('orbital', { writeClipboard, readClipboard })
    writeClipboard.mockReset()
    readClipboard.mockReset()
    readClipboard.mockReturnValue('')
    execCommand.mockReset()
    // jsdom has no execCommand; the editor routes every mutating action
    // through it so the native undo stack stays intact.
    document.execCommand = execCommand as unknown as typeof document.execCommand
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  /** A path with no known grammar, so no shiki load is kicked off. */
  const PATH = 'notes.txt'

  function renderEditor(value: string): { ta: HTMLTextAreaElement; gutter: HTMLElement } {
    render(<CodeEditor path={PATH} value={value} onChange={noop} />)
    return {
      ta: screen.getByRole('textbox') as HTMLTextAreaElement,
      gutter: screen.getByTestId('line-gutter')
    }
  }

  it('numbers every line, including a trailing empty one', () => {
    const { gutter } = renderEditor('a\nb\nc\n')
    expect(gutter.textContent).toBe('1\n2\n3\n4')
  })

  it('widens the gutter with the digit count and shifts the text by the same amount', () => {
    const { gutter, ta } = renderEditor(Array.from({ length: 120 }, () => 'x').join('\n'))
    expect(gutter.style.width).toBe('calc(3ch + 20px)')
    expect(ta.style.paddingLeft).toBe('calc(3ch + 32px)')
  })

  describe('folding', () => {
    const SRC = ['head', '  one', '  two', 'tail'].join('\n')

    function Harness({ onValue }: { onValue: (v: string) => void }): JSX.Element {
      const [v, setV] = useState(SRC)
      return (
        <CodeEditor
          path={PATH}
          value={v}
          onChange={(n) => {
            setV(n)
            onValue(n)
          }}
        />
      )
    }

    it('folds and unfolds a block from its gutter marker', () => {
      render(<Harness onValue={noop} />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      fireEvent.click(screen.getByTestId('fold-marker'))
      expect(ta.value).toBe('head\ntail')
      expect(screen.getByTestId('line-gutter').textContent).toBe('1\n4')
      fireEvent.click(screen.getByTestId('fold-chip'))
      expect(ta.value).toBe(SRC)
    })

    it('folds at the caret with Ctrl+Shift+[ and opens with Ctrl+Shift+]', () => {
      render(<Harness onValue={noop} />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      ta.setSelectionRange(2, 2)
      fireEvent.keyDown(ta, { key: '{', code: 'BracketLeft', ctrlKey: true, shiftKey: true })
      expect(ta.value).toBe('head\ntail')
      ta.setSelectionRange(2, 2)
      fireEvent.keyDown(ta, { key: '}', code: 'BracketRight', ctrlKey: true, shiftKey: true })
      expect(ta.value).toBe(SRC)
    })

    it('maps an edit made while folded onto the full text', () => {
      const seen = vi.fn()
      render(<Harness onValue={seen} />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      fireEvent.click(screen.getByTestId('fold-marker'))
      fireEvent.change(ta, { target: { value: 'head\ntail!' } })
      expect(seen).toHaveBeenLastCalledWith('head\n  one\n  two\ntail!')
    })

    it('keeps a block folded when Enter is pressed at the end of the line above it', () => {
      const seen = vi.fn()
      function Above(): JSX.Element {
        const [v, setV] = useState(['top', 'head', '  one', '  two', 'tail'].join('\n'))
        return (
          <CodeEditor
            path={PATH}
            value={v}
            onChange={(n) => {
              setV(n)
              seen(n)
            }}
          />
        )
      }
      render(<Above />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      fireEvent.click(screen.getByTestId('fold-marker'))
      expect(ta.value).toBe('top\nhead\ntail')
      // What the textarea holds after Enter with the caret at the end of `top`.
      fireEvent.change(ta, { target: { value: 'top\n\nhead\ntail' } })
      expect(seen).toHaveBeenLastCalledWith(['top', '', 'head', '  one', '  two', 'tail'].join('\n'))
      // The new line pushed the block down; it did not open it.
      expect(ta.value).toBe('top\n\nhead\ntail')
      expect(screen.getByTestId('line-gutter').textContent).toBe('1\n2\n3\n6')
    })

    it('anchors each chip on its header DISPLAY line, in the editor font', () => {
      render(<CodeEditor path={PATH} value={['a {', '  1', '  2', '}', 'bb {', '  3', '  4', '}'].join('\n')} onChange={noop} />)
      fireEvent.click(screen.getAllByTestId('fold-marker')[0])
      fireEvent.click(screen.getAllByTestId('fold-marker').find((m) => m.dataset.folded === 'false')!)
      const anchors = screen.getAllByTestId('fold-chip-anchor')
      // `bb {` is real line 4 but display row 2 once the first block is folded:
      // two lines down, not four. Same boxes the surface hands every layer.
      const g = textGeometry(FALLBACK_METRICS, 8)
      expect(anchors.map((a) => a.style.top)).toEqual([g.cellBox(0, 4).top, g.cellBox(2, 5).top])
      expect(anchors[1].style.top).toBe('50.4px')
      expect(anchors[1].style.left).toBe('calc(7ch + 32px)') // 2 gutter digits, then past `bb {` + 1
      // `ch` resolves against the element it is set on, so the box belongs on
      // the anchor and the small label size on the chip inside it.
      for (const a of anchors) {
        const chip = a.querySelector('[data-testid=fold-chip]') as HTMLElement
        expect(chip.style.top).toBe('')
        expect(chip.style.left).toBe('')
      }
    })

    it('puts each fold marker on its display row', () => {
      render(<CodeEditor path={PATH} value={['a {', '  1', '}', 'bb {', '  2', '}'].join('\n')} onChange={noop} />)
      fireEvent.click(screen.getAllByTestId('fold-marker')[0])
      // `bb {` is real line 3 and, with the first block folded, display row 2.
      expect(screen.getAllByTestId('fold-marker').map((m) => m.style.top)).toEqual(['12px', '50.4px'])
    })
  })

  describe('text surface', () => {
    const LONG = Array.from({ length: 400 }, (_, i) => (i % 10 === 0 ? `block ${i} {` : '  body')).join('\n')

    /** jsdom lays nothing out, so a viewport size has to be handed to it. */
    function sized(ta: HTMLTextAreaElement, clientHeight: number, clientWidth: number): void {
      Object.defineProperty(ta, 'clientHeight', { configurable: true, value: clientHeight })
      Object.defineProperty(ta, 'clientWidth', { configurable: true, value: clientWidth })
    }
    function scrollTo(ta: HTMLTextAreaElement, top: number, left: number): void {
      ta.scrollTop = top
      ta.scrollLeft = left
      fireEvent.scroll(ta)
    }
    const follower = (testId: string): HTMLElement => screen.getAllByTestId(testId)[0].parentElement as HTMLElement

    it('moves every layer with the text when it scrolls', () => {
      const { ta, gutter } = renderEditor(LONG)
      fireEvent.click(screen.getAllByTestId('fold-marker')[0])
      scrollTo(ta, 300, 40)

      // Pinned to the left edge: follow vertically only.
      expect((gutter.firstElementChild as HTMLElement).style.transform).toBe('translateY(-300px)')
      expect(follower('fold-marker').style.transform).toBe('translateY(-300px)')
      // Laid out in text coordinates: follow both ways.
      expect(follower('fold-chip-anchor').style.transform).toBe('translate(-40px, -300px)')
    })

    it('starts a layer that mounts after a scroll at the scrolled position', async () => {
      const { ta } = renderEditor('item one item\nitem')
      scrollTo(ta, 120, 16)
      // The occurrence layer only exists once there is a selection. React
      // builds onSelect from key/mouse events, and the editor waits a beat.
      ta.focus()
      ta.setSelectionRange(0, 4)
      fireEvent.keyUp(ta)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100))
      })
      expect(follower('selection-match').style.transform).toBe('translate(-16px, -120px)')
    })

    it('centres a revealed line and bands its row', () => {
      const { rerender } = render(<CodeEditor path={PATH} value={LONG} onChange={noop} />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      sized(ta, 200, 600)
      rerender(<CodeEditor path={PATH} value={LONG} onChange={noop} reveal={{ line: 250, seq: 1 }} />)

      const g = textGeometry(FALLBACK_METRICS, 400)
      expect(ta.scrollTop).toBe(g.scrollTopToCentre(249, 200))
      const band = screen.getByTestId('reveal-band')
      expect(band.style.top).toBe(g.rowBox(249).top)
      expect(band.style.height).toBe(g.rowBox(249).height)
      // The band is in content coordinates and rides the scroll like any layer.
      expect((band.parentElement as HTMLElement).style.transform).toBe(`translateY(${-ta.scrollTop}px)`)
    })

    it('opens the folds around a revealed line and bands the row it ends up on', () => {
      const { rerender } = render(<CodeEditor path={PATH} value={LONG} onChange={noop} />)
      const ta = screen.getByRole('textbox') as HTMLTextAreaElement
      sized(ta, 200, 600)
      // Fold `block 0` (hides lines 2-10) and `block 10` (hides 12-20).
      fireEvent.click(screen.getAllByTestId('fold-marker')[0])
      fireEvent.click(screen.getAllByTestId('fold-marker')[1])
      expect(ta.value.split('\n')).toHaveLength(400 - 18)

      // Line 15 is inside the second fold: that one opens, the first stays shut.
      rerender(<CodeEditor path={PATH} value={LONG} onChange={noop} reveal={{ line: 15, seq: 1 }} />)
      expect(ta.value.split('\n')).toHaveLength(400 - 9)
      // Nine lines are still hidden above it, so line 15 is display row 5.
      expect(screen.getByTestId('reveal-band').style.top).toBe(textGeometry(FALLBACK_METRICS, 400).rowBox(5).top)
    })

    describe('with the text measured', () => {
      // What Chromium reports for 12px at 1.6: line boxes snap to 1/64px.
      const PITCH = 19.1875
      const CHAR = 7.2
      let rects: ReturnType<typeof vi.spyOn>

      beforeEach(() => {
        rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
          const id = this.dataset.testid
          const height = id === 'pitch-probe' ? PITCH * (this.textContent ?? '').split('\n').length : 0
          const width = id === 'char-probe' ? CHAR : 0
          return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) }
        })
      })
      afterEach(() => rects.mockRestore())

      it('places rows at the measured pitch, not the nominal line height', () => {
        render(<CodeEditor path={PATH} value={LONG} onChange={noop} />)
        fireEvent.click(screen.getAllByTestId('fold-marker')[1])
        // `block 10 {` is row 10: 12px of padding and ten measured lines.
        expect(screen.getAllByTestId('fold-marker')[1].style.top).toBe(`${12 + 10 * PITCH}px`)
        expect(screen.getByTestId('fold-chip-anchor').style.top).toBe(`${12 + 10 * PITCH}px`)
        expect(screen.getByTestId('fold-chip-anchor').style.height).toBe(`${PITCH}px`)
      })

      it('scrolls a match past the right edge into view', () => {
        const wide = `${'x'.repeat(300)}needle`
        const { rerender } = render(<CodeEditor path={PATH} value={wide} onChange={noop} findSeq={0} />)
        const ta = screen.getByRole('textbox') as HTMLTextAreaElement
        sized(ta, 200, 600)
        rerender(<CodeEditor path={PATH} value={wide} onChange={noop} findSeq={1} />)
        fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'needle' } })

        const left = 2 * CHAR + 32 + 300 * CHAR
        expect(ta.scrollLeft).toBe(left - 600 / 3)
        expect(follower('find-match-current').style.transform).toBe(`translate(${-ta.scrollLeft}px, 0px)`)
      })
    })
  })

  it('opens the editing menu on right-click with Cut/Copy inert when nothing is selected', () => {
    const { ta } = renderEditor('hello world')
    ta.setSelectionRange(0, 0)
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })

    expect(screen.getByRole('menu')).toBeTruthy()
    expect((screen.getByRole('menuitem', { name: /cut/i }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('menuitem', { name: /copy/i }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('menuitem', { name: /paste/i }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('menuitem', { name: /select all/i }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('copies the selection to the clipboard and closes the menu', () => {
    const { ta } = renderEditor('hello world')
    ta.focus()
    ta.setSelectionRange(6, 11)
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /copy/i }))

    expect(writeClipboard).toHaveBeenCalledWith('world')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('cuts by copying the selection and deleting it through execCommand', () => {
    const { ta } = renderEditor('hello world')
    ta.focus()
    ta.setSelectionRange(0, 5)
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /cut/i }))

    expect(writeClipboard).toHaveBeenCalledWith('hello')
    expect(execCommand).toHaveBeenCalledWith('delete')
  })

  it('pastes the clipboard through insertText so the draft observes it', () => {
    readClipboard.mockReturnValue('pasted')
    const { ta } = renderEditor('hello')
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /paste/i }))

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'pasted')
  })

  it('selects the whole buffer', () => {
    const { ta } = renderEditor('hello world')
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /select all/i }))

    expect(ta.selectionStart).toBe(0)
    expect(ta.selectionEnd).toBe('hello world'.length)
  })

  it('routes undo and redo to the native stack', () => {
    const { ta } = renderEditor('hello')
    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /undo/i }))
    expect(execCommand).toHaveBeenCalledWith('undo')

    fireEvent.contextMenu(ta, { clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('menuitem', { name: /redo/i }))
    expect(execCommand).toHaveBeenCalledWith('redo')
  })
})

describe('CodeEditor find', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    vi.stubGlobal('orbital', { writeClipboard: vi.fn(), readClipboard: vi.fn(() => '') })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const TEXT = 'alpha\nbeta Alpha\ngamma'

  /** Render with the find bar already asked for, and hand back the pieces. */
  function renderFind(value = TEXT): { ta: HTMLTextAreaElement; input: HTMLInputElement } {
    const { rerender } = render(<CodeEditor path="notes.txt" value={value} onChange={noop} findSeq={0} />)
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement
    // Bumping the counter is what Ctrl+F does — see EditorTab's key handler.
    rerender(<CodeEditor path="notes.txt" value={value} onChange={noop} findSeq={1} />)
    return { ta, input: screen.getByLabelText('Find in file') as HTMLInputElement }
  }

  const count = (): string => screen.getByTestId('find-count').textContent ?? ''

  it('opens on request and reports nothing until there is a query', () => {
    renderFind()
    expect(screen.getByLabelText('Find in file')).toBeTruthy()
    expect(count()).toBe('')
  })

  it('counts matches and puts the first one under the caret', () => {
    const { ta, input } = renderFind()
    fireEvent.change(input, { target: { value: 'alpha' } })

    // Case-insensitive by default, so "alpha" and "Alpha" are both hits.
    expect(count()).toBe('1 of 2')
    // The selection is set even with focus in the box: it is what leaves you on
    // the match when the bar closes.
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([0, 5])
  })

  it('steps forward on Enter and back on Shift+Enter, wrapping at the ends', () => {
    const { ta, input } = renderFind()
    fireEvent.change(input, { target: { value: 'alpha' } })

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(count()).toBe('2 of 2')
    expect(ta.selectionStart).toBe(11)

    // Past the last match it comes back to the first rather than dead-ending.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(count()).toBe('1 of 2')

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(count()).toBe('2 of 2')
  })

  it('narrows to the exact case when asked', () => {
    const { input } = renderFind()
    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(count()).toBe('1 of 2')

    fireEvent.click(screen.getByRole('switch', { name: 'Match case' }))
    expect(count()).toBe('1 of 1')
    expect(screen.getByRole('switch', { name: 'Match case' }).getAttribute('aria-checked')).toBe('true')
  })

  it('says so rather than showing a count of zero', () => {
    const { input } = renderFind()
    fireEvent.change(input, { target: { value: 'nothing here' } })
    expect(count()).toBe('no results')
    expect(screen.getByRole('button', { name: 'Next match' })).toHaveProperty('disabled', true)
  })

  it('draws a highlight per match, with the current one told apart', () => {
    const { input } = renderFind()
    fireEvent.change(input, { target: { value: 'alpha' } })

    expect(screen.getAllByTestId('find-match-current')).toHaveLength(1)
    expect(screen.getAllByTestId('find-match')).toHaveLength(1)
    // Each sits in the box the text surface gives for its row, column and
    // width: `alpha` at the start of row 0, `Alpha` five columns into row 1.
    const g = textGeometry(FALLBACK_METRICS, 3)
    const style = (el: HTMLElement): object => ({
      top: el.style.top,
      height: el.style.height,
      left: el.style.left,
      width: el.style.width
    })
    expect(g.cellBox(0, 0, 5)).toMatchObject(style(screen.getByTestId('find-match-current')))
    expect(g.cellBox(1, 5, 5)).toMatchObject(style(screen.getByTestId('find-match')))
    expect(screen.getByTestId('find-match').style.top).toBe('31.2px')
    expect(screen.getByTestId('find-match').style.left).toBe('calc(7ch + 32px)')
  })

  it('closes on Escape and hands focus back to the text', () => {
    const { ta, input } = renderFind()
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(screen.queryByLabelText('Find in file')).toBeNull()
    expect(document.activeElement).toBe(ta)
  })

  it('seeds the query from the selection, the way every find box does', () => {
    const { rerender } = render(<CodeEditor path="notes.txt" value={TEXT} onChange={noop} findSeq={0} />)
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement
    ta.setSelectionRange(6, 10)
    rerender(<CodeEditor path="notes.txt" value={TEXT} onChange={noop} findSeq={1} />)

    expect((screen.getByLabelText('Find in file') as HTMLInputElement).value).toBe('beta')
  })

  it('keeps the last query when there is no selection to seed from', () => {
    const { rerender } = render(<CodeEditor path="notes.txt" value={TEXT} onChange={noop} findSeq={1} />)
    const input = screen.getByLabelText('Find in file') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'gamma' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    const ta = screen.getByRole('textbox') as HTMLTextAreaElement
    ta.setSelectionRange(0, 0)
    // Reopened with nothing selected: what you last looked for is still there.
    rerender(<CodeEditor path="notes.txt" value={TEXT} onChange={noop} findSeq={2} />)
    expect((screen.getByLabelText('Find in file') as HTMLInputElement).value).toBe('gamma')
  })

  it('narrows to whole words and reads the query as a regex when asked', () => {
    const { input } = renderFind('cat concat cat\ncat9')
    fireEvent.change(input, { target: { value: 'cat' } })
    expect(count()).toBe('1 of 4')

    fireEvent.click(screen.getByRole('switch', { name: 'Match whole word' }))
    expect(count()).toBe('1 of 2')

    fireEvent.change(input, { target: { value: 'cat\\d' } })
    expect(count()).toBe('no results')
    // Alt+W / Alt+R work from the box, like VS Code's.
    fireEvent.keyDown(input, { key: 'w', code: 'KeyW', altKey: true })
    fireEvent.keyDown(input, { key: 'r', code: 'KeyR', altKey: true })
    expect(screen.getByRole('switch', { name: 'Use regular expression' }).getAttribute('aria-checked')).toBe('true')
    expect(count()).toBe('1 of 1')
  })

  it('flags a regex that does not compile instead of throwing', () => {
    const { input } = renderFind()
    fireEvent.click(screen.getByRole('switch', { name: 'Use regular expression' }))
    fireEvent.change(input, { target: { value: 'al(' } })
    expect(count()).toBe('invalid')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })
})

describe('CodeEditor replace', () => {
  /**
   * What Chromium's insertText does to a focused textarea: splice the selection,
   * leave the caret after the new text, fire `input`. jsdom has no execCommand,
   * and this is the path a real replace takes (it is what keeps native undo).
   */
  const fakeExecCommand = vi.fn((command: string, _ui?: boolean, text = ''): boolean => {
    const el = document.activeElement
    if (!(el instanceof HTMLTextAreaElement)) return false
    const { selectionStart: start, selectionEnd: end } = el
    const insert = command === 'insertText' ? text : ''
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setValue?.call(el, el.value.slice(0, start) + insert + el.value.slice(end))
    el.setSelectionRange(start + insert.length, start + insert.length)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })
  let savedExec: typeof document.execCommand

  beforeEach(() => {
    savedExec = document.execCommand
    fakeExecCommand.mockClear()
    document.execCommand = fakeExecCommand as unknown as typeof document.execCommand
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
    vi.stubGlobal('orbital', { writeClipboard: vi.fn(), readClipboard: vi.fn(() => '') })
  })
  afterEach(() => {
    cleanup()
    document.execCommand = savedExec
    vi.unstubAllGlobals()
  })

  /** A parent that keeps the text, so a replace actually lands. */
  function Host({ initial, replaceSeq, onText }: { initial: string; replaceSeq: number; onText: (t: string) => void }): JSX.Element {
    const [text, setText] = useState(initial)
    return (
      <CodeEditor
        path="notes.txt"
        value={text}
        onChange={(next) => {
          setText(next)
          onText(next)
        }}
        replaceSeq={replaceSeq}
      />
    )
  }

  function renderReplace(initial: string): { ta: HTMLTextAreaElement; text: () => string } {
    let latest = initial
    const onText = (t: string): void => {
      latest = t
    }
    const { rerender } = render(<Host initial={initial} replaceSeq={0} onText={onText} />)
    // Bumping the counter is what Ctrl+H does.
    rerender(<Host initial={initial} replaceSeq={1} onText={onText} />)
    return { ta: document.querySelector('textarea') as HTMLTextAreaElement, text: () => latest }
  }

  const count = (): string => screen.getByTestId('find-count').textContent ?? ''

  it('opens with the replace row showing and focus in it', () => {
    renderReplace('alpha')
    expect(screen.getByRole('button', { name: 'Hide replace' }).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByLabelText('Replace with'))
  })

  it('replaces the current match and moves on to the next', () => {
    const { ta, text } = renderReplace('foo bar foo baz foo')
    fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'foo' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'qux' } })
    expect(count()).toBe('1 of 3')

    fireEvent.keyDown(screen.getByLabelText('Replace with'), { key: 'Enter' })
    expect(text()).toBe('qux bar foo baz foo')
    // On to the next one, selected and ready for the next press.
    expect(count()).toBe('1 of 2')
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([8, 11])

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(text()).toBe('qux bar qux baz foo')
  })

  it('only moves to a match when the selection is not on one', () => {
    const { ta, text } = renderReplace('foo bar foo')
    fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'foo' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'x' } })
    ta.setSelectionRange(4, 4)

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(text()).toBe('foo bar foo')
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([8, 11])
  })

  it('replaces every match at once, expanding regex groups', () => {
    const { text } = renderReplace('let a = 1\nlet b = 2')
    fireEvent.click(screen.getByRole('switch', { name: 'Use regular expression' }))
    fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'let (\\w)' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'const $1' } })

    fireEvent.keyDown(screen.getByLabelText('Replace with'), { key: 'Enter', ctrlKey: true, altKey: true })
    expect(text()).toBe('const a = 1\nconst b = 2')
    expect(count()).toBe('no results')
    // One contiguous insertText, so it is one undo step.
    expect(fakeExecCommand).toHaveBeenCalledTimes(1)
  })

  it('replaces around a fold without losing the folded lines', () => {
    const { text } = renderReplace('foo\nblock\n  foo hidden\nfoo')
    fireEvent.click(screen.getAllByTestId('fold-marker')[0])
    fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'foo' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'bar' } })
    // Only what is on screen counts — the folded "foo" is not a match.
    expect(count()).toBe('1 of 2')

    fireEvent.click(screen.getByRole('button', { name: 'Replace all' }))
    expect(text()).toBe('bar\nblock\n  foo hidden\nbar')
  })

  it('still replaces when the textarea edit is unavailable', () => {
    document.execCommand = (() => false) as unknown as typeof document.execCommand
    const { text } = renderReplace('foo foo')
    fireEvent.change(screen.getByLabelText('Find in file'), { target: { value: 'foo' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'bar' } })

    fireEvent.click(screen.getByRole('button', { name: 'Replace all' }))
    expect(text()).toBe('bar bar')
  })
})

describe('CodeEditor selection highlight', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** Select a range the way a person does: React builds onSelect from key/mouse events. */
  function select(ta: HTMLTextAreaElement, start: number, end: number): void {
    ta.focus()
    ta.setSelectionRange(start, end)
    fireEvent.keyUp(ta)
    act(() => {
      vi.advanceTimersByTime(100)
    })
  }

  it('lights up the other occurrences of the selected text', () => {
    render(<CodeEditor path="notes.txt" value={'item = items[item]\nItem'} onChange={noop} />)
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement
    select(ta, 0, 4)

    // Case-sensitive and not the selection itself: "item" twice more, not "Item".
    const marks = screen.getAllByTestId('selection-match')
    expect(marks).toHaveLength(2)
    // Columns 7 and 13, past a two-digit gutter.
    expect(marks.map((m) => m.style.left)).toEqual(['calc(9ch + 32px)', 'calc(15ch + 32px)'])
  })

  it('clears when the selection collapses or is only whitespace', () => {
    render(<CodeEditor path="notes.txt" value={'a  b  a'} onChange={noop} />)
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement
    select(ta, 0, 1)
    expect(screen.getAllByTestId('selection-match')).toHaveLength(1)

    select(ta, 3, 3)
    expect(screen.queryAllByTestId('selection-match')).toHaveLength(0)

    select(ta, 1, 3)
    expect(screen.queryAllByTestId('selection-match')).toHaveLength(0)
  })
})
