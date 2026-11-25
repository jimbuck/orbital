/**
 * Where each chat tab's event log is kept: the `chat_events` table (one row per
 * event, keyed by tab and sequence number; see db/database.ts). The log is
 * what a chat tab looks like after a restart, so it is written as events
 * happen. Streaming deltas are never stored: the completed item always follows
 * them, and a log of every token would dwarf the conversation it describes.
 */
import type { ChatEvent } from '@shared/chat'
import { getDb, writeTx } from '../../../db/database'

export interface StoredChatEvent {
  seq: number
  event: ChatEvent
}

export interface ChatEventStore {
  /** Every stored event for the tab, oldest first. */
  load(tabId: string): StoredChatEvent[]
  append(tabId: string, seq: number, event: ChatEvent): void
  /** Replace the tab's whole log with these rows (compaction). */
  replace(tabId: string, rows: StoredChatEvent[]): void
  clear(tabId: string): void
}

export function sqliteChatEventStore(): ChatEventStore {
  return {
    load(tabId) {
      const rows = getDb()
        .prepare('SELECT seq, event FROM chat_events WHERE tab_id = ? ORDER BY seq')
        .all(tabId) as { seq: number; event: string }[]
      const out: StoredChatEvent[] = []
      for (const row of rows) {
        try {
          out.push({ seq: row.seq, event: JSON.parse(row.event) as ChatEvent })
        } catch {
          // A row this build cannot read is skipped, not fatal to the whole tab.
        }
      }
      return out
    },
    append(tabId, seq, event) {
      getDb()
        .prepare('INSERT OR REPLACE INTO chat_events (tab_id, seq, event, created_at) VALUES (?, ?, ?, ?)')
        .run(tabId, seq, JSON.stringify(event), Date.now())
    },
    replace(tabId, rows) {
      writeTx(() => {
        const db = getDb()
        db.prepare('DELETE FROM chat_events WHERE tab_id = ?').run(tabId)
        const insert = db.prepare('INSERT INTO chat_events (tab_id, seq, event, created_at) VALUES (?, ?, ?, ?)')
        const now = Date.now()
        for (const row of rows) insert.run(tabId, row.seq, JSON.stringify(row.event), now)
      })
    },
    clear(tabId) {
      getDb().prepare('DELETE FROM chat_events WHERE tab_id = ?').run(tabId)
    }
  }
}

/** An in-memory store, for tests. */
export function memoryChatEventStore(): ChatEventStore & { rows: Map<string, StoredChatEvent[]> } {
  const rows = new Map<string, StoredChatEvent[]>()
  return {
    rows,
    load: (tabId) => [...(rows.get(tabId) ?? [])].map((r) => structuredClone(r)),
    append: (tabId, seq, event) => {
      const list = rows.get(tabId) ?? []
      list.push({ seq, event: structuredClone(event) })
      rows.set(tabId, list)
    },
    replace: (tabId, next) => rows.set(tabId, next.map((r) => structuredClone(r))),
    clear: (tabId) => void rows.delete(tabId)
  }
}
