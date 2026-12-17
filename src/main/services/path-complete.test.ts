import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { isPathLike } from '@shared/filePath'
import { completePath } from './path-complete'

let root = ''
let repo = ''

beforeAll(() => {
  // root/
  //   repo/   (the chat's checkout)  src/  README.md  .env
  //   docs/   Guide.md  img/
  //   My Notes/
  root = mkdtempSync(join(tmpdir(), 'orbital-complete-'))
  repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'README.md'), '')
  writeFileSync(join(repo, '.env'), '')
  mkdirSync(join(root, 'docs', 'img'), { recursive: true })
  writeFileSync(join(root, 'docs', 'Guide.md'), '')
  mkdirSync(join(root, 'My Notes'))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('isPathLike', () => {
  it('reads relative, home and absolute paths as paths, and names as names', () => {
    for (const q of ['./', '../', '..', '.', '../docs/G', '~', '~/', '/', '/etc', 'C:', 'C:/', 'C:\\Users', 'd:/x']) expect(isPathLike(q), q).toBe(true)
    for (const q of ['src', 'src/main', 'README', '.env', '...', 'store.ts']) expect(isPathLike(q), q).toBe(false)
  })
})

describe('completePath', () => {
  it('lists the checkout itself for a bare @: folders first, hidden names left out', async () => {
    expect(await completePath('', repo, 'linux')).toEqual([
      { path: 'src/', name: 'src', dir: true },
      { path: 'README.md', name: 'README.md', dir: false }
    ])
  })

  it('shows hidden names once a dot is typed', async () => {
    expect((await completePath('./.e', repo, 'linux')).map((c) => c.path)).toEqual(['./.env'])
  })

  it('goes above the checkout, keeping the path as typed', async () => {
    expect((await completePath('..', repo, 'linux')).map((c) => c.path)).toEqual(['../docs/', '../My Notes/', '../repo/'])
    expect(await completePath('../docs/', repo, 'linux')).toEqual([
      { path: '../docs/img/', name: 'img', dir: true },
      { path: '../docs/Guide.md', name: 'Guide.md', dir: false }
    ])
  })

  it('filters by the name being typed, ignoring case where the filesystem does', async () => {
    expect((await completePath('../docs/g', repo, 'win32')).map((c) => c.path)).toEqual(['../docs/Guide.md'])
    expect(await completePath('../docs/g', repo, 'linux')).toEqual([])
  })

  it('completes an absolute path, with / as the separator', async () => {
    const abs = join(root, 'do').replace(/\\/g, '/')
    expect((await completePath(abs, repo, 'linux')).map((c) => c.path)).toEqual([`${root.replace(/\\/g, '/')}/docs/`])
    const back = `${root}\\docs\\G`
    if (process.platform === 'win32') expect((await completePath(back, repo, 'win32')).map((c) => c.name)).toEqual(['Guide.md'])
  })

  it('writes ~ out as the home folder', async () => {
    const got = await completePath('~/', repo, process.platform)
    const home = homedir().replace(/\\/g, '/')
    for (const c of got) expect(c.path.startsWith(`${home}/`)).toBe(true)
  })

  it('completes to nothing for a folder that is not there', async () => {
    expect(await completePath('../nope/x', repo, 'linux')).toEqual([])
  })
})
