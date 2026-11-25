import { useEffect, useId, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
import type { ChatAnswer, ChatRequest, PermissionRequest, PlanApprovalRequest, QuestionRequest } from '@shared/chat'
import { useChat } from '@renderer/lib/chatStore'
import { Spinner, StatusDot } from '@renderer/lib/status'
import { ChatMarkdown } from './ChatMarkdown'
import { ToolDetail, toolLabel } from './ToolCard'
import type { ToolItem } from './rows'
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, FOCUS } from './ui'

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
 */

const INPUT = `allow-select w-full rounded-[7px] border border-line-2 bg-bg px-2.5 py-1.5 text-[12.5px] text-text-2 placeholder:text-faint focus:border-accent/50 ${FOCUS}`

function Shell({
  title,
  count,
  children,
  footer,
  error
}: {
  title: string
  /** "2 of 3" when more than one request is waiting. */
  count: string | null
  children: ReactNode
  footer: ReactNode
  error: string | null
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

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="mx-3 mb-2 flex max-h-[min(58vh,560px)] max-w-[896px] flex-col rounded-card border border-amber/40 bg-panel outline-none focus-visible:ring-2 focus-visible:ring-amber/40"
    >
      <header className="flex flex-none items-center gap-2 px-3 pb-1.5 pt-2.5">
        <StatusDot status="needs_attention" />
        <h3 id={headingId} className="m-0 min-w-0 flex-1 truncate text-[12.5px] font-semibold text-text">
          {title}
        </h3>
        {count && <span className="flex-none font-mono text-[10.5px] text-faint">{count}</span>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-1">{children}</div>
      {error && (
        <p role="alert" className="m-0 px-3 pt-1 text-[11.5px] text-red-2">
          {error}
        </p>
      )}
      <footer className="flex flex-none flex-wrap items-center gap-2 px-3 pb-2.5 pt-2">{footer}</footer>
    </section>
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
            <button type="button" disabled={busy} onClick={() => setDenying(true)} className={`${BTN_DANGER} ml-auto`}>
              Deny…
            </button>
          </>
        )
      }
    >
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

function answerFor(q: QuestionRequest['questions'][number], s: QuestionState): string {
  const other = s.otherOn ? s.other.trim() : ''
  if (q.multiSelect) return [...s.chosen, ...(other ? [other] : [])].join(', ')
  return other || s.chosen[0] || ''
}

export function QuestionCard({ req, count, busy, error, onAnswer }: CardProps<QuestionRequest>): JSX.Element {
  const group = useId()
  const [state, setState] = useState<QuestionState[]>(() => req.questions.map(() => ({ chosen: [], other: '', otherOn: false })))
  const patch = (i: number, next: Partial<QuestionState>): void =>
    setState((all) => all.map((s, k) => (k === i ? { ...s, ...next } : s)))
  const answers = req.questions.map((q, i) => answerFor(q, state[i]))
  const complete = answers.every((a) => a !== '')

  const submit = (): void => {
    if (!complete || busy) return
    const out: Record<string, string> = {}
    req.questions.forEach((q, i) => {
      out[q.question] = answers[i]
    })
    onAnswer({ kind: 'question', answers: out })
  }

  const optionRow = `flex cursor-pointer items-start gap-2.5 rounded-[7px] border border-line-2 px-2.5 py-1.5 hover:bg-hover has-[:checked]:border-accent/55 has-[:checked]:bg-accent/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/60`

  return (
    <Shell
      title={req.questions.length === 1 ? 'The agent has a question' : `The agent has ${req.questions.length} questions`}
      count={count}
      error={error}
      footer={
        <>
          <button type="button" disabled={!complete || busy} onClick={submit} className={BTN_PRIMARY}>
            {busy && <Spinner className="text-[11px]" />}
            {req.questions.length === 1 ? 'Send answer' : 'Send answers'}
          </button>
          {!complete && <span className="text-[11px] text-faint">Answer {req.questions.length === 1 ? 'it' : 'each one'} to continue.</span>}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {req.questions.map((q, i) => {
          const s = state[i]
          const type = q.multiSelect ? 'checkbox' : 'radio'
          return (
            <fieldset key={i} className="m-0 min-w-0 border-0 p-0">
              <legend className="mb-1.5 p-0 text-[12.5px] leading-[1.45] text-text">
                {q.header && (
                  <span className="mr-2 rounded-chip bg-soft px-1.5 py-[1px] text-[10.5px] font-semibold text-text-3">{q.header}</span>
                )}
                <span className="allow-select">{q.question}</span>
                {q.multiSelect && <span className="ml-2 text-[11px] text-faint">Choose any</span>}
              </legend>
              <div className="flex flex-col gap-1">
                {q.options.map((o) => {
                  const checked = s.chosen.includes(o.label)
                  return (
                    <label key={o.label} className={optionRow}>
                      <input
                        type={type}
                        name={`${group}-${i}`}
                        checked={checked}
                        disabled={busy}
                        onChange={() =>
                          q.multiSelect
                            ? patch(i, { chosen: checked ? s.chosen.filter((c) => c !== o.label) : [...s.chosen, o.label] })
                            : patch(i, { chosen: [o.label], otherOn: false })
                        }
                        className="mt-[3px] flex-none accent-[var(--color-accent)] outline-none"
                      />
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium text-text-2">{o.label}</span>
                        {o.description && <span className="block text-[11.5px] leading-snug text-muted">{o.description}</span>}
                      </span>
                    </label>
                  )
                })}
                <label className={optionRow}>
                  <input
                    type={type}
                    name={`${group}-${i}`}
                    checked={s.otherOn}
                    disabled={busy}
                    onChange={() => (q.multiSelect ? patch(i, { otherOn: !s.otherOn }) : patch(i, { otherOn: true, chosen: [] }))}
                    aria-label="Something else"
                    className="mt-[5px] flex-none accent-[var(--color-accent)] outline-none"
                  />
                  <input
                    value={s.other}
                    disabled={busy}
                    onChange={(e) =>
                      // Typing here IS choosing it.
                      patch(i, q.multiSelect ? { other: e.target.value, otherOn: true } : { other: e.target.value, otherOn: true, chosen: [] })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        submit()
                      }
                    }}
                    placeholder="Something else…"
                    aria-label={`Your own answer to: ${q.question}`}
                    className="allow-select min-w-0 flex-1 bg-transparent py-[1px] text-[12.5px] text-text-2 outline-none placeholder:text-faint"
                  />
                </label>
              </div>
            </fieldset>
          )
        })}
      </div>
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
            <button type="button" disabled={busy} onClick={() => setRevising(true)} className={`${BTN_QUIET} ml-auto`}>
              Keep planning…
            </button>
          </>
        )
      }
    >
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
