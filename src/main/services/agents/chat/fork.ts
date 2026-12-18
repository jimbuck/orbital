/**
 * "Fork from here" and taking back a stopped message, for a chat tab: the
 * file and tab work around ./transcript-fork's cuts. Claude only: it is the
 * agent whose session Orbital can read and write as a file (see
 * ChatCapabilities.fork).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ChatImage, TurnItem } from '@shared/chat'
import type { Tab, TabConfig } from '@shared/types'
import { runtime, tables } from '../../../runtime'
import { logger } from '../../logger'
import { agentProfileFor } from '../launch'
import { claudeTranscriptPath } from '../claude'
import type { StoredChatEvent } from './event-log'
import { chatSession, restoreChatEvents } from './sessions'
import { forkPoint, forkTranscript, itemsBefore, itemsThrough, parseTranscript, rewindPoint, type TranscriptLine } from './transcript-fork'

interface Transcript {
  tab: Tab
  /** Where a session with a given id is written. */
  pathFor: (sessionId: string) => string
  /** The tab's session as it stands, or [] when it has none yet. */
  lines: TranscriptLine[]
}

/** The tab's Claude session, read whole. Throws for a tab whose agent can't be cut. */
async function transcriptOf(tabId: string): Promise<Transcript> {
  const tab = tables.tabs.get(tabId)
  const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
  if (!tab || tab.type !== 'agent' || !worktree) throw new Error('This tab is closed.')
  const profile = agentProfileFor(worktree, tab)
  if (profile?.provider.id !== 'claude') throw new Error('Only Claude conversations can be forked or rewound.')
  const pathFor = (id: string): string => claudeTranscriptPath(profile.profileDir, worktree.path, id)
  const sessionId = tab.config.agentSessionId
  let text = ''
  if (sessionId) {
    try {
      text = await readFile(pathFor(sessionId), 'utf8')
    } catch {
      // Not written yet: nothing reached the agent.
    }
  }
  return { tab, pathFor, lines: parseTranscript(text) }
}

/** Write a new session holding the conversation through entry `upTo`; resolves with its id. */
async function writeFork(t: Transcript, upTo: string): Promise<string> {
  const id = randomUUID()
  const path = t.pathFor(id)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, forkTranscript(t.lines, upTo, id), { encoding: 'utf8', flag: 'wx' })
  return id
}

function setSession(tabId: string, sessionId: string | undefined): void {
  const tab = tables.tabs.get(tabId)
  if (!tab) return
  const { agentSessionId: _old, ...rest } = tab.config
  tables.tabs.updateConfig(tabId, sessionId ? { ...rest, agentSessionId: sessionId } : rest)
}

/**
 * Open a new chat tab beside this one that carries on from the agent message
 * `itemId`: the conversation up to it, as a session of its own. The original
 * is left as it was. Resolves with the new tab's id.
 */
export async function forkChat(tabId: string, itemId: string): Promise<string> {
  const service = chatSession(tabId)
  const items = service.items()
  const at = items.findIndex((i) => i.id === itemId)
  const item = items[at]
  if (!item || item.kind !== 'assistant' || !item.final) throw new Error('Only a finished reply can be forked from.')
  const t = await transcriptOf(tabId)
  const upTo = forkPoint(t.lines, item)
  if (!upTo) throw new Error('Couldn’t find that reply in the agent’s transcript, so it can’t be forked from.')
  const sessionId = await writeFork(t, upTo)

  const session = service.snapshot().session
  const rows: StoredChatEvent[] = [
    // The model and mode it was on carry over (see withSessionChoices).
    { seq: 1, event: { t: 'session', info: { ...(session.model ? { model: session.model } : {}), ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}) } } },
    { seq: 2, event: { t: 'reset', items: itemsThrough(items, at) } }
  ]
  const { agentPrompt: _p, delegation: _d, agentSessionId: _s, title, ...kept } = t.tab.config
  const config: TabConfig = { ...kept, view: 'chat', agentSessionId: sessionId, ...(title ? { title: `${title} (fork)` } : {}) }
  // Late import: tabs.ts imports the chat sessions.
  const { createTabInWorktree } = await import('../../../tabs')
  const tab = createTabInWorktree(t.tab.worktreeId, t.tab.paneId, 'agent', config, (created) => restoreChatEvents(created.id, rows))
  runtime.broadcastState()
  logger.info('chat: forked', { from: tabId, to: tab.id, session: sessionId })
  return tab.id
}

/**
 * Take back the user message `itemId` and everything after it, from the chat
 * and from the agent's session: what Delete does to a stopped message, and
 * Edit before it puts the text back in the composer. Only the last message
 * the human sent, and only while nothing runs. Resolves with what it said.
 */
export async function rewindChat(tabId: string, itemId: string): Promise<{ text: string; images?: ChatImage[] }> {
  const service = chatSession(tabId)
  let taken: Extract<TurnItem, { kind: 'user' }> | undefined
  await service.rewind(async () => {
    const items = service.items()
    const at = items.findIndex((i) => i.id === itemId)
    const item = items[at]
    if (!item || item.kind !== 'user' || (item.origin && item.origin !== 'human')) throw new Error('Only a message you sent can be taken back.')
    if (items.slice(at + 1).some((i) => i.kind === 'user' && (!i.origin || i.origin === 'human'))) {
      throw new Error('Only the last message you sent can be taken back.')
    }
    const t = await transcriptOf(tabId)
    const cut = rewindPoint(t.lines, item)
    // undefined: the agent never got it, so its session already ends before it.
    if (cut === null) setSession(tabId, undefined)
    else if (cut !== undefined) setSession(tabId, await writeFork(t, cut))
    runtime.broadcastState()
    logger.info('chat: message taken back', { tab: tabId, found: cut !== undefined })
    taken = item
    return itemsBefore(items, at)
  })
  return { text: taken?.text ?? '', ...(taken?.images?.length ? { images: taken.images } : {}) }
}

/**
 * A copy of the conversation in `tabId`, as it stands, for a wizard's own
 * chat: a new session holding everything through its last finished reply (a
 * reply still streaming is left out), the original left as it was. Resolves
 * with the new session id, or null when there is nothing to carry over (a tab
 * that is gone, isn't Claude, or never got a reply).
 */
export async function forkConversation(tabId: string): Promise<string | null> {
  let t: Transcript
  try {
    t = await transcriptOf(tabId)
  } catch {
    return null
  }
  const items = chatSession(tabId).items()
  let upTo: string | undefined
  for (let i = items.length - 1; i >= 0 && !upTo; i--) {
    const item = items[i]
    if (item.kind === 'assistant' && item.final) upTo = forkPoint(t.lines, item)
  }
  // A terminal-view tab has no chat items: its last assistant entry instead.
  if (!upTo) {
    for (let i = t.lines.length - 1; i >= 0 && !upTo; i--) {
      const o = t.lines[i].obj
      if (o?.type === 'assistant' && typeof o.uuid === 'string') upTo = o.uuid
    }
  }
  if (!upTo) return null
  const id = await writeFork(t, upTo)
  logger.info('chat: conversation copied', { from: tabId, session: id })
  return id
}
