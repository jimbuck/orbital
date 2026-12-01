import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatEventEnvelope } from '@shared/chat'
import { onChatEvent } from './chatStream'

/**
 * One bridge subscription fanned out by tab id, opened for the first listener
 * and closed after the last (the chat twin of terminalStream).
 */

let bridgeCbs: Set<(evt: ChatEventEnvelope) => void>
let subscribeCalls: number

beforeEach(() => {
  bridgeCbs = new Set()
  subscribeCalls = 0
  vi.stubGlobal('orbital', {
    onChatEvent: (cb: (evt: ChatEventEnvelope) => void) => {
      subscribeCalls++
      bridgeCbs.add(cb)
      return () => bridgeCbs.delete(cb)
    }
  })
})

afterEach(() => vi.unstubAllGlobals())

const emit = (tabId: string, seq: number): void => {
  for (const cb of [...bridgeCbs]) cb({ tabId, seq, event: { t: 'request-done', id: 'x' } })
}

describe('chatStream', () => {
  it('routes each envelope to the listeners of its tab only, over one bridge subscription', () => {
    const a: number[] = []
    const b: number[] = []
    const offA = onChatEvent('A', (e) => a.push(e.seq))
    const offB = onChatEvent('B', (e) => b.push(e.seq))
    expect(subscribeCalls).toBe(1)

    emit('A', 1)
    emit('B', 2)
    emit('C', 3)
    expect(a).toEqual([1])
    expect(b).toEqual([2])

    offA()
    emit('A', 4)
    expect(a).toEqual([1])
    expect(bridgeCbs.size).toBe(1)

    offB()
    expect(bridgeCbs.size).toBe(0)
  })

  it('re-opens the bridge subscription for a listener added after the last one left', () => {
    onChatEvent('A', () => {})()
    expect(bridgeCbs.size).toBe(0)
    const seen: number[] = []
    const off = onChatEvent('A', (e) => seen.push(e.seq))
    expect(subscribeCalls).toBe(2)
    emit('A', 9)
    expect(seen).toEqual([9])
    off()
  })

  it('lets a handler unsubscribe during dispatch without skipping the others', () => {
    const seen: string[] = []
    const off1 = onChatEvent('A', () => {
      seen.push('first')
      off1()
    })
    const off2 = onChatEvent('A', () => seen.push('second'))
    emit('A', 1)
    expect(seen).toEqual(['first', 'second'])
    off2()
  })
})
