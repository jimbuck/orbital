import { useId, useState, type JSX, type ReactNode } from 'react'
import { BookOpen, ChevronDown, Flag } from 'lucide-react'
import type { WizardView } from '@shared/wizard'
import { FOCUS } from '../chat/ui'
import { StepMarker, statusWord } from './parts'
import { failedWrites, progressOf, stepStatus } from './wizardModel'

/**
 * The wizard's route, always in view: its title, how far along it is, and
 * every step with where it stands. Any entry can be gone to.
 *
 * One element in two shapes. In a wide pane it is a column down the left with
 * the steps listed; in a narrow one it is a bar across the top, and the list
 * opens under it from the Steps button.
 */
export function Outline({
  view,
  disabled,
  onGo
}: {
  view: WizardView
  /** A step is being completed: stay where you are until it lands. */
  disabled: boolean
  onGo(index: number): void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const { steps } = view.definition
  const total = steps.length
  const current = view.state.current
  const progress = progressOf(view)
  const counted = `${progress.done} of ${total} done${progress.skipped ? `, ${progress.skipped} skipped` : ''}`

  const go = (index: number): void => {
    setOpen(false)
    onGo(index)
  }

  return (
    <nav
      aria-label="Wizard steps"
      className="flex flex-none flex-col border-b border-line bg-panel @[760px]:min-h-0 @[760px]:w-[264px] @[760px]:border-b-0 @[760px]:border-r @[1180px]:w-[296px]"
    >
      <div className="flex flex-none flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2.5 @[760px]:px-4 @[760px]:pb-3.5 @[760px]:pt-4">
        <div
          title={view.definition.title}
          className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text @[760px]:basis-full @[760px]:whitespace-normal @[760px]:text-[13.5px] @[760px]:leading-[1.35]"
        >
          {view.definition.title}
        </div>
        <span className="flex-none text-[11px] text-muted">{counted}</span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((v) => !v)}
          className={`flex h-6 flex-none items-center gap-1 rounded-[6px] border border-line-2 bg-hover pl-2 pr-1.5 text-[11.5px] font-semibold text-text-2 hover:bg-panel-2 hover:text-text @[760px]:hidden ${FOCUS}`}
        >
          Steps
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        <div
          role="progressbar"
          aria-label="Steps done"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={progress.done}
          aria-valuetext={`${counted.replace(' done', ' steps done')}`}
          className={`flex h-1 basis-full ${total > 24 ? 'gap-px' : 'gap-[3px]'}`}
        >
          {steps.map((step, i) => {
            const status = stepStatus(view, step)
            const tone =
              status === 'done'
                ? failedWrites(view, step).length
                  ? 'bg-amber'
                  : 'bg-green'
                : status === 'skipped'
                  ? 'bg-faint/60'
                  : i === current
                    ? 'bg-accent'
                    : 'bg-line-strong'
            return <span key={step.id} className={`h-full min-w-0 flex-1 rounded-full ${tone}`} />
          })}
        </div>
      </div>

      <ol
        id={listId}
        className={`${open ? 'block' : 'hidden'} m-0 max-h-[300px] list-none overflow-y-auto border-t border-line p-2 @[760px]:block @[760px]:max-h-none @[760px]:min-h-0 @[760px]:flex-1`}
      >
        <Entry
          label="Overview"
          current={current === -1}
          disabled={disabled}
          travelled={progress.done + progress.skipped > 0}
          onClick={() => go(-1)}
          marker={<EndMarker current={current === -1}>{<BookOpen size={11} strokeWidth={1.75} />}</EndMarker>}
        >
          Overview
        </Entry>
        {steps.map((step, i) => {
          const status = stepStatus(view, step)
          const failed = status === 'done' && failedWrites(view, step).length > 0
          const isCurrent = i === current
          return (
            <Entry
              key={step.id}
              label={`Step ${i + 1}: ${step.title}, ${statusWord(status, failed)}`}
              current={isCurrent}
              disabled={disabled}
              travelled={status === 'done'}
              onClick={() => go(i)}
              marker={<StepMarker number={i + 1} status={status} current={isCurrent} failed={failed} />}
              tone={isCurrent ? 'text-text' : status === 'done' ? 'text-muted' : status === 'skipped' ? 'text-dim' : 'text-text-2'}
              sub={status === 'skipped' ? 'Skipped' : failed ? 'A value was not saved' : undefined}
            >
              {step.title}
            </Entry>
          )
        })}
        <Entry
          label="Summary"
          current={current === total}
          disabled={disabled}
          last
          onClick={() => go(total)}
          marker={<EndMarker current={current === total}>{<Flag size={10} strokeWidth={2} />}</EndMarker>}
        >
          Summary
        </Entry>
      </ol>
    </nav>
  )
}

/** The mark of the two entries that are not steps: where the route starts and where it ends. */
function EndMarker({ current, children }: { current: boolean; children: ReactNode }): JSX.Element {
  return (
    <span
      aria-hidden
      className={`flex size-[18px] flex-none items-center justify-center rounded-full ${current ? 'bg-accent text-on-accent' : 'bg-hover text-muted'}`}
    >
      {children}
    </span>
  )
}

/** One stop on the route, joined to the next by a line that turns green once it is behind you. */
function Entry({
  label,
  current,
  disabled,
  travelled = false,
  last = false,
  marker,
  tone,
  sub,
  onClick,
  children
}: {
  /** The accessible name: what the entry is and where it stands. */
  label: string
  current: boolean
  disabled: boolean
  /** Done: the line down to the next entry is drawn as covered ground. */
  travelled?: boolean
  last?: boolean
  marker: ReactNode
  tone?: string
  sub?: string
  onClick(): void
  children: ReactNode
}): JSX.Element {
  return (
    <li className="relative">
      {!last && (
        <span
          aria-hidden
          className={`pointer-events-none absolute -bottom-[3px] left-[16.5px] top-[25px] w-px ${travelled ? 'bg-green/45' : 'bg-line-strong'}`}
        />
      )}
      <button
        type="button"
        disabled={disabled}
        aria-current={current ? 'step' : undefined}
        aria-label={label}
        onClick={onClick}
        className={`flex w-full items-start gap-2.5 rounded-[7px] px-2 py-[5px] text-left disabled:cursor-default ${
          current ? 'bg-accent/10' : 'enabled:hover:bg-hover'
        } ${FOCUS}`}
      >
        {marker}
        <span className="min-w-0 flex-1">
          <span className={`block text-[12.5px] leading-[18px] ${current ? 'font-semibold text-text' : (tone ?? 'text-text-3')}`}>{children}</span>
          {sub && <span className="block text-[10.5px] leading-[1.4] text-faint">{sub}</span>}
        </span>
      </button>
    </li>
  )
}
