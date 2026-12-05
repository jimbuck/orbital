import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { MAX_ITEMS, MAX_TOOL_TEXT, transcriptToItems } from './transcript-history'

// All fixtures are synthetic; they mirror the transcript shapes only.
const j = (...lines: unknown[]): string => lines.map((l) => JSON.stringify(l)).join('\n')
const user = (uuid: string, content: unknown, extra: object = {}): object => ({
  type: 'user',
  uuid,
  message: { role: 'user', content },
  ...extra
})
const asst = (uuid: string, content: unknown[], extra: object = {}): object => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content },
  ...extra
})

describe('transcriptToItems', () => {
  it('maps a plain exchange with thinking', () => {
    const items = transcriptToItems(
      j(
        { type: 'summary', summary: 'x' },
        user('u1', 'hello there', { timestamp: '2026-01-01T00:00:00.000Z' }),
        asst('a1', [{ type: 'thinking', thinking: 'hmm' }]),
        asst('a2', [{ type: 'text', text: 'hi!' }])
      )
    )
    expect(items.map((i) => i.kind)).toEqual(['user', 'thinking', 'assistant'])
    expect(items[0]).toMatchObject({ id: 'u1', text: 'hello there', createdAt: Date.parse('2026-01-01T00:00:00.000Z') })
    expect(items[2]).toMatchObject({ markdown: 'hi!', final: true })
    expect(new Set(items.map((i) => i.id)).size).toBe(3)
  })

  it('pairs tool_use with tool_result and sets status', () => {
    const items = transcriptToItems(
      j(
        asst('a1', [
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test\nmore' } },
          { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'src/a.ts' } },
          { type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'foo' } }
        ]),
        user('u2', [
          { type: 'tool_result', tool_use_id: 't1', content: 'all good' },
          { type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'nope' }] }
        ])
      )
    )
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({ kind: 'tool', toolKind: 'exec', status: 'ok', title: 'npm test', output: { text: 'all good' } })
    expect(items[1]).toMatchObject({ toolKind: 'read', status: 'error', title: 'src/a.ts', output: { text: 'nope', isError: true } })
    expect(items[2]).toMatchObject({ toolKind: 'search', status: 'running' })
  })

  it('tells a denied tool from a failed one', () => {
    const items = transcriptToItems(
      j(
        asst('a1', [
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'rm -rf x' } },
          { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'curl x' } },
          { type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } },
          { type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'false' } }
        ]),
        user('u1', [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'The user denied this.' }], {
          toolUseResult: 'Error: The user denied this.'
        }),
        user('u2', [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'Permission for this action was denied by auto mode' }], {
          toolUseResult: 'Error: Permission for this action was denied by auto mode'
        }),
        user('u3', [{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: "The user doesn't want to proceed with this tool use." }], {
          toolUseResult: 'User rejected tool use'
        }),
        user('u4', [{ type: 'tool_result', tool_use_id: 't4', is_error: true, content: 'Exit code 1' }], { toolUseResult: 'Error: Exit code 1' })
      )
    )
    expect(items.map((i) => (i.kind === 'tool' ? i.status : ''))).toEqual(['denied', 'denied', 'denied', 'error'])
  })

  it('classifies tools and fills edit', () => {
    const items = transcriptToItems(
      j(
        asst('a', [
          { type: 'tool_use', id: '1', name: 'Edit', input: { file_path: 'f.ts', old_string: 'a', new_string: 'b' } },
          { type: 'tool_use', id: '2', name: 'Write', input: { file_path: 'g.ts', content: 'xyz' } },
          { type: 'tool_use', id: '3', name: 'MultiEdit', input: { file_path: 'h.ts', edits: [{ old_string: 'p', new_string: 'q' }] } },
          { type: 'tool_use', id: '4', name: 'mcp__srv__do', input: {} },
          { type: 'tool_use', id: '5', name: 'Agent', input: { description: 'dig' } },
          { type: 'tool_use', id: '6', name: 'TodoWrite', input: {} },
          { type: 'tool_use', id: '7', name: 'WebFetch', input: { url: 'https://x.test' } },
          { type: 'tool_use', id: '8', name: 'Whatever', input: {} }
        ])
      )
    )
    expect(items.map((i) => (i.kind === 'tool' ? i.toolKind : ''))).toEqual([
      'edit',
      'edit',
      'edit',
      'mcp',
      'task',
      'todo',
      'fetch',
      'other'
    ])
    expect(items[0]).toMatchObject({ edit: { path: 'f.ts', edits: [{ old: 'a', new: 'b' }] } })
    expect(items[1]).toMatchObject({ edit: { path: 'g.ts', created: true, edits: [{ old: '', new: 'xyz' }] } })
    expect(items[2]).toMatchObject({ edit: { edits: [{ old: 'p', new: 'q' }] } })
  })

  it('titles a file tool with its path relative to the worktree, as the live chat does', () => {
    const root = resolve('/repo')
    const inside = join(root, 'src', 'a.ts')
    const outside = resolve('/other/b.ts')
    const items = transcriptToItems(
      j(
        asst('a', [
          { type: 'tool_use', id: '1', name: 'Read', input: { file_path: inside } },
          { type: 'tool_use', id: '2', name: 'Read', input: { file_path: outside } }
        ])
      ),
      root
    )
    expect(items.map((i) => (i.kind === 'tool' ? i.title : ''))).toEqual([join('src', 'a.ts'), outside])
  })

  it('skips injected and meta user lines, keeps commands and images', () => {
    const items = transcriptToItems(
      j(
        user('m', 'Caveat: The messages below were generated by the user while running local commands.', { isMeta: true }),
        user('s', '<local-command-stdout>ok</local-command-stdout>'),
        user('r', '<system-reminder>injected</system-reminder>'),
        user('c', '<command-name>/review</command-name>\n<command-args>main</command-args>'),
        user('t', [
          { type: 'text', text: 'look <system-reminder>x</system-reminder>' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
        ]),
        user('i', [{ type: 'text', text: '[Request interrupted by user]' }])
      )
    )
    expect(items.map((i) => i.kind)).toEqual(['user', 'user', 'notice'])
    expect(items[0]).toMatchObject({ text: '/review main' })
    expect(items[1]).toMatchObject({ text: 'look', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
  })

  it('nests sidechain and parent_tool_use_id items', () => {
    const items = transcriptToItems(
      j(
        asst('a', [{ type: 'tool_use', id: 'task1', name: 'Task', input: {} }]),
        asst('b', [{ type: 'text', text: 'inner' }], { isSidechain: true }),
        asst('c', [{ type: 'text', text: 'explicit' }], { parent_tool_use_id: 'other' })
      )
    )
    expect(items[1]).toMatchObject({ parentId: 'task1' })
    expect(items[2]).toMatchObject({ parentId: 'other' })
  })

  it('survives malformed lines and caps tool output', () => {
    const big = 'x'.repeat(MAX_TOOL_TEXT * 2)
    const text = [
      '{not json',
      'null',
      '[]',
      JSON.stringify({ type: 'assistant', message: 5 }),
      JSON.stringify(asst('z', [null, 7, { type: 'tool_use', id: 't', name: 'Bash', input: {} }])),
      JSON.stringify(user('u', [{ type: 'tool_result', tool_use_id: 't', content: big }]))
    ].join('\n')
    const items = transcriptToItems(text)
    expect(items).toHaveLength(1)
    const out = (items[0] as { output?: { text?: string } }).output?.text ?? ''
    expect(out.length).toBeLessThan(MAX_TOOL_TEXT + 50)
  })

  it('truncates to the most recent items with a notice', () => {
    const lines = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => user(`u${i}`, `msg ${i}`))
    const items = transcriptToItems(j(...lines))
    expect(items).toHaveLength(MAX_ITEMS + 1)
    expect(items[0]).toMatchObject({ kind: 'notice' })
    expect(items[items.length - 1]).toMatchObject({ text: `msg ${MAX_ITEMS + 4}` })
  })
})
