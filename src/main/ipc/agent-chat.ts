import { ipcMain } from 'electron'
import { IPC } from '@shared/contract'
import { apiKeyStatus, setApiKey } from '../services/agents/chat/api-keys'
import { checkAgentSetup, invalidateAgentSetup, onAgentSetupChanged } from '../services/agents/chat/setup'
import { onSessionNamed } from '../services/agents/chat/session-names'
import { logger } from '../services/logger'
import { runtime } from '../runtime'
import { handle } from './handle'

/** Chat view setup: per-profile readiness and the optional Console API key. */
export function register(): void {
  onAgentSetupChanged((status) => runtime.send(IPC.evtAgentSetupStatus, status))
  onSessionNamed((named) => runtime.send(IPC.evtSessionNamed, named))
  // A refresh is the full check, real call included; without one the cached
  // result (or a first full run) answers.
  handle(IPC.agentSetupCheck, (_e, agentId, refresh) => checkAgentSetup(agentId, { refresh: !!refresh, deep: true }))
  handle(IPC.agentApiKeyStatus, (_e, agentId) => apiKeyStatus(agentId))

  // Registered on ipcMain directly, not through handle(): that wrapper logs
  // every invoke's arguments when debug logging is on, and this one carries
  // the key itself.
  ipcMain.handle(IPC.agentSetApiKey, (_e, agentId: string, key: string | null) => {
    try {
      const status = setApiKey(agentId, key)
      // The key decides billing and auth, so the cached readiness is stale.
      invalidateAgentSetup(agentId)
      return status
    } catch (err) {
      logger.error(`ipc ${IPC.agentSetApiKey} failed`, {
        agentId,
        message: err instanceof Error ? err.message : String(err)
      })
      throw err
    }
  })
}
