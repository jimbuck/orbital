import { IPC } from '@shared/contract'
import { forgetClosedChat, listResumableSessions, resumeSession } from '../services/agents/chat/closed-chats'
import { forkChat, rewindChat } from '../services/agents/chat/fork'
import {
  artifactTabContent,
  chatSession,
  openChatExternalFile,
  publishInstruction,
  resolveChatPaths,
  setAgentView
} from '../services/agents/chat/sessions'
import { searchMentions } from '../services/file-index'
import { completePath } from '../services/path-complete'
import { saveChatAttachment } from '../services/pasted-images'
import { tables } from '../runtime'
import { handle } from './handle'
import { wizardChatContext } from '../wizard-assist'

/** Matches the composer's `@` menu offers. */
const MENTION_LIMIT = 12

/**
 * The chat view of an agent tab: narrow, purpose-built calls only (never a
 * generic "run the agent with these options"). Events go out through
 * ChatSessionService's broadcast on IPC.evtChatEvent.
 */
export function register(): void {
  handle(IPC.chatSnapshot, (_e, tabId) => chatSession(tabId).snapshot())
  handle(IPC.chatSend, (_e, tabId, input) => {
    // In a wizard's own chat, where the wizard stands goes ahead of what the human typed.
    const tab = tables.tabs.get(tabId)
    const context = tab && input && !input.origin ? wizardChatContext(tab) : null
    return chatSession(tabId).send(context ? { ...input, preamble: [...(input.preamble ?? []), { origin: 'wizard-context', text: context }] } : input)
  })
  handle(IPC.listResumableSessions, (_e, worktreeId) => listResumableSessions(worktreeId))
  handle(IPC.resumeSession, (_e, worktreeId, key, paneId) => resumeSession(worktreeId, key, paneId ?? null))
  handle(IPC.forgetClosedChat, (_e, worktreeId, key) => forgetClosedChat(worktreeId, key))
  handle(IPC.chatInterrupt, (_e, tabId) => chatSession(tabId).interrupt())
  handle(IPC.chatMentionSearch, (_e, tabId, query) => {
    const worktreeId = tables.tabs.get(tabId)?.worktreeId
    return worktreeId ? searchMentions(worktreeId, String(query), MENTION_LIMIT) : []
  })
  handle(IPC.chatCompletePath, (_e, tabId, typed) => {
    const tab = tables.tabs.get(tabId)
    const worktree = tab ? tables.worktrees.get(tab.worktreeId) : undefined
    return worktree ? completePath(String(typed), worktree.path) : []
  })
  handle(IPC.chatStopLoop, (_e, tabId, loopId) => chatSession(tabId).stopLoop(String(loopId)))
  handle(IPC.chatSetQueued, (_e, tabId, queued) => chatSession(tabId).setHumanQueued(queued === true))
  handle(IPC.chatRespond, (_e, tabId, requestId, answer) => chatSession(tabId).respond(requestId, answer))
  handle(IPC.chatSetModel, (_e, tabId, model) => chatSession(tabId).setModel(model))
  handle(IPC.chatSetEffort, (_e, tabId, effort) => chatSession(tabId).setEffort(effort))
  handle(IPC.chatSetPermissionMode, (_e, tabId, mode) => chatSession(tabId).setPermissionMode(mode))
  handle(IPC.chatSetView, (_e, tabId, view, force) => setAgentView(tabId, view, force === true))
  handle(IPC.chatResolvePaths, (_e, tabId, paths) => resolveChatPaths(tabId, paths))
  handle(IPC.chatOpenExternalFile, (_e, tabId, path) => openChatExternalFile(tabId, path))
  handle(IPC.chatSaveAttachment, (_e, name, base64) => saveChatAttachment(String(name), String(base64)))
  handle(IPC.chatFork, (_e, tabId, itemId) => forkChat(tabId, String(itemId)))
  handle(IPC.chatRewind, (_e, tabId, itemId) => rewindChat(tabId, String(itemId)))
  handle(IPC.chatPublishArtifact, (_e, tabId, artifactId) =>
    chatSession(tabId).publishArtifact(artifactId, publishInstruction)
  )
  handle(IPC.artifactTabContent, (_e, tabId) => artifactTabContent(String(tabId)))
}
