import { useId, useState, type JSX, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ChevronRight, ExternalLink, Eye, EyeOff, LifeBuoy, NotebookPen, Play, TriangleAlert } from 'lucide-react'
import type { WizardField, WizardStatePatch, WizardStep, WizardView } from '@shared/wizard'
import { fireAndForget } from '@renderer/lib/bridge'
import { primaryMod, shortcutLabel } from '@renderer/lib/platform'
import { Spinner } from '@renderer/lib/status'
import { ChatMarkdown } from '../chat/ChatMarkdown'
import { BTN_PRIMARY, BTN_QUIET, FOCUS, ICON_BTN } from '../chat/ui'
import { CopyButton, DestinationChip, EnvWarning, PAGE_X } from './parts'
import {
  failedWrites,
  fieldKinds,
  fieldProblem,
  formatWhen,
  inEnv,
  kindLabel,
  stepHasWrites,
  stepState,
  stepStatus,
  writeKey,
  writePlan
} from './wizardModel'

export type Busy = 'complete' | 'skip' | null

const INPUT =
  'allow-select h-8 w-full min-w-0 rounded-btn border bg-bg px-2.5 font-mono text-[12px] text-text outline-none placeholder:font-sans placeholder:text-faint focus:border-accent/70 focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-60'

const CHECKBOX = `mt-[3px] size-[14px] flex-none rounded-[3px] ${FOCUS}`

/** A link's address without its scheme, for the line under its label. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    return url
  }
}

/**
 * One value to enter. A secret is a password input with a show/hide toggle,
 * and what is typed into it lives in the tab's memory until the step is
 * completed: it is never saved as a draft.
 */
function FieldRow({
  id,
  view,
  field,
  value,
  attempted,
  onChange,
  onBlur
}: {
  /** The input's id, so the step can put focus on the first field that needs attention. */
  id: string
  view: WizardView
  field: WizardField
  value: string
  /** Completion was tried: say what every field still needs. */
  attempted: boolean
  onChange(value: string): void
  onBlur(): void
}): JSX.Element {
  const [reveal, setReveal] = useState(false)
  const [left, setLeft] = useState(false)
  const problem = fieldProblem(view, field, value)
  // A wrong format shows once the field has been left; a missing value only after trying to complete.
  const shown = problem && (attempted || (left && value.trim() !== '')) ? problem : null

  const present = inEnv(view, field)
  const envValue = view.envValues[field.name]
  const setAt = view.state.secretsSet[field.name]
  let note: string | null = null
  if (field.secret) {
    if (present) note = `Already in ${view.envFile}: leave blank to keep`
    else if (setAt) note = `Set ${formatWhen(setAt)}. Orbital doesn't keep it: enter it again to change it.`
  } else if (present) {
    if (value.trim() === '') note = `Already in ${view.envFile}: leave blank to keep`
    else if (value.trim() === envValue) note = `Already in ${view.envFile}`
    else note = `Replaces the value in ${view.envFile}`
  }

  const describedBy = [field.help ? `${id}-help` : '', note ? `${id}-note` : '', shown ? `${id}-problem` : ''].filter(Boolean).join(' ')

  return (
    <div className="px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={id} className="text-[12.5px] font-semibold text-text">
          {field.label}
        </label>
        {field.optional && <span className="text-[11px] text-faint">Optional</span>}
        <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
          {fieldKinds(field).map((kind) => (
            <DestinationChip key={kind} kind={kind} envFile={view.envFile} write={view.state.writes[writeKey(kind, field.name)]} />
          ))}
        </span>
      </div>
      <div className="allow-select mt-px break-all font-mono text-[10.5px] text-faint">{field.name}</div>

      <div className="relative mt-1.5">
        <input
          id={id}
          type={field.secret && !reveal ? 'password' : 'text'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            setLeft(true)
            onBlur()
          }}
          placeholder={field.placeholder}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={shown ? true : undefined}
          aria-describedby={describedBy || undefined}
          className={`${INPUT} ${field.secret ? 'pr-9' : ''} ${shown ? 'border-red/60' : 'border-line-2'}`}
        />
        {field.secret && (
          <button
            type="button"
            aria-label={reveal ? `Hide ${field.label}` : `Show ${field.label}`}
            aria-pressed={reveal}
            title={reveal ? 'Hide' : 'Show'}
            onClick={() => setReveal((v) => !v)}
            className={`absolute right-1 top-1 flex size-6 items-center justify-center rounded-[6px] text-muted hover:bg-hover hover:text-text disabled:opacity-40 ${FOCUS}`}
          >
            {reveal ? <EyeOff size={13} strokeWidth={1.5} /> : <Eye size={13} strokeWidth={1.5} />}
          </button>
        )}
      </div>

      {shown && (
        <p id={`${id}-problem`} role="alert" className="m-0 mt-1.5 text-[11.5px] leading-[1.45] text-red-2">
          {shown}
        </p>
      )}
      {note && (
        <p id={`${id}-note`} className="m-0 mt-1.5 flex items-start gap-1.5 text-[11.5px] leading-[1.45] text-text-3">
          <Check size={12} strokeWidth={2.25} aria-hidden className="mt-[2px] flex-none text-green" />
          <span>{note}</span>
        </p>
      )}
      {field.help && (
        <p id={`${id}-help`} className="allow-select m-0 mt-1.5 text-[11.5px] leading-[1.45] text-muted">
          {field.help}
        </p>
      )}
    </div>
  )
}

/** Free text about the step, for the human's own use; closed until asked for. */
function Notes({ value, onChange, onBlur }: { value: string; onChange(value: string): void; onBlur(): void }): JSX.Element {
  const id = useId()
  const [open, setOpen] = useState(false)
  const firstLine = value.trim().split('\n')[0]
  return (
    <div className="mt-5 border-t border-line pt-2.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className={`-ml-1 flex max-w-full items-center gap-1.5 rounded-[6px] px-1 py-1 text-[12px] font-semibold text-text-3 hover:text-text ${FOCUS}`}
      >
        {open ? (
          <ChevronDown size={12} strokeWidth={2} aria-hidden className="flex-none" />
        ) : (
          <ChevronRight size={12} strokeWidth={2} aria-hidden className="flex-none" />
        )}
        <NotebookPen size={12} strokeWidth={1.75} aria-hidden className="flex-none" />
        <span className="flex-none">Notes</span>
        {!open && firstLine && <span className="min-w-0 truncate font-normal text-muted">{firstLine}</span>}
      </button>
      {open && (
        <div id={id} className="mt-1.5">
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={onBlur}
            rows={3}
            aria-label="Notes for this step"
            placeholder="Where you got to, an account name, anything you'll want when you come back"
            className="allow-select block w-full resize-y rounded-btn border border-line-2 bg-bg px-2.5 py-2 text-[12.5px] leading-[1.5] text-text outline-none placeholder:text-faint focus:border-accent/70 focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-60"
          />
          <p className="m-0 mt-1 text-[11px] leading-[1.45] text-faint">
            Saved as you type, and sent along when you tell the agent how far you got. Keep secrets out.
          </p>
        </div>
      )}
    </div>
  )
}

/**
 * One step: what to do, the pages to open, the commands to run, the checks to
 * tick, the values to hand over. The page scrolls; what moves the wizard on
 * (and anything that stopped it) stays in the footer.
 */
export function StepPage({
  tabId,
  view,
  index,
  inputs,
  notes,
  busy,
  error,
  onInput,
  onNotes,
  onFlush,
  onPatchStep,
  onGo,
  onComplete,
  onSkip,
  onRunCommand,
  onStuck
}: {
  tabId: string
  view: WizardView
  index: number
  /** What each of the step's fields holds right now, by name. */
  inputs: Record<string, string>
  notes: string
  busy: Busy
  /** Why the last attempt to complete or skip was refused. */
  error: string | null
  onInput(field: WizardField, value: string): void
  onNotes(value: string): void
  /** Save drafts and notes now rather than when typing pauses. */
  onFlush(): void
  onPatchStep(patch: Omit<NonNullable<WizardStatePatch['step']>, 'id'>): void
  onGo(index: number): void
  onComplete(): void
  onSkip(): void
  /** Run a command in the wizard's terminal. Unset: commands can only be copied. */
  onRunCommand?(command: string): void
  /** Ask the wizard's chat about this step. */
  onStuck?(): void
}): JSX.Element {
  const step: WizardStep = view.definition.steps[index]
  const total = view.definition.steps.length
  const st = stepState(view, step)
  const status = stepStatus(view, step)
  const fields = step.fields ?? []
  const failed = failedWrites(view, step)
  const [attempted, setAttempted] = useState(false)
  const baseId = useId()
  const confirmId = `${baseId}-confirm`
  const fieldId = (field: WizardField): string => `${baseId}-field-${field.name}`

  const needsConfirm = !!step.confirm && !st.confirmed
  const checked = new Set(st.checked ?? [])
  const visited = new Set(st.visited ?? [])
  const plan = writePlan(step, view.envFile)
  const hasEnvField = fields.some((f) => f.env)

  const primaryLabel = status === 'done' ? 'Save again' : stepHasWrites(step) ? 'Save & continue' : 'Complete step'
  // A finished step with nothing to enter has nothing to save again: its way on is Next.
  const showPrimary = status !== 'done' || fields.length > 0
  const shortcut = shortcutLabel('Ctrl+Enter')

  const submit = (): void => {
    if (busy) return
    if (needsConfirm) {
      document.getElementById(confirmId)?.focus()
      return
    }
    setAttempted(true)
    const bad = fields.find((f) => fieldProblem(view, f, inputs[f.name] ?? ''))
    if (bad) {
      document.getElementById(fieldId(bad))?.focus()
      return
    }
    onComplete()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Enter' || !primaryMod(e) || e.nativeEvent.isComposing || !showPrimary) return
    e.preventDefault()
    submit()
  }

  const toggleCheck = (i: number): void => {
    const next = new Set(checked)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    onPatchStep({ checked: [...next].sort((a, b) => a - b) })
  }

  const openLink = (url: string): void => {
    fireAndForget(window.orbital.openExternal(url))
    if (!visited.has(url)) onPatchStep({ visited: [url] })
  }

  return (
    <div onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${PAGE_X} pb-6 pt-5 @[560px]:pt-7`}>
          <p className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-muted">
            <span>
              Step {index + 1} of {total}
            </span>
            {status === 'done' && st.doneAt && (
              <span className="inline-flex items-center gap-1 font-medium text-green-2">
                <Check size={11} strokeWidth={2.5} aria-hidden />
                Done {formatWhen(st.doneAt)}
              </span>
            )}
            {status === 'skipped' && <span className="font-medium text-dim">Skipped</span>}
            {onStuck && (
              <button
                type="button"
                onClick={onStuck}
                title="Ask the wizard's chat about this step"
                className={`ml-auto inline-flex h-6 items-center gap-1.5 rounded-[6px] px-1.5 text-[11.5px] font-medium text-muted hover:bg-hover hover:text-text ${FOCUS}`}
              >
                <LifeBuoy size={12} strokeWidth={1.75} aria-hidden />
                Stuck?
              </button>
            )}
          </p>
          <h1 tabIndex={-1} className="allow-select m-0 mt-1 text-balance text-[19px] font-semibold leading-[1.25] tracking-[-0.01em] text-text outline-none">
            {step.title}
          </h1>

          {failed.length > 0 && (
            <section role="alert" className="mt-3.5 rounded-card border border-red/40 bg-red/10 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <TriangleAlert size={14} strokeWidth={1.75} aria-hidden className="flex-none text-red" />
                <h2 className="m-0 text-[12.5px] font-semibold text-text">
                  {failed.length === 1 ? "One value wasn't saved" : `${failed.length} values weren't saved`}
                </h2>
              </div>
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
                {failed.map((w) => (
                  <li key={writeKey(w.kind, w.name)} className="allow-select text-[12px] leading-[1.5] text-text-2">
                    <span className="font-mono text-[11.5px] font-semibold text-text">{w.name}</span>
                    <span className="text-muted"> to {kindLabel(w.kind, view.envFile)}: </span>
                    <span className="break-words">{w.error ?? 'It could not be saved.'}</span>
                  </li>
                ))}
              </ul>
              <p className="m-0 mt-1.5 text-[11.5px] leading-[1.45] text-text-3">
                The step is marked done. Fix the cause and save again, or do it by hand: it stays on the summary&apos;s list until it goes
                through.
              </p>
            </section>
          )}

          {step.body && (
            <div className="mt-3">
              <ChatMarkdown markdown={step.body} tabId={tabId} />
            </div>
          )}

          <fieldset disabled={!!busy} className="m-0 min-w-0 border-0 p-0">
            {(step.links?.length ?? 0) > 0 && (
              <ul aria-label="Pages to open" className="m-0 mt-4 flex list-none flex-col gap-1.5 p-0">
                {step.links?.map((link) => {
                  const seen = visited.has(link.url)
                  return (
                    <li key={link.url} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openLink(link.url)}
                        title={`${link.url}\nOpens in your browser`}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-btn border border-line-2 bg-panel px-3 py-2 text-left hover:border-line-strong hover:bg-panel-2 disabled:opacity-60 ${FOCUS}`}
                      >
                        <ExternalLink size={14} strokeWidth={1.75} aria-hidden className="flex-none text-accent" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold text-text">{link.label}</span>
                          <span className="block truncate font-mono text-[10.5px] text-faint">{shortUrl(link.url)}</span>
                        </span>
                        {seen && (
                          <span className="flex flex-none items-center gap-1 text-[11px] font-medium text-green-2">
                            <Check size={12} strokeWidth={2.25} aria-hidden />
                            Opened
                          </span>
                        )}
                      </button>
                      <CopyButton text={link.url} label={`Copy the link to ${link.label}`} />
                    </li>
                  )
                })}
              </ul>
            )}

            {(step.commands?.length ?? 0) > 0 && (
              <ul aria-label="Commands to run" className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
                {step.commands?.map((c, i) => (
                  <li key={i}>
                    {c.label && <div className="allow-select mb-1 text-[11.5px] leading-[1.45] text-text-3">{c.label}</div>}
                    <div className="flex items-start gap-2 rounded-btn border border-line-2 bg-bg py-1.5 pl-2.5 pr-1.5">
                      <ChevronRight size={12} strokeWidth={2} aria-hidden className="mt-[5px] flex-none text-faint" />
                      <pre className="allow-select m-0 min-w-0 flex-1 whitespace-pre-wrap break-words py-[2px] font-mono text-[12px] leading-[1.6] text-text-2">
                        {c.command}
                      </pre>
                      {onRunCommand && (
                        <button
                          type="button"
                          aria-label={c.label ? `Run in the terminal: ${c.label}` : 'Run in the terminal'}
                          title="Run in the wizard's terminal"
                          onClick={() => onRunCommand(c.command)}
                          className={ICON_BTN}
                        >
                          <Play size={12} strokeWidth={1.75} />
                        </button>
                      )}
                      <CopyButton text={c.command} label={c.label ? `Copy the command: ${c.label}` : 'Copy the command'} />
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {(step.checklist?.length ?? 0) > 0 && (
              <fieldset className="m-0 -mx-2 mt-3.5 min-w-0 border-0 p-0">
                <legend className="sr-only">Checklist</legend>
                {step.checklist?.map((item, i) => (
                  <label key={i} className="flex cursor-pointer items-start gap-2.5 rounded-[7px] px-2 py-[5px] hover:bg-hover">
                    <input
                      type="checkbox"
                      checked={checked.has(i)}
                      onChange={() => toggleCheck(i)}
                      className={`${CHECKBOX} accent-[var(--color-accent)]`}
                    />
                    <span className={`allow-select min-w-0 text-[12.5px] leading-[1.5] ${checked.has(i) ? 'text-muted' : 'text-text-2'}`}>{item}</span>
                  </label>
                ))}
              </fieldset>
            )}

            {fields.length > 0 && (
              <>
                {hasEnvField && view.envIgnored === false && <EnvWarning envFile={view.envFile} className="mt-4" />}
                <div className="mt-4 divide-y divide-line rounded-card border border-line-2 bg-panel">
                  {fields.map((field) => (
                    <FieldRow
                      key={field.name}
                      id={fieldId(field)}
                      view={view}
                      field={field}
                      value={inputs[field.name] ?? ''}
                      attempted={attempted}
                      onChange={(value) => onInput(field, value)}
                      onBlur={onFlush}
                    />
                  ))}
                </div>
              </>
            )}

            {step.confirm && (
              <div className={`mt-4 rounded-card border px-3.5 py-3 ${st.confirmed ? 'border-amber/40 bg-amber/5' : 'border-amber/70 bg-amber/10'}`}>
                <div className="flex items-center gap-2 text-[12px] font-semibold text-amber-2">
                  <TriangleAlert size={14} strokeWidth={1.75} aria-hidden className="flex-none text-amber" />
                  This step can&apos;t be undone. Confirm before you go on.
                </div>
                <label className="mt-2 flex cursor-pointer items-start gap-2.5">
                  <input
                    id={confirmId}
                    type="checkbox"
                    checked={!!st.confirmed}
                    onChange={(e) => onPatchStep({ confirmed: e.target.checked })}
                    className={`${CHECKBOX} accent-[var(--color-amber)]`}
                  />
                  <span className="allow-select min-w-0 text-[12.5px] font-medium leading-[1.5] text-text">{step.confirm}</span>
                </label>
              </div>
            )}

            <Notes value={notes} onChange={onNotes} onBlur={onFlush} />
          </fieldset>
        </div>
      </div>

      <footer className="flex-none border-t border-line bg-pane">
        <div className={`${PAGE_X} py-2.5`}>
          {error && (
            <p role="alert" className="allow-select m-0 mb-2 flex items-start gap-2 rounded-btn border border-red/35 bg-red/10 px-2.5 py-1.5 text-[12px] leading-[1.45] text-red-2">
              <TriangleAlert size={13} strokeWidth={1.75} aria-hidden className="mt-[2px] flex-none" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            <button type="button" disabled={!!busy} onClick={() => onGo(index - 1)} className={BTN_QUIET}>
              Back
            </button>
            {status === 'todo' ? (
              <button type="button" disabled={!!busy} onClick={onSkip} className={BTN_QUIET}>
                {busy === 'skip' && <Spinner className="text-[11px]" />}
                Skip
              </button>
            ) : (
              <button type="button" disabled={!!busy} onClick={() => onGo(index + 1)} className={showPrimary ? BTN_QUIET : `${BTN_PRIMARY} ml-auto`}>
                Next
              </button>
            )}
            {showPrimary && (
              <>
                <span
                  className={`order-first basis-full text-[11.5px] leading-[1.4] @[620px]:order-none @[620px]:ml-auto @[620px]:min-w-0 @[620px]:flex-1 @[620px]:basis-auto @[620px]:text-right ${
                    needsConfirm ? 'font-medium text-amber-2' : 'text-muted'
                  } ${needsConfirm || plan ? '' : 'hidden @[620px]:block'}`}
                >
                  {needsConfirm ? 'Tick the confirmation to go on' : plan}
                </span>
                <button
                  type="button"
                  disabled={!!busy || needsConfirm}
                  onClick={submit}
                  title={`${primaryLabel} (${shortcut})`}
                  className={`${BTN_PRIMARY} ml-auto @[620px]:ml-0`}
                >
                  {busy === 'complete' && <Spinner className="text-[11px]" />}
                  {primaryLabel}
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  )
}
