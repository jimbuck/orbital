import { IPC } from '@shared/contract'
import type { WizardStatePatch } from '@shared/wizard'
import { runtime, tables } from '../runtime'
import { wizards } from '../services/wizards'
import { chatSession } from '../services/agents/chat/sessions'
import { showWizardTab } from '../wizard-tabs'
import { openWizardEmbed, wizardTerminalText } from '../wizard-assist'
import { handle } from './handle'

/** Wizard tabs (shared/wizard.ts). The renderer names a wizard by id; main owns everything it writes. */
export function register(): void {
  wizards().onChange((id) => runtime.send(IPC.evtWizardChanged, id))
  handle(IPC.wizardList, (_e, worktreeId) =>
    wizards()
      .list(String(worktreeId))
      .map((w) => ({
        id: w.id,
        title: w.definition.title,
        done: w.definition.steps.filter((s) => w.state.steps[s.id]?.doneAt || w.state.steps[s.id]?.skipped).length,
        total: w.definition.steps.length,
        finished: !!w.state.finishedAt,
        updatedAt: w.state.updatedAt
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  )
  handle(IPC.wizardOpen, (_e, worktreeId, paneId, id) => {
    const w = wizards().get(String(id))
    if (!w || w.worktreeId !== worktreeId) throw new Error('That wizard no longer exists.')
    return showWizardTab(w.worktreeId, paneId ? String(paneId) : null, w.id, w.definition.title)
  })
  handle(IPC.wizardView, (_e, id) => wizards().view(String(id)))
  handle(IPC.wizardPatch, (_e, id, patch) => wizards().patch(String(id), (patch ?? {}) as WizardStatePatch))
  handle(IPC.wizardComplete, (_e, id, stepId, inputs) =>
    wizards().complete(String(id), String(stepId), inputs && typeof inputs === 'object' ? inputs : {})
  )
  handle(IPC.wizardSkip, (_e, id, stepId) => wizards().skip(String(id), String(stepId)))
  handle(IPC.wizardEmbed, (_e, wizardTabId, role) => {
    if (role !== 'chat' && role !== 'terminal') throw new Error(`Unknown wizard panel: ${String(role)}`)
    return openWizardEmbed(String(wizardTabId), role)
  })
  handle(IPC.wizardRunCommand, async (_e, wizardTabId, command) => {
    const text = String(command ?? '').replace(/[\r\n]+$/, '')
    if (!text.trim()) throw new Error('There is no command to run.')
    const terminalId = await openWizardEmbed(String(wizardTabId), 'terminal')
    // Each line as typed: PowerShell and bash both take \r as Enter.
    runtime.terminals.sendInput(terminalId, `${text.replace(/\r?\n/g, '\r')}\r`)
    return terminalId
  })
  handle(IPC.wizardTerminalText, (_e, wizardTabId, lines) => {
    const host = tables.tabs.get(String(wizardTabId))
    if (host?.type !== 'wizard' || !host.config.wizardId) return null
    return wizardTerminalText(host.worktreeId, host.config.wizardId, typeof lines === 'number' ? lines : undefined)
  })
  handle(IPC.wizardTellAgent, async (_e, id) => {
    const w = wizards().get(String(id))
    if (!w) throw new Error('That wizard no longer exists.')
    const tab = w.chatTabId ? tables.tabs.get(w.chatTabId) : undefined
    if (!tab || tab.type !== 'agent' || tab.config.view !== 'chat') {
      throw new Error('The conversation that opened this wizard is closed.')
    }
    const text = [
      w.state.finishedAt ? `I finished the wizard "${w.definition.title}".` : `Here is where I am with the wizard "${w.definition.title}".`,
      '',
      wizards().status(w.id)
    ].join('\n')
    await chatSession(tab.id).send({ text })
    tables.tabs.setActive(tab.paneId, tab.id)
    runtime.broadcastState()
  })
}
