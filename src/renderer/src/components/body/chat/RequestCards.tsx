import { useEffect, useId, useMemo, useRef, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import type { ChatAnswer, ChatRequest, PermissionRequest, PlanApprovalRequest, QuestionRequest } from '@shared/chat'
import { useChat } from '@renderer/lib/chatStore'
import { Spinner, StatusDot } from '@renderer/lib/status'
import { ChatMarkdown } from './ChatMarkdown'
import { ToolDetail, toolLabel } from './ToolCard'
import type { ToolItem } from './rows'
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, CHAT_COLUMN, CHAT_UNDER_SCROLL, FOCUS } from './ui'

/**
 * What the agent is waiting on the user for: permission to run a tool, an
 * answer to a question, approval of a plan.
 *
 * These dock above the composer instead of sitting in the transcript, so the
 * thing blocking the turn is in the same place whatever has scrolled past, and
 * they wear the cockpit's needs-you amber (the same beacon the rail and the tab
 * strip show for this state).
 *
 * Keyboard: when a request arrives the card itself takes focus, not a button.
 * A request can land mid-keystroke, and an Enter meant for the composer must
 * never be the thing that approves a command. Tab then walks the controls.
 * The question card's own shortcuts (digits, Enter) keep to the same rule: see
 * `KEY_GRACE_MS`.
 */

const INPUT = `allow-select w-full rounded-[7px] border border-line-2 bg-bg px-2.5 py-1.5 text-[12.5px] text-text-2 placeholder:text-faint focus:border-accent/50 ${FOCUS}`

function Shell({
  title,
  count,
  children,
  footer,
  error,
  refocusKey,
  onKeyDown
}: {
  title: string
  /** "2 of 3" when more than one request is waiting. */
  count: string | null
  children: ReactNode
  footer: ReactNode
  error: string | null
  /** When this changes the card takes focus back: the control that had it may be gone (a wizard's step). */
  refocusKey?: number
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void
}): JSX.Element {
  const ref = useRef<HTMLElement>(null)
  const headingId = useId()

  useEffect(() => {
    const el = ref.current
    if (!el || el.offsetParent === null) return
    const focused = document.activeElement
    // Take focus only from nowhere, or from inside this chat (its composer was
    // just disabled): never out of another pane the user is typing in.
    const inChat = focused instanceof Element && focused.closest('[data-chat-view]') === el.closest('[data-chat-view]')
    if (!focused || focused === document.body || inChat) el.focus()
  }, [])

  const lastKey = useRef(refocusKey)
  useEffect(() => {
    if (lastKey.current === refocusKey) return
    lastKey.current = refocusKey
    const el = ref.current
    const focused = document.activeElement
    // Only focus that was in the card, or that went nowhere when its control unmounted.
    if (el && (!focused || focused === document.body || el.contains(focused))) el.focus()
  }, [refocusKey])

  return (
    // Held to the transcript's measure, like the composer under it.
    <div className={`mb-2 flex-none ${CHAT_UNDER_SCROLL}`}>
      <div className={CHAT_COLUMN}>
        <section
          ref={ref}
          tabIndex={-1}
          aria-labelledby={headingId}
          onKeyDown={onKeyDown}
          className="flex max-h-[min(58vh,560px)] flex-col rounded-[14px] border border-amber/40 bg-panel outline-none focus-visible:ring-2 focus-visible:ring-amber/40"
        >
          <header className="flex flex-none items-center gap-2 px-3.5 pb-1.5 pt-2.5">
            <StatusDot status="needs_attention" />
            <h3 id={headingId} className="m-0 min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text">
              {title}
            </h3>
            {count && <span className="flex-none font-mono text-[10.5px] text-faint">{count}</span>}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-1">{children}</div>
          {error && (
            <p role="alert" className="m-0 px-3.5 pt-1 text-[11.5px] text-red-2">
              {error}
            </p>
          )}
          <footer className="flex flex-none flex-wrap items-center gap-2 px-3.5 pb-2.5 pt-2">{footer}</footer>
        </section>
      </div>
    </div>
  )
}

interface CardProps<R extends ChatRequest> {
  tabId: string
  req: R
  count: string | null
  busy: boolean
  error: string | null
  onAnswer: (answer: ChatAnswer) => void
}

/** Says a request outlived the run that asked it (see MaybeStale in shared/chat). */
function StaleNote(): JSX.Element {
  return (
    <p className="mb-2 mt-0 text-[11.5px] text-muted">
      Asked before the session was interrupted. Your answer goes to the agent as a message, and it picks up from there.
    </p>
  )
}

/** Drops a stale request without answering it. */
function DismissButton({ busy, onAnswer }: { busy: boolean; onAnswer: (answer: ChatAnswer) => void }): JSX.Element {
  return (
    <button type="button" disabled={busy} onClick={() => onAnswer({ kind: 'dismiss' })} className={BTN_QUIET}>
      Dismiss
    </button>
  )
}

export function PermissionCard({ tabId, req, count, busy, error, onAnswer }: CardProps<PermissionRequest>): JSX.Element {
  const [denying, setDenying] = useState(false)
  const [message, setMessage] = useState('')
  // The call being asked about is usually already in the transcript as a
  // pending row; its diff or command is the thing to decide on.
  const existing = useChat(tabId, (s) =>
    req.toolUseId ? s?.items.find((i): i is ToolItem => i.kind === 'tool' && i.id === req.toolUseId) : undefined
  )
  const subject = useMemo<ToolItem>(
    () => existing ?? { kind: 'tool', id: req.id, tool: req.tool, toolKind: 'other', status: 'pending', input: req.input },
    [existing, req]
  )
  const name = toolLabel(req.tool).name
  const deny = (): void => onAnswer({ kind: 'permission', decision: 'deny', message: message.trim() || undefined })

  return (
    <Shell
      title={req.title ?? `Allow ${name}?`}
      count={count}
      error={error}
      footer={
        denying ? (
          <>
            <button type="button" disabled={busy} onClick={deny} className={BTN_DANGER}>
              {busy && <Spinner className="text-[11px]" />}
              Deny
            </button>
            <button type="button" disabled={busy} onClick={() => setDenying(false)} className={BTN_QUIET}>
              Back
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => onAnswer({ kind: 'permission', decision: 'allow' })} className={BTN_PRIMARY}>
              {busy && <Spinner className="text-[11px]" />}
              Allow
            </button>
            {req.canAlwaysAllow && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onAnswer({ kind: 'permission', decision: 'allow_always' })}
                title="Allow this, and stop asking for calls like it"
                className={BTN_QUIET}
              >
                Always allow
              </button>
            )}
            {req.stale && <DismissButton busy={busy} onAnswer={onAnswer} />}
            <button type="button" disabled={busy} onClick={() => setDenying(true)} className={`${BTN_DANGER} ml-auto`}>
              Deny…
            </button>
          </>
        )
      }
    >
      {req.stale && <StaleNote />}
      {req.description && <p className="allow-select m-0 mb-1.5 text-[12px] leading-[1.5] text-text-3">{req.description}</p>}
      <ToolDetail item={subject} tabId={tabId} />
      {denying && (
        <input
          autoFocus
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              deny()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setDenying(false)
            }
          }}
          placeholder="Tell the agent what to do instead (optional)"
          aria-label="Message to the agent with the denial"
          className={`${INPUT} mt-2`}
        />
      )}
    </Shell>
  )
}

interface QuestionState {
  chosen: string[]
  other: string
  otherOn: boolean
}

/** What a choose-any question sends when the user picked nothing: an empty pick is an answer, not a missing one. */
export const NONE_CHOSEN = '(none selected)'

/**
 * A step's answer, or '' while it still needs one. A choose-any question is
 * answered as soon as the user has been shown it, with nothing ticked or not.
 */
function answerFor(q: QuestionRequest['questions'][number], s: QuestionState, seen: boolean): string {
  const other = s.otherOn ? s.other.trim() : ''
  if (q.multiSelect) {
    const picked = [...s.chosen, ...(other ? [other] : [])].join(', ')
    return picked || (seen ? NONE_CHOSEN : '')
  }
  return other || s.chosen[0] || ''
}

/**
 * How long the question card ignores its own shortcuts after it appears, and
 * after each key it ignored. A request can land while the user is typing to the
 * agent, and the rest of that sentence (a "2", an Enter) must not answer it:
 * the keys start to count once the typing has stopped.
 */
export const KEY_GRACE_MS = 400

const OPTION_ROW = `flex cursor-pointer items-start gap-2.5 rounded-[9px] border border-line-2 px-2.5 py-1.5 hover:bg-hover has-[:checked]:border-accent/55 has-[:checked]:bg-accent/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/60`

/** The digit that picks an option, shown at the end of its row. Not part of the option's name. */
function KeyHint({ n }: { n: number }): JSX.Element | null {
  if (n > 9) return null
  return (
    <kbd aria-hidden className="ml-auto mt-[2px] flex-none rounded-[4px] border border-line-2 px-1 font-mono text-[10px] leading-[14px] text-faint">
      {n}
    </kbd>
  )
}

/**
 * One question, or several as a wizard.
 *
 * Several questions are shown ONE AT A TIME: a strip of steps (each question's
 * `header`), the current question under it, Back and Next. A long form to
 * scroll is what this replaces. A step that has its answer is ticked and can be
 * gone back to; picking an option of a single-choice question with the mouse
 * moves on by itself. Nothing is sent until the user sends it: the answers
 * still go to the agent all at once.
 *
 * Keys, with focus anywhere in the card but a text field: 1-9 pick the option
 * with that number (the one after the last is "Something else"), Enter moves on
 * once the step is answered and sends from the last one. Arrow keys in a radio
 * group choose without moving on, since that is how the group is browsed.
 */
export function QuestionCard({ req, count, busy, error, onAnswer }: CardProps<QuestionRequest>): JSX.Element {
  const group = useId()
  const total = req.questions.length
  const wizard = total > 1
  const [state, setState] = useState<QuestionState[]>(() => req.questions.map(() => ({ chosen: [], other: '', otherOn: false })))
  const [step, setStep] = useState(0)
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set([0]))
  useEffect(() => {
    setSeen((all) => (all.has(step) ? all : new Set(all).add(step)))
  }, [step])
  const patch = (i: number, next: Partial<QuestionState>): void =>
    setState((all) => all.map((s, k) => (k === i ? { ...s, ...next } : s)))
  const answers = req.questions.map((q, i) => answerFor(q, state[i], seen.has(i) || i === step))
  const firstOpen = answers.findIndex((a) => a === '')
  const complete = firstOpen === -1
  const last = step === total - 1
  const answered = answers[step] !== ''

  const otherRef = useRef<HTMLInputElement>(null)
  /** The click now arriving came from the mouse, not from the arrow keys walking a radio group. */
  const byMouse = useRef(false)
  const quietUntil = useRef(0)
  useEffect(() => {
    quietUntil.current = performance.now() + KEY_GRACE_MS
  }, [])

  const submit = (): void => {
    if (!complete || busy) return
    const out: Record<string, string> = {}
    req.questions.forEach((q, i) => {
      out[q.question] = answers[i]
    })
    onAnswer({ kind: 'question', answers: out })
  }

  /** Enter, and the Next button: on from an answered step, and out from the last one. */
  const forward = (): void => {
    if (busy || !answered) return
    if (!last) setStep(step + 1)
    else if (complete) submit()
    // The last step, with an earlier answer since taken back: go to that one.
    else setStep(firstOpen)
  }

  const choose = (i: number, label: string, moveOn: boolean): void => {
    const q = req.questions[i]
    const s = state[i]
    if (q.multiSelect) {
      patch(i, { chosen: s.chosen.includes(label) ? s.chosen.filter((c) => c !== label) : [...s.chosen, label] })
      return
    }
    patch(i, { chosen: [label], otherOn: false })
    if (moveOn && i < total - 1) setStep(i + 1)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    byMouse.current = false
    if (busy || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target
    // A text field has the keys to itself (its own Enter is handled where it is).
    if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === 'text')) return
    const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : 0
    if (!digit && e.key !== 'Enter') return
    const now = performance.now()
    if (now < quietUntil.current) {
      quietUntil.current = now + KEY_GRACE_MS
      return
    }
    if (e.key === 'Enter') {
      // On a button, Enter is that button's.
      if (target instanceof HTMLButtonElement) return
      e.preventDefault()
      forward()
      return
    }
    const options = req.questions[step].options
    if (digit <= options.length) {
      e.preventDefault()
      choose(step, options[digit - 1].label, true)
    } else if (digit === options.length + 1) {
      e.preventDefault()
      otherRef.current?.focus()
    }
  }

  const q = req.questions[step]
  const s = state[step]
  const type = q.multiSelect ? 'checkbox' : 'radio'

  return (
    <Shell
      title={total === 1 ? 'The agent has a question' : `The agent has ${total} questions`}
      count={count}
      error={error}
      refocusKey={step}
      onKeyDown={onKeyDown}
      footer={
        <>
          {wizard && (
            <button type="button" disabled={busy || step === 0} onClick={() => setStep(step - 1)} className={BTN_QUIET}>
              Back
            </button>
          )}
          {wizard && !last && (
            <button type="button" disabled={busy || !answered} onClick={forward} className={complete ? BTN_QUIET : BTN_PRIMARY}>
              Next
            </button>
          )}
          {/* Offered early once every step has its answer: going back to change one should not cost a walk to the end. */}
          {(!wizard || last || complete) && (
            <button type="button" disabled={!complete || busy} onClick={submit} className={BTN_PRIMARY}>
              {busy && <Spinner className="text-[11px]" />}
              {total === 1 ? 'Send answer' : 'Send answers'}
            </button>
          )}
          {!complete && (!wizard || last) && (
            <span className="text-[11px] text-faint">Answer {total === 1 ? 'it' : 'each one'} to continue.</span>
          )}
          {req.stale && <DismissButton busy={busy} onAnswer={onAnswer} />}
        </>
      }
    >
      {req.stale && <StaleNote />}
      {wizard && (
        <nav aria-label="Questions" className="mb-2.5 flex items-center gap-2">
          <ol className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-1 p-0">
            {req.questions.map((each, i) => {
              const done = answers[i] !== ''
              const current = i === step
              // A step can be gone to once it has an answer, or when it is the next one that needs one.
              const reachable = done || current || i === firstOpen
              return (
                <li key={i} className="flex min-w-0">
                  <button
                    type="button"
                    disabled={busy || !reachable}
                    aria-current={current ? 'step' : undefined}
                    aria-label={`Question ${i + 1}${each.header ? `: ${each.header}` : ''}${done ? ', answered' : ''}`}
                    onClick={() => setStep(i)}
                    className={`flex h-6 min-w-0 items-center gap-1.5 rounded-full border pl-[3px] text-[11.5px] font-semibold disabled:cursor-default ${
                      each.header ? 'pr-2.5' : 'pr-[3px]'
                    } ${
                      current
                        ? 'border-accent/55 bg-accent/10 text-text'
                        : done
                          ? 'border-transparent text-text-3 hover:bg-hover hover:text-text'
                          : 'border-transparent text-faint enabled:hover:bg-hover enabled:hover:text-text-3'
                    } ${FOCUS}`}
                  >
                    <span
                      className={`flex size-[16px] flex-none items-center justify-center rounded-full font-mono text-[10px] ${
                        done ? 'bg-green/15 text-green' : current ? 'bg-accent text-on-accent' : 'border border-line-strong'
                      }`}
                    >
                      {done ? <Check size={10} strokeWidth={3} /> : i + 1}
                    </span>
                    {each.header && <span className="truncate">{each.header}</span>}
                  </button>
                </li>
              )
            })}
          </ol>
          <span className="flex-none font-mono text-[10.5px] text-faint">
            {step + 1} of {total}
          </span>
        </nav>
      )}
      {/* Keyed by step: each question gets its own controls, not the last one's with new labels. */}
      <fieldset key={step} className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1.5 p-0 text-[12.5px] leading-[1.45] text-text">
          {!wizard && q.header && (
            <span className="mr-2 rounded-chip bg-soft px-1.5 py-[1px] text-[10.5px] font-semibold text-text-3">{q.header}</span>
          )}
          <span className="allow-select">{q.question}</span>
          {q.multiSelect && <span className="ml-2 text-[11px] text-faint">Choose any, or none</span>}
        </legend>
        <div className="flex flex-col gap-1">
          {q.options.map((o, k) => {
            const checked = s.chosen.includes(o.label)
            return (
              <label key={o.label} className={OPTION_ROW} onMouseDown={() => (byMouse.current = true)}>
                <input
                  type={type}
                  name={`${group}-${step}`}
                  checked={checked}
                  disabled={busy}
                  onChange={() => choose(step, o.label, false)}
                  onClick={() => {
                    // A real click moves on, also on the option already chosen (no change fires for that one).
                    if (!byMouse.current) return
                    byMouse.current = false
                    if (!q.multiSelect) choose(step, o.label, true)
                  }}
                  className="mt-[3px] flex-none accent-[var(--color-accent)] outline-none"
                />
                <span className="min-w-0">
                  <span className="block text-[12.5px] font-medium text-text-2">{o.label}</span>
                  {o.description && <span className="block text-[11.5px] leading-snug text-muted">{o.description}</span>}
                </span>
                <KeyHint n={k + 1} />
              </label>
            )
          })}
          <label className={OPTION_ROW}>
            <input
              type={type}
              name={`${group}-${step}`}
              checked={s.otherOn}
              disabled={busy}
              onChange={() => (q.multiSelect ? patch(step, { otherOn: !s.otherOn }) : patch(step, { otherOn: true, chosen: [] }))}
              aria-label="Something else"
              className="mt-[5px] flex-none accent-[var(--color-accent)] outline-none"
            />
            <input
              ref={otherRef}
              value={s.other}
              disabled={busy}
              onChange={(e) =>
                // Typing here IS choosing it. (It never moves the wizard on: that is Enter's job.)
                patch(step, q.multiSelect ? { other: e.target.value, otherOn: true } : { other: e.target.value, otherOn: true, chosen: [] })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  forward()
                }
              }}
              placeholder="Something else…"
              aria-label={`Your own answer to: ${q.question}`}
              className="allow-select min-w-0 flex-1 bg-transparent py-[1px] text-[12.5px] text-text-2 outline-none placeholder:text-faint"
            />
            <KeyHint n={q.options.length + 1} />
          </label>
        </div>
      </fieldset>
    </Shell>
  )
}

export function PlanCard({ tabId, req, count, busy, error, onAnswer }: CardProps<PlanApprovalRequest>): JSX.Element {
  const [revising, setRevising] = useState(false)
  const [feedback, setFeedback] = useState('')
  const sendFeedback = (): void => onAnswer({ kind: 'plan', approve: false, feedback: feedback.trim() || undefined })

  return (
    <Shell
      title="The agent proposes a plan"
      count={count}
      error={error}
      footer={
        revising ? (
          <>
            <button type="button" disabled={busy} onClick={sendFeedback} className={BTN_PRIMARY}>
              {busy && <Spinner className="text-[11px]" />}
              Keep planning
            </button>
            <button type="button" disabled={busy} onClick={() => setRevising(false)} className={BTN_QUIET}>
              Back
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAnswer({ kind: 'plan', approve: true, mode: 'acceptEdits' })}
              title="Start on the plan, and let the agent edit files without asking each time"
              className={BTN_PRIMARY}
            >
              {busy && <Spinner className="text-[11px]" />}
              Approve, auto-accept edits
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onAnswer({ kind: 'plan', approve: true, mode: 'default' })}
              title="Start on the plan, and ask before each edit"
              className={BTN_QUIET}
            >
              Approve, ask before edits
            </button>
            {req.stale && <DismissButton busy={busy} onAnswer={onAnswer} />}
            <button type="button" disabled={busy} onClick={() => setRevising(true)} className={`${BTN_QUIET} ml-auto`}>
              Keep planning…
            </button>
          </>
        )
      }
    >
      {req.stale && <StaleNote />}
      <div className="rounded-[7px] border border-line-2 bg-bg px-3 py-2">
        <ChatMarkdown markdown={req.plan || '_The plan is empty._'} tabId={tabId} />
      </div>
      {revising && (
        <textarea
          autoFocus
          rows={3}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              sendFeedback()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setRevising(false)
            }
          }}
          placeholder="What should change about the plan? (optional)"
          aria-label="Feedback on the plan"
          className={`${INPUT} mt-2 resize-none`}
        />
      )}
    </Shell>
  )
}

/** The request the agent is waiting on, above the composer. Renders nothing when there is none. */
export function RequestDock({ tabId }: { tabId: string }): JSX.Element | null {
  const requests = useChat(tabId, (s) => s?.requests)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; text: string } | null>(null)
  const req = requests?.[0]
  if (!req || !requests) return null

  const onAnswer = (answer: ChatAnswer): void => {
    setBusyId(req.id)
    setError(null)
    window.orbital.chatRespond(tabId, req.id, answer).then(
      // The card goes when main reports the request done; nothing to do here.
      () => setBusyId(null),
      (err: unknown) => {
        setBusyId(null)
        setError({ id: req.id, text: err instanceof Error ? err.message : String(err) })
      }
    )
  }

  const common = {
    tabId,
    count: requests.length > 1 ? `1 of ${requests.length}` : null,
    busy: busyId === req.id,
    error: error?.id === req.id ? error.text : null,
    onAnswer
  }
  // Keyed by request: the next one starts with fresh fields and takes focus anew.
  if (req.kind === 'permission') return <PermissionCard key={req.id} req={req} {...common} />
  if (req.kind === 'question') return <QuestionCard key={req.id} req={req} {...common} />
  return <PlanCard key={req.id} req={req} {...common} />
}
