// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  artifactKind,
  copyPayload,
  displayUrl,
  isWebUrl,
  kindLabel,
  worktreeRelative,
  type ArtifactItem
} from './artifactModel'

const item = (source: ArtifactItem['source']): ArtifactItem => ({ kind: 'artifact', id: 'a1', title: 'T', source })

describe('artifactKind', () => {
  it('reads the kind off the source', () => {
    expect(artifactKind(item({ html: '<p>x</p>' }))).toBe('html')
    expect(artifactKind(item({ markdown: '# x' }))).toBe('markdown')
    expect(artifactKind(item({ url: 'https://example.com' }))).toBe('url')
    expect(artifactKind(item({}))).toBe('empty')
  })

  it('counts an empty document as the kind it is', () => {
    expect(artifactKind(item({ html: '' }))).toBe('html')
    expect(artifactKind(item({ markdown: '' }))).toBe('markdown')
  })

  it('is not changed by the file a document was read from', () => {
    expect(artifactKind(item({ html: '<p>', file: 'report.html' }))).toBe('html')
    expect(artifactKind(item({ markdown: '#', file: 'notes.md' }))).toBe('markdown')
  })
})

describe('kindLabel', () => {
  it('names each kind', () => {
    expect(kindLabel(item({ html: '<p>' }))).toBe('HTML')
    expect(kindLabel(item({ markdown: '#' }))).toBe('Markdown')
    expect(kindLabel(item({ url: 'https://example.com' }))).toBe('Link')
  })

  it('calls an .svg file an SVG, though it arrives wrapped as HTML', () => {
    expect(kindLabel(item({ html: '<svg/>', file: 'C:\\repo\\docs\\Flow.SVG' }))).toBe('SVG')
  })
})

describe('copyPayload', () => {
  it('copies the source itself', () => {
    expect(copyPayload(item({ html: '<p>x</p>' }))).toEqual({ label: 'Copy HTML', text: '<p>x</p>' })
    expect(copyPayload(item({ markdown: '# x' }))).toEqual({ label: 'Copy Markdown', text: '# x' })
    expect(copyPayload(item({ url: 'https://example.com/a' }))).toEqual({ label: 'Copy link', text: 'https://example.com/a' })
  })

  it('has nothing to copy from an empty source', () => {
    expect(copyPayload(item({}))).toBeNull()
  })
})

describe('worktreeRelative', () => {
  it('relativizes a file inside the Worktree', () => {
    expect(worktreeRelative('/home/me/repo', '/home/me/repo/docs/report.html')).toBe('docs/report.html')
  })

  it('reads Windows paths, in either case and with either slash', () => {
    expect(worktreeRelative('C:\\Projects\\repo', 'c:\\projects\\repo\\docs\\Report.html')).toBe('docs/Report.html')
    expect(worktreeRelative('C:/Projects/repo/', 'C:/Projects/repo/a.md')).toBe('a.md')
  })

  it('keeps case significant where the filesystem does', () => {
    expect(worktreeRelative('/home/me/repo', '/home/me/Repo/a.md')).toBeNull()
  })

  it('answers null for a file outside the Worktree', () => {
    // Where main persists inline artifacts: not a path the user ever chose.
    expect(worktreeRelative('C:\\Projects\\repo', 'C:\\Users\\me\\AppData\\Roaming\\Orbital\\artifacts\\a.html')).toBeNull()
    expect(worktreeRelative('/home/me/repo', '/home/me/repo-other/a.html')).toBeNull()
  })

  it('takes an already-relative path as it is', () => {
    expect(worktreeRelative('/home/me/repo', 'docs/a.md')).toBe('docs/a.md')
    expect(worktreeRelative(undefined, './docs\\a.md')).toBe('docs/a.md')
  })

  it('refuses a relative path that climbs out', () => {
    expect(worktreeRelative('/home/me/repo', '../secrets.md')).toBeNull()
  })

  it('answers null with no file, or no root to measure an absolute one against', () => {
    expect(worktreeRelative('/home/me/repo', undefined)).toBeNull()
    expect(worktreeRelative(undefined, '/home/me/repo/a.md')).toBeNull()
    expect(worktreeRelative('/home/me/repo', '/home/me/repo')).toBeNull()
  })
})

describe('web links', () => {
  it('accepts http and https only', () => {
    expect(isWebUrl('https://claude.ai/artifact/1')).toBe(true)
    expect(isWebUrl('http://localhost:3000')).toBe(true)
    expect(isWebUrl('javascript:alert(1)')).toBe(false)
    expect(isWebUrl('file:///etc/passwd')).toBe(false)
    expect(isWebUrl('')).toBe(false)
    expect(isWebUrl(undefined)).toBe(false)
  })

  it('shows a URL without its scheme', () => {
    expect(displayUrl('https://example.com/')).toBe('example.com')
    expect(displayUrl('http://localhost:3000/a/b')).toBe('localhost:3000/a/b')
  })
})
