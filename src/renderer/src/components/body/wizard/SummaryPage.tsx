import { useId, useState, type JSX } from 'react'
import { Check, Circle, CircleCheck, KeyRound, Send, SkipForward, TriangleAlert, Variable } from 'lucide-react'
import type { WizardView } from '@shared/wizard'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import { BTN_PRIMARY, BTN_QUIET, FOCUS } from '../chat/ui'
import { EnvWarning, PAGE_X } from './parts'
import { formatWhen, kindLabel, progressOf, stillToDo, written, type TodoItem, type WrittenValue } from './wizardModel'

const H2 = 'm-0 text-[12.5px] font-semibold text-text'

function todoText(item: TodoItem, envFile: string): { title: string; detail: string } {
  if (item.kind === 'failed' && item.write) {
    return {
      title: `${item.write.name} was not saved to ${kindLabel(item.write.kind, envFile)}`,
      detail: item.write.error ?? 'It could not be saved.'
    }
  }
  return {
    title: `Step ${item.stepIndex + 1}: ${item.stepTitle}`,
    detail: item.kind === 'skipped' ? 'Skipped' : 'Not done yet'
  }
}

/** Names set on GitHub, as a row of chips. */
function Names({ values, icon }: { values: WrittenValue[]; icon: JSX.Element }): JSX.Element {
  return (
    <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
      {values.map((v) => (
        <li key={v.name} className="allow-select inline-flex min-w-0 items-center gap-1.5 rounded-chip bg-hover px-2 py-1 font-mono text-[11px] text-text-2">
          <span aria-hidden className="flex-none text-muted">
            {icon}
          </span>
          <span className="min-w-0 break-all">{v.name}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The closing page: how it went, what was saved where, and everything that
 * still has to be done by hand, each with the way back to its step. It can be
 * opened at any point, as a report so far.
 */
export function SummaryPage({
  wizardId,
  view,
  onGo,
  onReopen
}: {
  wizardId: string
  view: WizardView
  onGo(index: number): void
  onReopen(): void
}): JSX.Element {
  const total = view.definition.steps.length
  const progress = progressOf(view)
  const todo = stillToDo(view)
  const env = written(view, 'env')
  const secrets = written(view, 'github-secret')
  const variables = written(view, 'github-variable')
  const ids = useId()
  const [telling, setTelling] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [tellError, setTellError] = useState<string | null>(null)

  const heading =
    todo.length === 0
      ? 'Everything is done'
      : progress.open === 0
        ? `Finished, with ${todo.length === 1 ? 'one thing' : `${todo.length} things`} still to do by hand`
        : `${progress.open} of ${total} ${total === 1 ? 'step' : 'steps'} still to go`

  const tellAgent = (): void => {
    if (telling === 'sending') return
    setTelling('sending')
    setTellError(null)
    window.orbital.wizardTellAgent(wizardId).then(
      () => setTelling('sent'),
      (err: unknown) => {
        setTelling('idle')
        setTellError(cleanIpcError(err) || 'The agent could not be told.')
      }
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${PAGE_X} pb-7 pt-5 @[560px]:pt-7`}>
          <p className="m-0 text-[11.5px] text-muted">
            Summary{view.state.finishedAt ? `, finished ${formatWhen(view.state.finishedAt)}` : ''}
          </p>
          <h1 tabIndex={-1} className="m-0 mt-1 text-balance text-[19px] font-semibold leading-[1.25] tracking-[-0.01em] text-text outline-none">
            {heading}
          </h1>
          <ul aria-label="Steps by status" className="m-0 mt-2.5 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-[12px] text-text-3">
            <li className="flex items-center gap-1.5">
              <Check size={12} strokeWidth={2.5} aria-hidden className="text-green" />
              {progress.done} done
            </li>
            <li className="flex items-center gap-1.5">
              <SkipForward size={11} strokeWidth={2} aria-hidden className="text-faint" />
              {progress.skipped} skipped
            </li>
            <li className="flex items-center gap-1.5">
              <Circle size={10} strokeWidth={2} aria-hidden className="text-faint" />
              {progress.open} to do
            </li>
          </ul>

          <section aria-labelledby={`${ids}-todo`} className="mt-6">
            <h2 id={`${ids}-todo`} className={H2}>
              Still to do
            </h2>
            {todo.length === 0 ? (
              <p className="m-0 mt-2 flex items-center gap-2 text-[12.5px] text-text-2">
                <CircleCheck size={14} strokeWidth={1.75} aria-hidden className="flex-none text-green" />
                Nothing is left to do by hand.
              </p>
            ) : (
              <ul className="m-0 mt-2 list-none divide-y divide-line rounded-card border border-line-2 bg-panel p-0">
                {todo.map((item) => {
                  const { title, detail } = todoText(item, view.envFile)
                  const failed = item.kind === 'failed'
                  return (
                    <li key={item.key} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 px-3.5 py-2.5">
                      <span aria-hidden className={`mt-[3px] flex-none ${failed ? 'text-red' : 'text-faint'}`}>
                        {failed ? (
                          <TriangleAlert size={13} strokeWidth={1.75} />
                        ) : item.kind === 'skipped' ? (
                          <SkipForward size={12} strokeWidth={2} />
                        ) : (
                          <Circle size={11} strokeWidth={2} />
                        )}
                      </span>
                      <span className="allow-select min-w-0 flex-1 basis-[220px]">
                        <span className="block break-words text-[12.5px] font-medium leading-[1.45] text-text">{title}</span>
                        <span className={`block break-words text-[11.5px] leading-[1.45] ${failed ? 'text-text-3' : 'text-muted'}`}>{detail}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onGo(item.stepIndex)}
                        aria-label={`Go to step ${item.stepIndex + 1}: ${item.stepTitle}`}
                        className={`ml-auto inline-flex h-6 flex-none items-center rounded-[6px] border border-line-2 bg-hover px-2 text-[11.5px] font-semibold text-text-2 hover:bg-panel-2 hover:text-text ${FOCUS}`}
                      >
                        Go to step {item.stepIndex + 1}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {env.length > 0 && (
            <section aria-labelledby={`${ids}-env`} className="mt-6">
              <h2 id={`${ids}-env`} className={H2}>
                Saved to {view.envFile}
              </h2>
              {view.envIgnored === false && <EnvWarning envFile={view.envFile} className="mt-2" />}
              {/* Set as the lines the file now holds, with every secret blanked. */}
              <ul className="m-0 mt-2 list-none rounded-btn border border-line-2 bg-bg px-3 py-2 font-mono text-[12px] leading-[1.7]">
                {env.map((v) => (
                  <li key={v.name} className="allow-select flex min-w-0">
                    <span className="flex-none text-text-2">{v.name}</span>
                    <span className="flex-none text-faint">=</span>
                    {v.secret ? (
                      <span className="text-faint" title="A secret: saved to the file, not shown or kept here">
                        <span aria-hidden>••••••••</span>
                        <span className="sr-only">hidden</span>
                      </span>
                    ) : (
                      <span className="min-w-0 truncate text-text-3" title={v.value}>
                        {v.value}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {secrets.length > 0 && (
            <section aria-labelledby={`${ids}-secrets`} className="mt-6">
              <h2 id={`${ids}-secrets`} className={H2}>
                GitHub secrets set
              </h2>
              <Names values={secrets} icon={<KeyRound size={11} strokeWidth={1.75} />} />
            </section>
          )}

          {variables.length > 0 && (
            <section aria-labelledby={`${ids}-variables`} className="mt-6">
              <h2 id={`${ids}-variables`} className={H2}>
                GitHub variables set
              </h2>
              <Names values={variables} icon={<Variable size={11} strokeWidth={1.75} />} />
            </section>
          )}
        </div>
      </div>

      <footer className="flex-none border-t border-line bg-pane">
        <div className={`${PAGE_X} py-2.5`}>
          {tellError && (
            <p role="alert" className="allow-select m-0 mb-2 flex items-start gap-2 rounded-btn border border-red/35 bg-red/10 px-2.5 py-1.5 text-[12px] leading-[1.45] text-red-2">
              <TriangleAlert size={13} strokeWidth={1.75} aria-hidden className="mt-[2px] flex-none" />
              <span className="min-w-0 break-words">{tellError}</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            <button type="button" onClick={() => onGo(total - 1)} className={BTN_QUIET}>
              Back
            </button>
            <button
              type="button"
              onClick={onReopen}
              title="Every step goes back to to-do. What you entered, your notes and anything already written are kept."
              className={BTN_QUIET}
            >
              Start over
            </button>
            <span
              role="status"
              className="order-first min-w-0 basis-full text-[11.5px] leading-[1.4] text-muted @[620px]:order-none @[620px]:ml-auto @[620px]:flex-1 @[620px]:basis-auto @[620px]:text-right"
            >
              {telling === 'sent'
                ? 'Sent to the agent’s conversation.'
                : view.chatTabId
                  ? 'Sends this status to the agent. No secret values are included.'
                  : 'No conversation opened this wizard, so there is no agent to tell.'}
            </span>
            <button
              type="button"
              disabled={telling === 'sending' || !view.chatTabId}
              onClick={tellAgent}
              className={`${BTN_PRIMARY} ml-auto @[620px]:ml-0`}
            >
              {telling === 'sending' ? <Spinner className="text-[11px]" /> : <Send size={12} strokeWidth={2} aria-hidden />}
              Tell the agent
            </button>
          </div>
        </div>
      </footer>
    </div>
  )
}
