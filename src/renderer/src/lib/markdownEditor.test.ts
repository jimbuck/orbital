// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { markdownExtensions } from './markdownEditor'

function roundTrip(md: string): string {
  const editor = new Editor({ extensions: markdownExtensions(), content: md, contentType: 'markdown' })
  const out = editor.getMarkdown()
  editor.destroy()
  return out
}

describe('markdownExtensions', () => {
  it('keeps the markdown a task description is written in', () => {
    const md = [
      '# Heading',
      '',
      'Some **bold**, *italic*, ~~struck~~ and `code`, with a [link](https://example.com).',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '- [ ] open',
      '- [x] done',
      '',
      '> quoted',
      '',
      '```ts',
      'const a = 1',
      '```',
      '',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |'
    ].join('\n')
    const out = roundTrip(md)
    for (const piece of [
      '# Heading',
      '**bold**',
      '*italic*',
      '~~struck~~',
      '`code`',
      '[link](https://example.com)',
      '- one',
      '1. first',
      '- [ ] open',
      '- [x] done',
      '> quoted',
      '```ts\nconst a = 1\n```',
      '| a'
    ]) {
      expect(out).toContain(piece)
    }
  })
})
