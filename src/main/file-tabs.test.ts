// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

// On disk: <base>/repo/.git with docs/guide.md in it, and a loose <base>/loose/notes.md.
const base = mkdtempSync(join(tmpdir(), 'orbital-external-'))
mkdirSync(join(base, 'repo', '.git'), { recursive: true })
mkdirSync(join(base, 'repo', 'docs'), { recursive: true })
mkdirSync(join(base, 'loose'), { recursive: true })
afterAll(() => rmSync(base, { recursive: true, force: true }))
const outsideFile = join(base, 'loose', 'notes.md')
const otherFile = join(base, 'loose', 'other.md')
const repoDoc = join(base, 'repo', 'docs', 'guide.md')

// One worktree with a relative file tab and one opened by absolute path
// (backslashes or slashes, as the tab stores it).
const worktrees = new Map([
  [
    'wt-1',
    {
      id: 'wt-1',
      panes: [
        {
          tabs: [
            { type: 'file', config: { filePath: 'src/main.ts' } },
            { type: 'file', config: { filePath: outsideFile.replace(/\\/g, '/') } },
            { type: 'file', config: { filePath: repoDoc.replace(/\\/g, '/') } },
            { type: 'terminal', config: {} }
          ]
        }
      ]
    }
  ]
])
vi.mock('./runtime', () => ({ tables: { worktrees: { get: (id: string) => worktrees.get(id) } } }))

const { grantedExternalAsset, grantedExternalPath } = await import('./file-tabs')

describe('grantedExternalAsset', () => {
  it("grants images under an open external markdown file's folder, or its repo", () => {
    const loose = join(base, 'loose', 'img', 'a.png')
    expect(grantedExternalAsset('wt-1', loose)).toBe(resolve(loose))
    // In a repo, `../assets/x.png` from docs/ is still inside it.
    const repoImg = join(base, 'repo', 'assets', 'logo.svg')
    expect(grantedExternalAsset('wt-1', repoImg.replace(/\\/g, '/'))).toBe(resolve(repoImg))
  })

  it('grants nothing above that root, nothing but images, and nothing to another worktree', () => {
    expect(grantedExternalAsset('wt-1', join(base, 'secret.png'))).toBeNull()
    expect(grantedExternalAsset('wt-1', join(base, 'loose', 'id_rsa'))).toBeNull()
    expect(grantedExternalAsset('wt-1', join(base, 'loose', 'notes.txt'))).toBeNull()
    expect(grantedExternalAsset('wt-1', 'loose/a.png')).toBeNull()
    expect(grantedExternalAsset('wt-2', join(base, 'loose', 'a.png'))).toBeNull()
  })
})

describe('grantedExternalPath', () => {
  it('grants the absolute path an open file tab is showing', () => {
    expect(grantedExternalPath('wt-1', outsideFile)).toBe(resolve(outsideFile))
    expect(grantedExternalPath('wt-1', outsideFile.replace(/\\/g, '/'))).toBe(resolve(outsideFile))
  })

  it('grants nothing else', () => {
    // Another file in the same directory: no tab, no grant.
    expect(grantedExternalPath('wt-1', otherFile)).toBeNull()
    // Relative paths stay with the containment gate, even when a tab shows them.
    expect(grantedExternalPath('wt-1', 'src/main.ts')).toBeNull()
    // The tab belongs to wt-1 only.
    expect(grantedExternalPath('wt-2', outsideFile)).toBeNull()
  })
})
