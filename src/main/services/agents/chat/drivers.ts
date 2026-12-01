/**
 * Which chat driver runs a provider's sessions. The UI never asks this: it
 * reads the driver's capabilities. Main asks it to decide whether an agent tab
 * can be shown as a chat at all.
 */
import { app } from 'electron'
import type { AgentDriver, DriverFactory } from './driver'
import { ClaudeSdkDriver } from './claude-sdk-driver'
import { CodexAppServerDriver } from './codex-app-server'
import { ACP_AGENT_COMMANDS, AcpDriver } from './acp'

export const createDriver: DriverFactory = (provider: string): AgentDriver | null => {
  if (provider === 'claude') return new ClaudeSdkDriver()
  const clientVersion = app.getVersion()
  if (provider === 'codex') return new CodexAppServerDriver({ clientVersion })
  const acp = ACP_AGENT_COMMANDS[provider]
  return acp ? new AcpDriver(acp, { clientVersion }) : null
}

/** Whether a provider has a chat driver. */
export function hasChatDriver(provider: string): boolean {
  return provider === 'claude' || provider === 'codex' || provider in ACP_AGENT_COMMANDS
}
