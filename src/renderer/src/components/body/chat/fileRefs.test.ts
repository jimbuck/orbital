import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetFileRefs,
  applyFileRefs,
  checkPaths,
  fileRefCandidates,
  findFileRefs,
  knownPath,
  parseFileRef,
  toWorktreePath
} from './fileRefs'

describe('parseFileRef', () => {
  it('reads a path, a line and a column', () => {
    expect(parseFileRef('src/main/index.ts')).toEqual({ path: 'src/main/index.ts' })
    expect(parseFileRef('src/main/index.ts:42')).toEqual({ path: 'src/main/index.ts', line: 42 })
    expect(parseFileRef(' src/main/index.ts:42:7 ')).toEqual({ path: 'src/main/index.ts', line: 42, col: 7 })
  })

  it('opens a line range at its first line, and reads GitHub’s #L form', () => {
    expect(parseFileRef('a/b.ts:10-20')).toEqual({ path: 'a/b.ts', line: 10 })
    expect(parseFileRef('a/b.ts#L33')).toEqual({ path: 'a/b.ts', line: 33 })
  })

  it('takes Windows, dotted, rooted and bracketed paths', () => {
    expect(parseFileRef('C:\\repo\\src\\a.ts:3')).toEqual({ path: 'C:\\repo\\src\\a.ts', line: 3 })
    expect(parseFileRef('./a.ts')?.path).toBe('./a.ts')
    expect(parseFileRef('../lib/a.test.tsx')?.path).toBe('../lib/a.test.tsx')
    expect(parseFileRef('app/(group)/[id]/page.tsx')?.path).toBe('app/(group)/[id]/page.tsx')
    expect(parseFileRef('package.json')?.path).toBe('package.json')
  })

  it('refuses what is not a path', () => {
    expect(parseFileRef('npm test')).toBeNull()
    expect(parseFileRef('1.5')).toBeNull()
    expect(parseFileRef('v2.0')).toBeNull()
    expect(parseFileRef('statusReported')).toBeNull()
    expect(parseFileRef('https://example.com/a.html')).toBeNull()
  })
})

describe('findFileRefs', () => {
  it('finds references in prose, leaving the punctuation around them', () => {
    const text = 'See src/main/status.ts:130, and (src/a.ts). Then lib/b.tsx:4:2.'
    const hits = findFileRefs(text)
    expect(hits.map((h) => text.slice(h.start, h.end))).toEqual(['src/main/status.ts:130', 'src/a.ts', 'lib/b.tsx:4:2'])
    expect(hits.map((h) => h.ref)).toEqual([
      { path: 'src/main/status.ts', line: 130 },
      { path: 'src/a.ts' },
      { path: 'lib/b.tsx', line: 4, col: 2 }
    ])
  })

  it('does not pick a path out of a URL, an email or a version', () => {
    expect(findFileRefs('at https://example.com/docs/a.html today')).toEqual([])
    expect(findFileRefs('mail me@example.com about v1.2.3')).toEqual([])
  })
})

describe('toWorktreePath', () => {
  it('resolves a relative reference against the cwd, within the Worktree', () => {
    expect(toWorktreePath('src/a.ts', 'C:/repo/app', 'C:/repo/app')).toBe('src/a.ts')
    expect(toWorktreePath('./a.ts', 'C:/repo/app/packages/web', 'C:\\repo\\app')).toBe('packages/web/a.ts')
    expect(toWorktreePath('../shared/a.ts', 'C:/repo/app/packages/web', 'C:/repo/app')).toBe('packages/shared/a.ts')
    expect(toWorktreePath('src/a.ts', undefined, '/home/me/app')).toBe('src/a.ts')
  })

  it('strips the Worktree root off an absolute reference, comparing drive paths caselessly', () => {
    expect(toWorktreePath('c:\\Repo\\App\\src\\a.ts', undefined, 'C:/repo/app')).toBe('src/a.ts')
    expect(toWorktreePath('/home/me/app/src/a.ts', undefined, '/home/me/app')).toBe('src/a.ts')
  })

  it('answers null for anything outside the Worktree', () => {
    expect(toWorktreePath('C:/other/a.ts', undefined, 'C:/repo/app')).toBeNull()
    expect(toWorktreePath('../../etc/passwd', 'C:/repo/app', 'C:/repo/app')).toBeNull()
    expect(toWorktreePath('/home/me/application/a.ts', undefined, '/home/me/app')).toBeNull()
  })
})

describe('checkPaths', () => {
  const chatResolvePaths = vi.fn(async (_tab: string, paths: string[]) =>
    Object.fromEntries(paths.map((p) => [p, p.startsWith('src/') ? { worktreeId: 'w', path: p } : null]))
  )

  beforeEach(() => {
    vi.useFakeTimers()
    __resetFileRefs()
    chatResolvePaths.mockClear()
    vi.stubGlobal('orbital', { chatResolvePaths })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends the candidates of several callers as one request, and remembers the answers', async () => {
    const a = checkPaths('t', ['src/a.ts', 'nope.md'])
    const b = checkPaths('t', ['src/a.ts', 'src/b.ts'])
    expect(chatResolvePaths).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40)
    await Promise.all([a, b])
    expect(chatResolvePaths).toHaveBeenCalledTimes(1)
    expect(chatResolvePaths.mock.calls[0][1].sort()).toEqual(['nope.md', 'src/a.ts', 'src/b.ts'])
    expect(knownPath('t', 'src/a.ts')).toBe(true)
    expect(knownPath('t', 'nope.md')).toBe(false)

    await checkPaths('t', ['src/a.ts', 'nope.md'])
    expect(chatResolvePaths).toHaveBeenCalledTimes(1)
  })

  it('asks again about a missing file after a while, since the agent may have just written it', async () => {
    const first = checkPaths('t', ['nope.md'])
    await vi.advanceTimersByTimeAsync(40)
    await first
    await vi.advanceTimersByTimeAsync(20_000)
    expect(knownPath('t', 'nope.md')).toBeUndefined()
  })

  it('links nothing when the check fails, and does not remember the failure', async () => {
    chatResolvePaths.mockRejectedValueOnce(new Error('ipc'))
    const p = checkPaths('t', ['src/a.ts'])
    await vi.advanceTimersByTimeAsync(40)
    await p
    expect(knownPath('t', 'src/a.ts')).toBeUndefined()
  })
})

describe('rewriting rendered markdown', () => {
  const dom = (html: string): HTMLElement => {
    const el = document.createElement('div')
    el.innerHTML = html
    return el
  }

  it('collects candidates from inline code and prose, skipping links and code blocks', () => {
    const el = dom(
      '<p>See <code>src/a.ts:3</code> and src/b.ts, not <a href="x">src/c.ts</a>.</p><pre><code>src/d.ts</code></pre><p><code>npm test</code></p>'
    )
    expect(fileRefCandidates(el).sort()).toEqual(['src/a.ts', 'src/b.ts'])
  })

  it('links only what exists, keeps the text, and is safe to run twice', () => {
    const el = dom('<p>See <code>src/a.ts:3</code> and src/b.ts:9:2 or gone.ts.</p>')
    const exists = (p: string): boolean => p !== 'gone.ts'
    applyFileRefs(el, exists)
    applyFileRefs(el, exists)
    const links = Array.from(el.querySelectorAll<HTMLAnchorElement>('a[data-file-ref]'))
    expect(links.map((a) => [a.dataset.fileRef, a.dataset.line, a.dataset.col])).toEqual([
      ['src/a.ts', '3', undefined],
      ['src/b.ts', '9', '2']
    ])
    expect(links[0].querySelector('code')?.textContent).toBe('src/a.ts:3')
    expect(el.textContent).toBe('See src/a.ts:3 and src/b.ts:9:2 or gone.ts.')
  })
})
