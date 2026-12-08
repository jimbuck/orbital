import { describe, expect, it } from 'vitest'
import { composerMarks } from './composerMarks'

const kinds = (text: string): string => composerMarks(text).map((s) => `${s.kind}:${s.text}`).join('|')

describe('composerMarks', () => {
  it('marks inline code, bold and italic', () => {
    expect(kinds('run `npm test` now')).toBe('plain:run |mark:`|code:npm test|mark:`|plain: now')
    expect(kinds('a **big** and *small* deal')).toBe('plain:a |mark:**|bold:big|mark:**|plain: and |mark:*|italic:small|mark:*|plain: deal')
    expect(kinds('*a*')).toBe('mark:*|italic:a|mark:*')
  })

  it('marks a fenced block, even one still being typed', () => {
    expect(kinds('see\n```ts\nconst a = 1\n```\nok')).toBe('plain:see\n|fence:```ts\nconst a = 1\n```|plain:\nok')
    expect(kinds('```\nhalf')).toBe('fence:```\nhalf')
  })

  it('leaves what is not closed, or is plain arithmetic, alone', () => {
    expect(kinds('an `open tick')).toBe('plain:an `open tick')
    expect(kinds('2 * 3 * 4')).toBe('plain:2 * 3 * 4')
    expect(kinds('snake_case_name and a*b*c')).toBe('plain:snake_case_name and a*b*c')
  })

  it('always gives back the text exactly', () => {
    for (const t of ['', '`', '**', '***x***', '`a` `b`', '```', 'a\n\n`b`\n']) {
      expect(composerMarks(t).map((s) => s.text).join('')).toBe(t)
    }
  })
})
