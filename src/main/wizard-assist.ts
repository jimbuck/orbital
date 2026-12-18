import type { Tab, TabConfig, TabEmbed } from '@shared/types'
import type { Wizard, WizardStep } from '@shared/wizard'
import { runtime, tables } from './runtime'
import { wizards } from './services/wizards'
import { forkConversation } from './services/agents/chat/fork'
import { logger } from './services/logger'

/**
 * A wizard's own chat and terminal, shown inside its tab (TabConfig.embed).
 *
 * The chat is a copy of the conversation that opened the wizard, so it knows
 * why each step is there, while that conversation is left as it was. Each
 * message the human sends it carries where the wizard stands, and it can read
 * (never type into) the wizard's terminal. Its session is kept on the wizard,
 * so closing and reopening the wizard tab picks the chat back up.
 */

/** How much of the terminal the agent reads by default, and at most. */
const TERMINAL_LINES = 120
const TERMINAL_LINES_MAX = 1000

/** The tabs embedded in a wizard's tab, wherever in its Worktree that is. */
export function wizardEmbeds(worktreeId: string, wizardId: string): Tab[] {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) return []
  return worktree.panes.flatMap((p) => (p.embedded ?? []).filter((t) => t.config.embed?.wizardId === wizardId))
}

function embedOf(worktreeId: string, wizardId: string, role: TabEmbed['role']): Tab | undefined {
  return wizardEmbeds(worktreeId, wizardId).find((t) => t.config.embed?.role === role)
}

/**
 * The wizard tab's chat or terminal, made on first use; resolves with its tab
 * id. A new chat resumes the wizard's saved chat session, else copies the
 * conversation that opened the wizard, else starts fresh.
 */
export async function openWizardEmbed(wizardTabId: string, role: TabEmbed['role']): Promise<string> {
  const host = tables.tabs.get(wizardTabId)
  const wizardId = host?.type === 'wizard' ? host.config.wizardId : undefined
  const w = wizardId ? wizards().get(wizardId) : null
  if (!host || !w) throw new Error('That wizard no longer exists.')
  const open = embedOf(host.worktreeId, w.id, role)
  if (open) return open.id
  const worktree = tables.worktrees.get(host.worktreeId)
  if (!worktree) throw new Error('The worktree no longer exists.')
  const embed: TabEmbed = { wizardId: w.id, role }
  // Late import: tabs.ts reaches the chat sessions, which import the wizard tools.
  const { createTabInWorktree } = await import('./tabs')

  if (role === 'terminal') {
    const tab = createTabInWorktree(worktree.id, host.paneId, 'terminal', { cwd: worktree.path, embed, title: 'Wizard terminal' })
    runtime.broadcastState()
    return tab.id
  }

  const origin = w.chatTabId ? tables.tabs.get(w.chatTabId) : undefined
  let sessionId = w.assistSessionId
  if (!sessionId && origin?.type === 'agent') {
    sessionId = (await forkConversation(origin.id).catch((err: unknown) => {
      logger.warn('wizard: could not copy the opening conversation', { wizard: w.id, error: String(err) })
      return null
    })) ?? undefined
  }
  // The copy took a moment: another call may have made the chat meanwhile.
  const raced = embedOf(host.worktreeId, w.id, role)
  if (raced) return raced.id
  const config: TabConfig = {
    view: 'chat',
    embed,
    title: `${w.definition.title}: help`,
    ...(origin?.config.agentId ? { agentId: origin.config.agentId } : {}),
    ...(sessionId ? { agentSessionId: sessionId } : {})
  }
  const tab = createTabInWorktree(worktree.id, host.paneId, 'agent', config)
  if (sessionId) wizards().setAssistSession(w.id, sessionId)
  runtime.broadcastState()
  logger.info('wizard: chat opened', { wizard: w.id, tab: tab.id, copied: !!sessionId && sessionId !== w.assistSessionId })
  return tab.id
}

/** Keep the wizard's record of its chat's session current (a /clear starts a new one). */
export function noteWizardChatSession(tab: Pick<Tab, 'config'>, sessionId: string | undefined): void {
  const embed = tab.config.embed
  if (embed?.role === 'chat' && sessionId) wizards().setAssistSession(embed.wizardId, sessionId)
}

/** The wizard's terminal output, as plain text. */
export function wizardTerminalText(worktreeId: string, wizardId: string, lines = TERMINAL_LINES): string | null {
  const tab = embedOf(worktreeId, wizardId, 'terminal')
  if (!tab) return null
  return runtime.terminals.text(tab.id, Math.min(Math.max(1, Math.floor(lines)), TERMINAL_LINES_MAX))
}

/** One step, written out for the agent: what it asks and what the human has ticked. */
function stepText(w: Wizard, step: WizardStep, index: number): string {
  const st = w.state.steps[step.id]
  const lines = [`Step ${index + 1} of ${w.definition.steps.length}: ${step.title} (${step.id})`]
  if (st?.doneAt) lines.push('Status: done')
  else if (st?.skipped) lines.push('Status: skipped')
  if (step.body) lines.push('', step.body.trim())
  for (const c of step.commands ?? []) lines.push(`Command${c.label ? ` (${c.label})` : ''}: ${c.command}`)
  for (const l of step.links ?? []) lines.push(`Link: ${l.label} ${l.url}`)
  for (const [i, item] of (step.checklist ?? []).entries()) lines.push(`[${st?.checked?.includes(i) ? 'x' : ' '}] ${item}`)
  if (step.confirm) lines.push(`Confirmation (${st?.confirmed ? 'given' : 'not given'}): ${step.confirm}`)
  if (st?.notes) lines.push(`Their notes: ${st.notes}`)
  return lines.join('\n')
}

/**
 * Where the wizard stands, sent ahead of each message the human types in the
 * wizard's chat (hidden from them in the chat). Null for any other tab.
 */
export function wizardChatContext(tab: Pick<Tab, 'config'>): string | null {
  const embed = tab.config.embed
  if (embed?.role !== 'chat') return null
  const w = wizards().get(embed.wizardId)
  if (!w) return null
  const { steps } = w.definition
  const current = w.state.current
  const where =
    current < 0
      ? 'They are on the opening page.'
      : current >= steps.length
        ? 'They are on the summary page.'
        : stepText(w, steps[current], current)
  return [
    `[Wizard context, sent by Orbital with the user's message. Wizard "${w.definition.title}" (id ${w.id}).]`,
    '',
    where,
    '',
    'Progress:',
    wizards().status(w.id)
  ].join('\n')
}

/** Appended to the system prompt of a wizard's chat. */
export function wizardChatGuidance(tab: Pick<Tab, 'config'>): string | null {
  const embed = tab.config.embed
  if (embed?.role !== 'chat') return null
  const w = wizards().get(embed.wizardId)
  const title = w ? `"${w.definition.title}" (id ${w.id})` : `id ${embed.wizardId}`
  return [
    `# This chat sits inside the wizard ${title}`,
    '',
    'The user opened this chat from the wizard while working through its steps. When the conversation above came before this note, it is a copy of the one that wrote the wizard: that one carries on separately and does not see this chat.',
    '',
    '- Each message from the user starts with a "[Wizard context …]" block Orbital adds: the step on screen, what they have ticked, and overall progress. Use it rather than asking where they are.',
    '- The wizard has its own terminal, which only the user types into. When they say a command failed, read it with wizard_terminal before asking them to paste anything.',
    '- When a step is wrong or missing something (a command, a flag, a prerequisite), fix it with edit_wizard_step so the wizard is right for the rest of the way, and say what you changed.',
    "- The steps are ones only the user can do. Help them do them; don't take them over. You may still investigate with your own tools (read files, run read-only checks)."
  ].join('\n')
}

/** Change one step of a wizard: the fields given replace the step's own; progress on it is kept. */
export function editWizardStep(wizardId: string, stepId: string, patch: Partial<Omit<WizardStep, 'id'>>): Wizard {
  const w = wizards().get(wizardId)
  if (!w) throw new Error(`No wizard ${wizardId}.`)
  const at = w.definition.steps.findIndex((s) => s.id === stepId)
  if (at < 0) throw new Error(`Wizard ${wizardId} has no step ${stepId}. Its steps: ${w.definition.steps.map((s) => s.id).join(', ')}.`)
  const steps = w.definition.steps.map((s, i) => (i === at ? { ...s, ...patch, id: stepId } : s))
  const revised = wizards().revise(wizardId, { ...w.definition, steps })
  if (!revised.ok) throw new Error(revised.error)
  return revised.value
}
