import type { WizardDefinition } from '@shared/wizard'
import { runtime, tables } from './runtime'
import { wizards } from './services/wizards'
import { editWizardStep, wizardTerminalText } from './wizard-assist'

/**
 * Wizard tabs: the agent's `open_wizard` and `wizard_status` tools, bound to
 * the chat tab that calls them, and the `wizard` tab each wizard shows in.
 * One tab per wizard in a Worktree: opening one that is already open brings
 * its tab forward.
 */

/** Show a wizard in a tab of its own, in `paneId` (the calling chat's pane), and make it the active tab. */
export async function showWizardTab(worktreeId: string, paneId: string | null, wizardId: string, title: string): Promise<void> {
  const worktree = tables.worktrees.get(worktreeId)
  if (!worktree) throw new Error('The worktree no longer exists.')
  for (const pane of worktree.panes) {
    const open = pane.tabs.find((t) => t.type === 'wizard' && t.config.wizardId === wizardId)
    if (open) {
      tables.tabs.setActive(open.paneId, open.id)
      runtime.broadcastState()
      return
    }
  }
  // Late import: tabs.ts reaches the chat sessions, which import this module.
  const { createTabInWorktree } = await import('./tabs')
  const tab = createTabInWorktree(worktreeId, paneId, 'wizard', { wizardId, title })
  tables.tabs.setActive(tab.paneId, tab.id)
  runtime.broadcastState()
}

export interface OpenWizardArgs extends Partial<WizardDefinition> {
  /** Reopen (and, with steps, revise) a wizard this worktree already has. */
  id?: string
}

/** What the MCP wizard tools do for one chat tab. Each returns the reply text or throws. */
export interface WizardTools {
  open(args: OpenWizardArgs): Promise<string>
  status(args: { id?: string }): string
  /** A wizard's own chat only: read the wizard's terminal. */
  terminal?(args: { lines?: number }): string
  /** A wizard's own chat only: change one of the wizard's steps. */
  editStep?(args: Record<string, unknown> & { stepId: string }): string
}

export function wizardToolsFor(chatTabId: string): WizardTools {
  const place = (): { worktreeId: string; paneId: string } => {
    const tab = tables.tabs.get(chatTabId)
    if (!tab) throw new Error('This chat tab is gone.')
    return { worktreeId: tab.worktreeId, paneId: tab.paneId }
  }
  const owned = (id: string, worktreeId: string) => {
    const w = wizards().get(id)
    if (!w || w.worktreeId !== worktreeId) throw new Error(`No wizard ${id} in this worktree. Call wizard_status with no id to list them.`)
    return w
  }

  // A wizard's own chat also reads its terminal and edits its steps.
  const embed = tables.tabs.get(chatTabId)?.config.embed
  const own = embed?.role === 'chat' ? embed.wizardId : undefined

  return {
    ...(own
      ? {
          terminal({ lines }: { lines?: number }): string {
            const { worktreeId } = place()
            const text = wizardTerminalText(worktreeId, own, lines)
            if (text === null) return "The wizard's terminal isn't open. The user opens it from the wizard tab."
            return text.trim() ? text : 'The terminal is empty.'
          },
          editStep({ stepId, ...patch }: Record<string, unknown> & { stepId: string }): string {
            const w = editWizardStep(own, String(stepId), patch)
            return `Updated step ${stepId} of "${w.definition.title}". The user sees the change now.`
          }
        }
      : {}),
    async open(args) {
      const { worktreeId, paneId } = place()
      const { id, ...definition } = args
      const hasDefinition = !!definition.steps
      let wizard
      if (id) {
        owned(id, worktreeId)
        if (hasDefinition) {
          const revised = wizards().revise(id, definition as WizardDefinition)
          if (!revised.ok) throw new Error(revised.error)
          wizard = revised.value
        } else {
          wizard = owned(id, worktreeId)
        }
      } else {
        const created = wizards().create(definition as WizardDefinition, worktreeId, chatTabId)
        if (!created.ok) throw new Error(created.error)
        wizard = created.value
      }
      await showWizardTab(worktreeId, paneId, wizard.id, wizard.definition.title)
      const verb = !id ? 'Opened' : hasDefinition ? 'Revised and reopened' : 'Reopened'
      return [
        `${verb} the wizard "${wizard.definition.title}" (id ${wizard.id}) in a tab for the user.`,
        'They work through it at their own pace, across restarts. Check on it with wizard_status; pass this id to open_wizard to reopen or revise it (progress on steps whose id is unchanged is kept).'
      ].join(' ')
    },

    status({ id }) {
      const { worktreeId } = place()
      if (id) return wizards().status(owned(id, worktreeId).id)
      const all = wizards().list(worktreeId)
      if (all.length === 0) return 'This worktree has no wizards.'
      return all
        .map((w) => {
          const total = w.definition.steps.length
          const done = w.definition.steps.filter((s) => w.state.steps[s.id]?.doneAt || w.state.steps[s.id]?.skipped).length
          return `${w.id}: ${w.definition.title} (${w.state.finishedAt ? 'finished' : `${done}/${total} steps`})`
        })
        .join('\n')
    }
  }
}
