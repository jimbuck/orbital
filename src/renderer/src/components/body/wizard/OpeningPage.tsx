import type { JSX } from 'react'
import type { WizardStep, WizardView } from '@shared/wizard'
import { ChatMarkdown } from '../chat/ChatMarkdown'
import { BTN_PRIMARY, BTN_QUIET, FOCUS } from '../chat/ui'
import { EnvWarning, PAGE_X, StepMarker, statusWord } from './parts'
import { failedWrites, firstOpen, formatWhen, hasProgress, progressOf, stepStatus } from './wizardModel'

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a step will ask of you, in a line: so the list reads as a plan, not just titles. */
function asks(step: WizardStep): string {
  const parts: string[] = []
  if (step.links?.length) parts.push(plural(step.links.length, 'page to open', 'pages to open'))
  if (step.commands?.length) parts.push(plural(step.commands.length, 'command'))
  if (step.checklist?.length) parts.push(plural(step.checklist.length, 'check'))
  if (step.fields?.length) parts.push(plural(step.fields.length, 'value to enter', 'values to enter'))
  if (step.confirm) parts.push('1 confirmation')
  return parts.join(', ')
}

/** Where the wizard's values end up, as the end of a sentence; '' when it saves nothing. */
function destinations(view: WizardView): string {
  const fields = view.definition.steps.flatMap((s) => s.fields ?? [])
  const parts: string[] = []
  if (fields.some((f) => f.env)) parts.push(view.envFile)
  if (fields.some((f) => f.githubSecret)) parts.push('GitHub secrets')
  if (fields.some((f) => f.githubVariable)) parts.push('GitHub variables')
  if (parts.length === 0) return ''
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/**
 * The opening page: what the wizard sets up, the steps it will take you
 * through, and one way in. Coming back to a wizard already under way, that way
 * in is the step you had got to.
 */
export function OpeningPage({ tabId, view, onGo }: { tabId: string; view: WizardView; onGo(index: number): void }): JSX.Element {
  const { steps } = view.definition
  const total = steps.length
  const progress = progressOf(view)
  const started = hasProgress(view)
  const next = firstOpen(view)
  const saves = destinations(view)
  const writesEnv = steps.some((s) => (s.fields ?? []).some((f) => f.env))

  let label: string
  let target: number
  let aside: string
  if (next < total) {
    label = started ? 'Continue where you left off' : 'Start'
    target = next
    aside = started
      ? `${progress.done} of ${total} done. Next is step ${next + 1}: ${steps[next].title}`
      : 'You can leave at any point: your progress is kept.'
  } else if (view.state.finishedAt) {
    label = 'View the summary'
    target = total
    aside = `Finished ${formatWhen(view.state.finishedAt)}`
  } else {
    // Reopened after finishing: every step still has its mark, so the way in is the top.
    label = 'Go through the steps again'
    target = 0
    aside = 'Every step is marked done or skipped. What you entered is kept.'
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${PAGE_X} pb-7 pt-6 @[560px]:pt-9`}>
          <h1 tabIndex={-1} className="allow-select m-0 text-balance text-[22px] font-semibold leading-[1.2] tracking-[-0.015em] text-text outline-none">
            {view.definition.title}
          </h1>
          <p className="m-0 mt-1.5 text-[12px] leading-[1.5] text-muted">
            {plural(total, 'step')}
            {saves ? `. What you enter is saved to ${saves}.` : '.'}
          </p>

          {view.definition.summary && (
            <div className="mt-4">
              <ChatMarkdown markdown={view.definition.summary} tabId={tabId} />
            </div>
          )}

          {writesEnv && view.envIgnored === false && <EnvWarning envFile={view.envFile} className="mt-4" />}

          <ol aria-label="Steps" className="m-0 mt-5 list-none divide-y divide-line rounded-card border border-line-2 bg-panel p-0">
            {steps.map((step, i) => {
              const status = stepStatus(view, step)
              const failed = status === 'done' && failedWrites(view, step).length > 0
              const what = asks(step)
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    onClick={() => onGo(i)}
                    className={`flex w-full items-start gap-3 px-3.5 py-2.5 text-left [li:first-child>&]:rounded-t-card [li:last-child>&]:rounded-b-card hover:bg-hover ${FOCUS}`}
                  >
                    <StepMarker number={i + 1} status={status} current={i === next} failed={failed} />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[12.5px] font-medium leading-[18px] ${status === 'todo' ? 'text-text' : 'text-text-3'}`}>
                        <span className="sr-only">Step {i + 1}: </span>
                        {step.title}
                      </span>
                      {what && <span className="block text-[11.5px] leading-[1.45] text-muted">{what}</span>}
                    </span>
                    {(status !== 'todo' || failed) && (
                      <span
                        className={`flex-none text-[11px] font-medium leading-[18px] ${
                          failed ? 'text-amber-2' : status === 'done' ? 'text-green-2' : 'text-dim'
                        }`}
                      >
                        {failed ? 'Not all saved' : status === 'done' ? 'Done' : 'Skipped'}
                        <span className="sr-only"> ({statusWord(status, failed)})</span>
                      </span>
                    )}
                  </button>
                </li>
              )
            })}
          </ol>
        </div>
      </div>

      <footer className="flex-none border-t border-line bg-pane">
        <div className={`${PAGE_X} flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5`}>
          <span className="order-first min-w-0 basis-full text-[11.5px] leading-[1.4] text-muted @[620px]:order-none @[620px]:flex-1 @[620px]:basis-auto">
            {aside}
          </span>
          {next >= total && !view.state.finishedAt && (
            <button type="button" onClick={() => onGo(total)} className={BTN_QUIET}>
              View the summary
            </button>
          )}
          <button type="button" onClick={() => onGo(target)} className={`${BTN_PRIMARY} ml-auto @[620px]:ml-0`}>
            {label}
          </button>
        </div>
      </footer>
    </div>
  )
}
