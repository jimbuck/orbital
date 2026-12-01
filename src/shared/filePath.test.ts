import { describe, expect, it } from 'vitest'
import { foldsCase, movedPath, samePath, toSlashes } from './filePath'

describe('file tab paths', () => {
  it('stores paths with forward slashes', () => {
    expect(toSlashes('src\\deep\\x.ts')).toBe('src/deep/x.ts')
    expect(toSlashes('C:\\repo\\a.txt')).toBe('C:/repo/a.txt')
  })

  it('folds case only on platforms whose filesystems usually do', () => {
    expect(foldsCase('win32')).toBe(true)
    expect(foldsCase('darwin')).toBe(true)
    expect(foldsCase('linux')).toBe(false)
  })

  it('compares either slash, and case only when told to fold it', () => {
    expect(samePath('src\\A.ts', 'src/A.ts', false)).toBe(true)
    expect(samePath('src/A.ts', 'src/a.ts', true)).toBe(true)
    expect(samePath('src/A.ts', 'src/a.ts', false)).toBe(false)
  })

  it('moves a path and anything under a renamed directory, with forward slashes', () => {
    expect(movedPath('src\\a.ts', 'src/a.ts', 'src/b.ts', true)).toBe('src/b.ts')
    expect(movedPath('src\\deep\\x.ts', 'src', 'lib', true)).toBe('lib/deep/x.ts')
    expect(movedPath('SRC/x.ts', 'src', 'lib', false)).toBeNull()
    expect(movedPath('srcx/x.ts', 'src', 'lib', true)).toBeNull()
  })
})
