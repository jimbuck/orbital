// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { opensSafely, resolveChatPath, samePathKey, under, type ResolveDeps } from './file-refs'

/** A Windows layout: a repo, a child worktree of it, a sibling repo, and files that exist. */
function winDeps(files: string[], over: Partial<ResolveDeps> = {}): ResolveDeps {
  const real = new Set(files.map((f) => f.toLowerCase()))
  return {
    root: 'C:\\Projects\\app',
    addDirs: ['C:\\Projects\\lib'],
    worktrees: [
      { id: 'app', path: 'C:\\Projects\\app' },
      { id: 'child', path: 'C:\\Projects\\.orbital-worktrees\\app\\feat-x' },
      { id: 'lib', path: 'C:\\Projects\\lib' }
    ],
    ownWorktreeId: 'app',
    isFile: async (abs) => real.has(abs.toLowerCase()),
    platform: 'win32',
    ...over
  }
}

describe('resolveChatPath', () => {
  it('starts a relative path from the top of the checkout, before the working directory', async () => {
    const deps = winDeps(['C:\\Projects\\app\\src\\a.ts', 'C:\\Projects\\app\\packages\\web\\src\\a.ts'], {
      cwd: 'C:\\Projects\\app\\packages\\web'
    })
    expect(await resolveChatPath('src/a.ts', deps)).toEqual({ worktreeId: 'app', path: 'src/a.ts' })
  })

  it('falls back to the working directory, then the project’s other repos', async () => {
    const cwd = winDeps(['C:\\Projects\\app\\packages\\web\\only-here.ts'], { cwd: 'C:\\Projects\\app\\packages\\web' })
    expect(await resolveChatPath('only-here.ts', cwd)).toEqual({ worktreeId: 'app', path: 'packages/web/only-here.ts' })
    const sibling = winDeps(['C:\\Projects\\lib\\src\\util.ts'])
    expect(await resolveChatPath('src/util.ts', sibling)).toEqual({ worktreeId: 'lib', path: 'src/util.ts' })
  })

  it('reads a leading slash on Windows as the top of the checkout', async () => {
    const deps = winDeps(['C:\\Projects\\app\\src\\a.ts'])
    expect(await resolveChatPath('/src/a.ts', deps)).toEqual({ worktreeId: 'app', path: 'src/a.ts' })
  })

  it('opens an absolute path in whichever checkout holds it, a child agent’s worktree included', async () => {
    const deps = winDeps(['C:\\Projects\\.orbital-worktrees\\app\\feat-x\\src\\new.ts'])
    expect(await resolveChatPath('c:/projects/.orbital-worktrees/app/feat-x/src/new.ts:12', deps)).toEqual({
      worktreeId: 'child',
      path: 'src/new.ts'
    })
  })

  it('names a real file outside every checkout as external', async () => {
    const deps = winDeps(['D:\\notes\\plan.md'])
    expect(await resolveChatPath('D:\\notes\\plan.md', deps)).toEqual({ external: 'D:\\notes\\plan.md' })
  })

  it('answers null for a missing file, and never lets a relative path climb out', async () => {
    const deps = winDeps(['C:\\Windows\\win.ini'])
    expect(await resolveChatPath('src/missing.ts', deps)).toBeNull()
    expect(await resolveChatPath('../../Windows/win.ini', deps)).toBeNull()
  })

  it('on posix, tries a rooted path as itself and then from the top of the checkout', async () => {
    const files = new Set(['/home/me/app/src/a.ts', '/etc/hosts.txt'])
    const deps: ResolveDeps = {
      root: '/home/me/app',
      addDirs: [],
      worktrees: [{ id: 'app', path: '/home/me/app' }],
      ownWorktreeId: 'app',
      isFile: async (abs) => files.has(abs),
      platform: 'linux'
    }
    expect(await resolveChatPath('/src/a.ts', deps)).toEqual({ worktreeId: 'app', path: 'src/a.ts' })
    expect(await resolveChatPath('/etc/hosts.txt', deps)).toEqual({ external: '/etc/hosts.txt' })
    expect(await resolveChatPath('/home/me/app/src/a.ts', deps)).toEqual({ worktreeId: 'app', path: 'src/a.ts' })
  })
})

describe('helpers', () => {
  it('compares Windows paths caselessly and with either slash', () => {
    expect(under('C:\\Projects\\app', 'c:/projects/app/src/a.ts', 'win32')).toBe('src/a.ts')
    expect(under('C:\\Projects\\app', 'C:\\Projects\\application\\a.ts', 'win32')).toBeNull()
    expect(samePathKey('C:\\A\\b.md', 'win32')).toBe(samePathKey('c:/a/b.md', 'win32'))
  })

  it('opens documents but only reveals what would run', () => {
    expect(opensSafely('D:\\notes\\plan.md')).toBe(true)
    expect(opensSafely('D:\\notes\\shot.png')).toBe(true)
    expect(opensSafely('D:\\tools\\setup.exe')).toBe(false)
    expect(opensSafely('D:\\tools\\run.PS1')).toBe(false)
    expect(opensSafely('/usr/local/bin/tool')).toBe(false)
  })
})
