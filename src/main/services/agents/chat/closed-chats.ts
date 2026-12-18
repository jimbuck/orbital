/**
 * Picking a conversation up again. Two sources, one list:
 *
 *  - Agent tabs the user closed. Closing a tab drops its row and with it the
 *    chat log (chat_events goes with its tab), so the close keeps a snapshot
 *    first: the tab's config, which names the session it resumes, and its log
 *    as it stood. Reopened, the tab looks as it did and the agent carries on
 *    in the same session.
 *  - Claude's own sessions for the worktree's folder that no tab holds: ones
 *    started with `claude` in a terminal, or closed before Orbital kept them.
 *    Their history is rebuilt from the transcript (best effort, as when a tab
 *    switches from the terminal to the chat).
 */
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResumableSession, TurnItem } from '@shared/chat'
import type { Tab, TabConfig, Worktree } from '@shared/types'
import { runtime, tables } from '../../../runtime'
import { logger } from '../../logger'
import { getSettings } from '../../settings'
import { agentProfileFor } from '../launch'
import { claudeProjectDirName } from '../claude'
import { emptyFold, foldEvent } from './session-service'
import { chatSession, defaultAgentView, loadHistory, restoreChatEvents, storedChatEvents } from './sessions'
import { isCommand, namingPrompts, titleFrom, titleFromTyped, transcriptMeta, typedMessages, type TranscriptMeta } from './session-titles'
import { requestSessionName, sessionName } from './session-names'
import type { StoredChatEvent } from './event-log'

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Claude sessions listed per profile, newest first. */
const MAX_CLAUDE_SESSIONS = 40
/** How much of a transcript is read for its title: the head (first prompt) and the tail (a /rename). */
const HEAD_BYTES = 128 * 1024
const TAIL_BYTES = 64 * 1024

/** The items a stored log folds to. */
export function foldLog(tabId: string, rows: StoredChatEvent[]): TurnItem[] {
  const state = emptyFold({ tabId } as Parameters<typeof emptyFold>[0])
  for (const row of rows) foldEvent(state, row.event)
  return state.items
}

/** The config a reopened tab starts from: what names the agent and the session, nothing one-shot. */
function keptConfig(config: TabConfig): TabConfig {
  const { agentPrompt: _prompt, delegation: _delegation, ...rest } = config
  return rest
}

/**
 * Keep an agent tab that is closing, to reopen. Synchronous, and called before
 * the tab's runtime is released (that clears its log). A tab that never got a
 * message and has no session is not worth keeping; nor is a delegated child,
 * whose work its parent already has.
 */
export function rememberClosedChat(tab: Tab): void {
  if (tab.type !== 'agent' || tab.config.delegation) return
  try {
    const rows = storedChatEvents(tab.id)
    const typed = typedMessages(foldLog(tab.id, rows))
    const sessionId = tab.config.agentSessionId && SESSION_ID_RE.test(tab.config.agentSessionId) ? tab.config.agentSessionId : null
    if (!typed.length && !sessionId) return
    tables.closedChats.add({
      id: tab.id,
      worktreeId: tab.worktreeId,
      sessionId,
      // '' when the chat log has nothing typed (a tab used in the terminal):
      // the listing reads a title from the transcript instead.
      title: tab.config.title?.trim() || tab.config.autoTitle || (typed.length ? titleFromTyped(typed) : ''),
      messages: typed.length,
      config: keptConfig(tab.config),
      events: JSON.stringify(rows),
      closedAt: Date.now()
    })
  } catch (err) {
    // Never in the way of the close itself.
    logger.warn('could not keep closed chat', { tab: tab.id, error: String(err) })
  }
}

/* ---- Claude's transcripts ------------------------------------------------- */

async function readMeta(path: string, size: number): Promise<TranscriptMeta | null> {
  const file = await open(path, 'r')
  try {
    const headLen = Math.min(size, HEAD_BYTES)
    const head = Buffer.alloc(headLen)
    await file.read(head, 0, headLen, 0)
    let tail = ''
    if (size > HEAD_BYTES) {
      const tailLen = Math.min(TAIL_BYTES, size - HEAD_BYTES)
      const buf = Buffer.alloc(tailLen)
      await file.read(buf, 0, tailLen, size - tailLen)
      tail = buf.toString('utf8')
    }
    return transcriptMeta(head.toString('utf8'), tail)
  } finally {
    await file.close()
  }
}

/** Session ids open in a tab anywhere: those are not "to resume". */
function openSessionIds(): Set<string> {
  const ids = new Set<string>()
  for (const w of tables.worktrees.list()) {
    for (const pane of w.panes) for (const t of pane.tabs) if (t.type === 'agent' && t.config.agentSessionId) ids.add(t.config.agentSessionId)
  }
  return ids
}

/** The worktree's Claude profiles, one per profile directory. */
function claudeProfiles(worktree: Worktree): { agentId: string; name: string; dir: string }[] {
  const out: { agentId: string; name: string; dir: string }[] = []
  const seen = new Set<string>()
  for (const agent of getSettings().agents) {
    if (agent.provider !== 'claude') continue
    const profile = agentProfileFor(worktree, { config: { agentId: agent.id } })
    if (!profile || profile.provider.id !== 'claude' || seen.has(profile.profileDir.toLowerCase())) continue
    seen.add(profile.profileDir.toLowerCase())
    out.push({ agentId: agent.id, name: agent.name, dir: join(profile.profileDir, 'projects', claudeProjectDirName(worktree.path)) })
  }
  return out
}

async function claudeSessions(worktree: Worktree, skip: Set<string>): Promise<ResumableSession[]> {
  const out: ResumableSession[] = []
  for (const profile of claudeProfiles(worktree)) {
    let names: string[]
    try {
      names = (await readdir(profile.dir)).filter((n) => n.endsWith('.jsonl') && SESSION_ID_RE.test(n.slice(0, -6)))
    } catch {
      continue // No sessions in this folder under this profile.
    }
    const files = (
      await Promise.all(
        names.map(async (name) => {
          const path = join(profile.dir, name)
          const s = await stat(path).catch(() => null)
          return s?.isFile() ? { id: name.slice(0, -6), path, at: s.mtimeMs, size: s.size } : null
        })
      )
    )
      .filter((f): f is NonNullable<typeof f> => !!f && !skip.has(f.id))
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_CLAUDE_SESSIONS)
    for (const f of files) {
      const meta = await readMeta(f.path, f.size).catch(() => null)
      if (!meta) continue
      const key = `claude:${profile.agentId}:${f.id}`
      requestSessionName({ id: f.id, key, agentId: profile.agentId, prompts: meta.prompts })
      out.push({
        key,
        source: 'claude',
        title: sessionName(f.id) ?? meta.title,
        at: Math.round(f.at),
        agentId: profile.agentId,
        agentName: profile.name,
        provider: 'claude',
        size: f.size,
        ...(meta.branch ? { branch: meta.branch } : {})
      })
    }
  }
  return out
}

/* ---- the list ------------------------------------------------------------- */

function agentOf(worktree: Worktree, config: TabConfig): { agentId: string; agentName: string; provider: string } {
  const profile = agentProfileFor(worktree, { config })
  return {
    agentId: profile?.agentConfig?.id ?? profile?.provider.id ?? 'claude',
    agentName: profile?.agentConfig?.name ?? profile?.provider.displayName ?? 'Agent',
    provider: profile?.provider.id ?? 'claude'
  }
}

/** Title and opening prompts for a closed chat kept without a title (used in the terminal): from its transcript. */
async function closedMeta(worktree: Worktree, chat: { sessionId: string | null; config: TabConfig }): Promise<TranscriptMeta | null> {
  if (!chat.sessionId) return null
  const profile = agentProfileFor(worktree, { config: chat.config })
  if (profile?.provider.id !== 'claude') return null
  const path = join(profile.profileDir, 'projects', claudeProjectDirName(worktree.path), `${chat.sessionId}.jsonl`)
  const s = await stat(path).catch(() => null)
  if (!s) return null
  return readMeta(path, s.size).catch(() => null)
}

/** The opening prompts of a closed chat's kept log. */
function loggedPrompts(chat: { id: string; events: string }): string[] {
  try {
    return namingPrompts(typedMessages(foldLog(chat.id, JSON.parse(chat.events) as StoredChatEvent[])))
  } catch {
    return []
  }
}

/** What this worktree can reopen: its closed chats, then Claude's other sessions, each newest first. */
export async function listResumableSessions(worktreeId: string): Promise<ResumableSession[]> {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return []
  const openIds = openSessionIds()
  const closed: ResumableSession[] = []
  const kept = new Set<string>()
  // Sessions are named by Claude: a chat on another agent is named under the first Claude profile.
  const namer = claudeProfiles(worktree)[0]?.agentId
  for (const chat of tables.closedChats.list(worktreeId)) {
    // Reopened some other way since (a tab holds the session again): not closed any more.
    if (chat.sessionId && openIds.has(chat.sessionId)) continue
    const key = `closed:${chat.id}`
    // Named under its session id where it has one, so it keeps its name whether listed closed or not.
    const nameId = chat.sessionId ?? key
    const named = sessionName(nameId)
    // Read the log or transcript only when there is something to name or to title.
    const meta = !named || !chat.title ? await closedMeta(worktree, chat) : null
    let prompts: string[] = []
    if (!named) {
      prompts = loggedPrompts(chat)
      if (!prompts.length) prompts = meta?.prompts ?? []
    }
    const fallback = chat.title && !isCommand(chat.title) ? chat.title : prompts[0] ? titleFrom(prompts[0]) : chat.title || meta?.title
    const title = named ?? fallback
    if (!title) continue
    const agent = agentOf(worktree, chat.config)
    const naming = agent.provider === 'claude' ? agent.agentId : namer
    if (naming) requestSessionName({ id: nameId, key, agentId: naming, prompts })
    if (chat.sessionId) kept.add(chat.sessionId)
    closed.push({
      key,
      source: 'closed',
      title,
      at: chat.closedAt,
      ...agent,
      messages: chat.messages
    })
  }
  const claude = await claudeSessions(worktree, new Set([...openIds, ...kept]))
  return [...closed, ...claude]
}

/* ---- reopening ------------------------------------------------------------ */

/** Turn a Claude transcript into the reopened tab's history, when it shows as a chat. */
async function seedFromTranscript(tab: Tab): Promise<void> {
  if (tab.config.view !== 'chat') return
  const items = await loadHistory(tab.id).catch(() => null)
  if (items?.length) chatSession(tab.id).reset(items)
}

/** Reopen a closed chat or a Claude session as an agent tab; resolves with the tab. */
export async function resumeSession(worktreeId: string, key: string, paneId: string | null): Promise<Tab> {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) throw new Error('That worktree is gone.')
  // Late import: tabs.ts imports this module.
  const { createTabInWorktree } = await import('../../../tabs')

  if (key.startsWith('closed:')) {
    const chat = tables.closedChats.get(key.slice('closed:'.length))
    if (!chat || chat.worktreeId !== worktreeId) throw new Error('That chat is no longer kept.')
    let rows: StoredChatEvent[] = []
    try {
      rows = JSON.parse(chat.events) as StoredChatEvent[]
    } catch {
      // Reopens without its old log; the session itself still resumes.
    }
    const config: TabConfig = { ...chat.config, view: chat.config.view ?? defaultAgentView(worktree, chat.config) }
    const tab = createTabInWorktree(worktreeId, paneId, 'agent', config, (t) => {
      if (rows.length) restoreChatEvents(t.id, rows)
    })
    tables.closedChats.remove(chat.id)
    runtime.broadcastState()
    if (!rows.length) await seedFromTranscript(tab)
    return tab
  }

  const m = /^claude:([^:]+):(.+)$/.exec(key)
  if (!m || !SESSION_ID_RE.test(m[2])) throw new Error('Not a session Orbital can resume.')
  const [, agentId, sessionId] = m
  // Already open somewhere in this worktree: show that tab rather than a second one on the same session.
  for (const pane of worktree.panes) {
    const open = pane.tabs.find((t) => t.type === 'agent' && t.config.agentSessionId === sessionId)
    if (open) {
      tables.tabs.setActive(pane.id, open.id)
      runtime.broadcastState()
      return open
    }
  }
  const base: TabConfig = { agentId, agentSessionId: sessionId }
  const tab = createTabInWorktree(worktreeId, paneId, 'agent', { ...base, view: defaultAgentView(worktree, base) })
  runtime.broadcastState()
  await seedFromTranscript(tab)
  return tab
}

/** Drop a closed chat from the list. */
export function forgetClosedChat(worktreeId: string, key: string): void {
  if (!key.startsWith('closed:')) throw new Error('Only chats Orbital closed can be removed from the list.')
  const chat = tables.closedChats.get(key.slice('closed:'.length))
  if (chat && chat.worktreeId === worktreeId) tables.closedChats.remove(chat.id)
}
