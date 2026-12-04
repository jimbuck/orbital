import { describe, expect, it } from 'vitest'
import type { TurnItem } from '@shared/chat'
import { titleFrom, transcriptMeta, typedMessages } from './session-titles'

const j = (...lines: unknown[]): string => lines.map((l) => JSON.stringify(l)).join('\n')
const user = (uuid: string, content: unknown, extra: object = {}): object => ({
  type: 'user',
  uuid,
  message: { role: 'user', content },
  ...extra
})

describe('titleFrom', () => {
  it('takes the first non-blank line, flattened and kept short', () => {
    expect(titleFrom('\n\n  Fix   the   build \nand more')).toBe('Fix the build')
    const long = titleFrom('x'.repeat(200))
    expect(long).toHaveLength(90)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('typedMessages', () => {
  it('keeps what the person typed, not what another agent sent', () => {
    const items = [
      { kind: 'user', id: '1', text: 'mine' },
      { kind: 'user', id: '2', text: 'an update', origin: 'agent-update' },
      { kind: 'assistant', id: '3', markdown: 'reply', final: true },
      { kind: 'user', id: '4', text: '  ' },
      { kind: 'user', id: '5', text: 'again', origin: 'human' }
    ] as unknown as TurnItem[]
    expect(typedMessages(items)).toEqual(['mine', 'again'])
  })
})

describe('transcriptMeta', () => {
  it('titles a session by its first prompt, with its branch', () => {
    const head = j(user('u1', 'Add a dark theme\nwith tokens', { gitBranch: 'feat/theme' }), user('u2', 'and tests'))
    expect(transcriptMeta(head, '')).toEqual({ title: 'Add a dark theme', branch: 'feat/theme' })
  })

  it('prefers a /rename title, wherever it is', () => {
    const head = j(user('u1', 'first prompt'))
    const tail = j({ type: 'custom-title', customTitle: 'Theme work', sessionId: 'x' })
    expect(transcriptMeta(head, tail)?.title).toBe('Theme work')
  })

  it('skips the injected text Claude puts before the first prompt', () => {
    const head = j(user('u0', '<local-command-caveat>Caveat</local-command-caveat>', { isMeta: true }), user('u1', 'real question'))
    expect(transcriptMeta(head, '')?.title).toBe('real question')
  })

  it('is null for a session with no prompt', () => {
    expect(transcriptMeta(j({ type: 'summary', summary: 'Nothing' }), '')).toBeNull()
    expect(transcriptMeta('', '')).toBeNull()
  })

  it('ignores a torn line where the head was cut', () => {
    const head = `${j(user('u1', 'kept'))}\n{"type":"user","message":{"role":"us`
    expect(transcriptMeta(head, '')?.title).toBe('kept')
  })
})
