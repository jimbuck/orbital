import { describe, expect, it } from 'vitest'
import {
  edit,
  followGit,
  isDirty,
  loadFailed,
  loadNeeds,
  loadSettled,
  loadStarted,
  loaded,
  opened,
  renamed,
  request,
  retarget,
  saved,
  setMode,
  type FileTabState
} from './fileBuffer'

/** A text buffer with `text` loaded. */
function withText(path: string, text: string): FileTabState {
  return loadSettled(loaded(loadStarted(opened(path), 1), 1, { content: text }), 1)
}

describe('fileBuffer', () => {
  it('opens a changed file on its diff, an image on the image, anything else on the text', () => {
    expect(opened('a.ts').file.mode).toBe('file')
    expect(opened('a.ts', { gitState: 'modified' }).file.mode).toBe('diff')
    expect(opened('a.ts', { staged: true }).file.mode).toBe('diff')
    expect(opened('logo.png', { gitState: 'modified' }).file.mode).toBe('file')
    expect(loadNeeds(opened('logo.png').file)).toEqual({ diff: false, image: true, content: false })
  })

  it('fills the draft from loaded content and tracks edits against it', () => {
    const s = withText('a.ts', 'one')
    expect(s.file.draft).toBe('one')
    expect(isDirty(s.file)).toBe(false)
    const e = edit(s, 'two')
    expect(isDirty(e.file)).toBe(true)
    expect(edit(e, 'two')).toBe(e)
  })

  it('drops results addressed to a fetch it is no longer waiting on', () => {
    const s = loadStarted(opened('a.ts'), 1)
    const newer = loadStarted(s, 2)
    expect(loaded(newer, 1, { content: 'stale' })).toBe(newer)
    expect(loadFailed(newer, 1, 'x')).toBe(newer)
    expect(loaded(newer, 2, { content: 'fresh' }).file.content).toBe('fresh')
  })

  it('keeps keystrokes typed during a save ahead of what was written', () => {
    const typed = edit(withText('a.ts', 'one'), 'two')
    expect(saved(typed, 'a.ts', 'two', 'two').file).toMatchObject({ content: 'two', draft: 'two' })
    const more = edit(typed, 'three')
    expect(saved(more, 'a.ts', 'two', 'two').file).toMatchObject({ content: 'two', draft: 'three' })
    // A save for a file the tab has left lands nowhere.
    expect(saved(more, 'b.ts', 'two', 'two')).toBe(more)
  })

  it('starts over when retargeted, and only then', () => {
    const s = edit(withText('a.ts', 'one'), 'two')
    expect(retarget(s, 'a.ts')).toBe(s)
    const b = retarget(s, 'b.ts')
    expect(b.file).toMatchObject({ path: 'b.ts', content: null, draft: '' })
    expect(retarget(s, 'a.ts', { staged: true }).file.staged).toBe(true)
  })

  it('keeps everything it holds when its file is renamed, and only the path changes', () => {
    const s = setMode(edit(withText('a.md', '# a'), '# edited'), 'preview')
    const r = renamed(s, 'docs/b.md')
    expect(r.file).toMatchObject({ path: 'docs/b.md', content: '# a', draft: '# edited', mode: 'preview' })
    expect(isDirty(r.file)).toBe(true)
    // The config catching up with the rename is then nothing new.
    expect(retarget(r, 'docs/b.md')).toBe(r)
    expect(renamed(r, 'docs/b.md')).toBe(r)
  })

  it('takes a request for its file however the path is spelled, keeping its own spelling and draft', () => {
    const s = edit(withText('src/a.ts', 'one'), 'two')
    const r = request(s, { path: 'src\\a.ts', staged: false, line: 3, seq: 1 })
    expect(r.file).toMatchObject({ path: 'src/a.ts', draft: 'two' })
    expect(retarget(s, 'src\\a.ts')).toBe(s)
  })

  it('answers a git-panel ask with the diff, keeping the draft', () => {
    const s = edit(withText('a.ts', 'one'), 'two')
    const r = request(s, { path: 'a.ts', staged: false, gitState: 'modified', seq: 1 })
    expect(r.file).toMatchObject({ mode: 'diff', diff: null, draft: 'two', gitState: 'modified' })
    expect(r.reveal).toBeNull()
  })

  it('answers a search hit with the file view and the line, even on a changed file', () => {
    const s = setMode(withText('a.ts', 'one'), 'diff')
    const r = request(s, { path: 'a.ts', staged: false, line: 12, seq: 7 })
    expect(r.file.mode).toBe('file')
    expect(r.reveal).toEqual({ line: 12, seq: 7 })
  })

  it('answers a palette ask (neither side nor line) without changing the view', () => {
    const s = setMode(withText('a.md', '# a'), 'preview')
    expect(request(s, { path: 'a.md', staged: false, seq: 1 }).file.mode).toBe('preview')
  })

  it('follows git: the diff goes stale, and a file with no changes left leaves the diff view', () => {
    const s = opened('a.ts', { gitState: 'modified' })
    expect(followGit(s, 'modified')).toBe(s)
    const clean = followGit(s, undefined)
    expect(clean.file).toMatchObject({ gitState: undefined, mode: 'file', diff: null })
  })
})
