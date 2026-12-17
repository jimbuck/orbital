import { describe, expect, it } from 'vitest'
import { detectTrigger, mentionText } from './Composer'

const at = (text: string): ReturnType<typeof detectTrigger> => detectTrigger(text, text.length)

describe('detectTrigger mentions', () => {
  it('reads a bare @name, including path-like ones', () => {
    expect(at('look at @src/ma')).toEqual({ type: 'mention', query: 'src/ma', start: 8, end: 15 })
    expect(at('@../docs/')).toMatchObject({ type: 'mention', query: '../docs/' })
    expect(at('@')).toMatchObject({ type: 'mention', query: '' })
  })

  it('reads an open quoted mention, spaces and all', () => {
    expect(at('see @"My Notes/pl')).toEqual({ type: 'mention', query: 'My Notes/pl', start: 4, end: 17, quoted: true })
  })

  it('stops once a quoted mention is closed, or a bare one is followed by a space', () => {
    expect(at('see @"My Notes/plan.md" ')).toBeNull()
    expect(at('see @src/x.ts ')).toBeNull()
    expect(at('mail me@example')).toBeNull()
  })
})

describe('mentionText', () => {
  it('leaves a folder open so the menu goes on into it', () => {
    expect(mentionText('src/', true)).toBe('@src/')
    expect(mentionText('My Notes/', true)).toBe('@"My Notes/')
  })

  it('closes a file with a space, quoting it when it needs to be', () => {
    expect(mentionText('src/a.ts', false)).toBe('@src/a.ts ')
    expect(mentionText('My Notes/plan.md', false)).toBe('@"My Notes/plan.md" ')
    expect(mentionText('a.ts', false, true)).toBe('@"a.ts" ')
  })
})
