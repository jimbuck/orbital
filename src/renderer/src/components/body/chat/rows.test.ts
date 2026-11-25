import { describe, expect, it } from 'vitest'
import type { TurnItem } from '@shared/chat'
import { fixtureItems } from './fixtures'
import { blockItemIds, buildBlocks, reconcile, summarizeWork, type Block } from './rows'

const shape = (blocks: Block[]): string[] =>
  blocks.map((b) => (b.type === 'work' ? `work(${b.entries.map((e) => e.item.id).join(',')})` : `${b.type}:${b.key}`))

describe('buildBlocks', () => {
  it('groups consecutive tool calls and thinking into one ledger, broken by prose', () => {
    expect(shape(buildBlocks(fixtureItems))).toEqual([
      'user:u1',
      'work(th1,t-grep,t-read)',
      'assistant:a1',
      'work(t-edit,t-test-fail,t-write,t-task)',
      'plan:plan1',
      'work(t-shot,t-denied)',
      'artifact:art1',
      'notice:n1',
      'assistant:a2'
    ])
  })

  it('nests what ran under a tool call inside it, out of the main flow', () => {
    const blocks = buildBlocks(fixtureItems)
    const work = blocks[3]
    if (work.type !== 'work') throw new Error('expected a ledger')
    const task = work.entries.find((e) => e.item.id === 't-task')
    expect(shape(task?.children ?? [])).toEqual(['work(t-task-read)', 'assistant:a-task'])
    expect(blockItemIds(work)).toEqual(['t-edit', 't-test-fail', 't-write', 't-task', 't-task-read', 'a-task'])
  })

  it('shows a child in the main flow when its parent is not there', () => {
    const orphan: TurnItem[] = [
      { kind: 'user', id: 'u', text: 'hi' },
      { kind: 'assistant', id: 'a', parentId: 'gone', markdown: 'x', final: true }
    ]
    expect(shape(buildBlocks(orphan))).toEqual(['user:u', 'assistant:a'])
  })

  it('marks every plan but the last of a turn as superseded', () => {
    const plan = (id: string): TurnItem => ({ kind: 'plan', id, entries: [{ text: 'x', status: 'pending' }] })
    const blocks = buildBlocks([
      { kind: 'user', id: 'u1', text: 'a' },
      plan('p1'),
      plan('p2'),
      { kind: 'user', id: 'u2', text: 'b' },
      plan('p3')
    ])
    expect(blocks.filter((b) => b.type === 'plan').map((b) => (b.type === 'plan' ? [b.key, b.superseded] : null))).toEqual([
      ['p1', true],
      ['p2', false],
      ['p3', false]
    ])
  })
})

describe('reconcile', () => {
  it('hands back the previous blocks, object for object, when nothing changed', () => {
    const first = reconcile([], buildBlocks(fixtureItems))
    const again = reconcile(first, buildBlocks(fixtureItems))
    expect(again).toBe(first)
  })

  it('replaces only the block whose item changed', () => {
    const first = reconcile([], buildBlocks(fixtureItems))
    const items = fixtureItems.map((i) => (i.id === 'a2' && i.kind === 'assistant' ? { ...i, markdown: 'changed' } : i))
    const next = reconcile(first, buildBlocks(items))
    expect(next).not.toBe(first)
    next.slice(0, -1).forEach((b, i) => expect(b).toBe(first[i]))
    expect(next.at(-1)).not.toBe(first.at(-1))
  })

  it('keeps a ledger’s other rows when one of its tools changes, including nested ones', () => {
    const first = reconcile([], buildBlocks(fixtureItems))
    const items = fixtureItems.map((i) => (i.id === 't-task-read' && i.kind === 'tool' ? { ...i, status: 'error' as const } : i))
    const next = reconcile(first, buildBlocks(items))
    const before = first[3]
    const after = next[3]
    if (before.type !== 'work' || after.type !== 'work') throw new Error('expected ledgers')
    expect(after).not.toBe(before)
    expect(after.entries[0]).toBe(before.entries[0])
    expect(after.entries[3]).not.toBe(before.entries[3])
    // The untouched sibling inside the changed tool is kept too.
    expect(after.entries[3].children?.[1]).toBe(before.entries[3].children?.[1])
    expect(next[0]).toBe(first[0])
  })
})

describe('summarizeWork', () => {
  it('counts tool calls by kind and how many failed, leaving thinking out', () => {
    const blocks = buildBlocks(fixtureItems)
    const all = blocks.flatMap((b) => (b.type === 'work' ? b.entries : []))
    const summary = summarizeWork(all)
    expect(summary.total).toBe(8)
    expect(summary.failed).toBe(1)
    expect(summary.parts).toEqual(expect.arrayContaining(['2 edits', '1 read', '2 commands', '1 search', '1 subagent']))
  })
})
