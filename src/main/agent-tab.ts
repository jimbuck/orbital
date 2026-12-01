import { findAgentConfig, resolveAgentRef, type TabConfig } from '@shared/types'
import type { AgentStart } from '@shared/agent-start'
import { tables } from './runtime'
import { getSettings } from './services/settings'
import { getProvider } from './services/agents/provider'

/**
 * Turn "start an agent here" into the agent tab's config, or throw saying why
 * it can't be done. Throwing BEFORE anything is created is the point: a
 * Worktree started with an agent checks the agent first, so a typo in the
 * profile doesn't leave a new checkout behind with nothing running in it.
 *
 * `repoId` is the repo whose default agent runs when no profile is named.
 */
export function agentTabConfig(repoId: string | null, start: AgentStart = {}): TabConfig {
  const agents = getSettings().agents
  const ref = start.agent?.trim()
  let agentId: string | undefined
  if (ref) {
    // A profile's id, its name as typed in Settings, or a provider id.
    const agent = findAgentConfig(agents, ref) ?? agents.find((a) => a.name.toLowerCase() === ref.toLowerCase())
    if (!agent) {
      throw new Error(`no agent '${ref}' is configured (try: ${agents.map((a) => a.name).join(', ')})`)
    }
    agentId = agent.id
  }
  const prompt = start.prompt?.trim() ?? ''
  if (prompt) {
    const repo = repoId ? tables.repos.get(repoId) : undefined
    const provider = getProvider(resolveAgentRef(agents, agentId, undefined, repo?.defaultAgentId ?? 'claude')?.provider)
    if (!provider.acceptsPrompt) {
      throw new Error(`${provider.displayName} cannot be started with a prompt; open it without one`)
    }
  }
  const config: TabConfig = {}
  if (agentId) config.agentId = agentId
  if (prompt) config.agentPrompt = prompt
  return config
}
