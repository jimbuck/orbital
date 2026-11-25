import type { ChatEventEnvelope } from '@shared/chat'

/**
 * One bridge subscription for chat events, fanned out by tab id.
 *
 * The chat twin of lib/terminalStream: chat tabs stay mounted while hidden,
 * so a listener per tab would wake every conversation for each token any one
 * of them streamed. The bridge is subscribed once, lazily, and dropped again
 * when the last tab leaves, so tests that stub the bridge per case see a
 * fresh subscription each time.
 */

type Handler = (evt: ChatEventEnvelope) => void

const handlers = new Map<string, Set<Handler>>()
let unsub: (() => void) | null = null

/** Events for one tab, in the order main sent them; returns the unsubscribe. */
export function onChatEvent(tabId: string, handler: Handler): () => void {
  let set = handlers.get(tabId)
  if (!set) {
    set = new Set()
    handlers.set(tabId, set)
  }
  set.add(handler)
  if (!unsub) {
    unsub = window.orbital.onChatEvent((evt) => {
      const targets = handlers.get(evt.tabId)
      if (!targets) return
      // Copied, so a handler that unsubscribes mid-dispatch skips nobody.
      for (const h of [...targets]) h(evt)
    })
  }
  return () => {
    const cur = handlers.get(tabId)
    if (!cur) return
    cur.delete(handler)
    if (cur.size === 0) handlers.delete(tabId)
    if (handlers.size === 0 && unsub) {
      unsub()
      unsub = null
    }
  }
}
