import { IPC } from '@shared/contract'
import {
  chatSession,
  checkChatPaths,
  publishInstruction,
  setAgentView
} from '../services/agents/chat/sessions'
import { handle } from './handle'

/**
 * The chat view of an agent tab: narrow, purpose-built calls only (never a
 * generic "run the agent with these options"). Events go out through
 * ChatSessionService's broadcast on IPC.evtChatEvent.
 */
export function register(): void {
  handle(IPC.chatSnapshot, (_e, tabId) => chatSession(tabId).snapshot())
  handle(IPC.chatSend, (_e, tabId, input) => chatSession(tabId).send(input))
  handle(IPC.chatInterrupt, (_e, tabId) => chatSession(tabId).interrupt())
  handle(IPC.chatRespond, (_e, tabId, requestId, answer) => chatSession(tabId).respond(requestId, answer))
  handle(IPC.chatSetModel, (_e, tabId, model) => chatSession(tabId).setModel(model))
  handle(IPC.chatSetPermissionMode, (_e, tabId, mode) => chatSession(tabId).setPermissionMode(mode))
  handle(IPC.chatSetView, (_e, tabId, view, force) => setAgentView(tabId, view, force === true))
  handle(IPC.chatCheckPaths, (_e, tabId, paths) => checkChatPaths(tabId, paths))
  handle(IPC.chatPublishArtifact, (_e, tabId, artifactId) =>
    chatSession(tabId).publishArtifact(artifactId, publishInstruction)
  )
}
