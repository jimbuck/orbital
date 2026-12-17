import { beforeEach, describe, expect, it, vi } from 'vitest'

const listing = vi.hoisted(() => ({ paths: [] as string[] }))

vi.mock('./git', () => ({ git: { filePaths: vi.fn(async () => listing.paths) } }))
vi.mock('../db/repositories', () => ({
  worktrees: {
    listPaths: () => [
      { id: 'wt', path: '/repo', kind: 'worktree' },
      { id: 'folder', path: '/proj', kind: 'folder' }
    ]
  }
}))

import { clear, searchMentions } from './file-index'

beforeEach(() => {
  clear()
  listing.paths = ['src/renderer/store.ts', 'src/main/index.ts', 'docs/guide.md', 'README.md']
})

describe('searchMentions', () => {
  it('finds folders as well as files, folders ending in /', async () => {
    const hits = await searchMentions('wt', 'renderer')
    expect(hits).toContainEqual({ path: 'src/renderer/', dir: true })
    expect(hits).toContainEqual({ path: 'src/renderer/store.ts', dir: false })
  })

  it('lists every folder that holds a file, nested ones too', async () => {
    const dirs = (await searchMentions('wt', 's')).filter((h) => h.dir).map((h) => h.path)
    expect(dirs).toEqual(expect.arrayContaining(['src/', 'src/main/', 'src/renderer/', 'docs/']))
  })

  it('keeps to the limit, best matches first', async () => {
    const hits = await searchMentions('wt', 'docs', 1)
    expect(hits).toEqual([{ path: 'docs/', dir: true }])
  })

  it('returns nothing for a blank query, an unknown worktree or a folder session', async () => {
    expect(await searchMentions('wt', '  ')).toEqual([])
    expect(await searchMentions('nope', 'src')).toEqual([])
    expect(await searchMentions('folder', 'src')).toEqual([])
  })
})
