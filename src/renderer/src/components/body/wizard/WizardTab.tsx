import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import type { Tab } from '@shared/types'
import type { WizardField, WizardStatePatch, WizardView } from '@shared/wizard'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import { BTN_QUIET, ICON_BTN } from '../chat/ui'
import { Outline } from './Outline'
import { OpeningPage } from './OpeningPage'
import { StepPage, type Busy } from './StepPage'
import { SummaryPage } from './SummaryPage'
import { applyPatch, failedWrites, savedValue, withoutSecrets } from './wizardModel'
import { TerminalDock, useWizardPanels, WizardFrame } from './WizardPanels'

/** How long after typing stops before a plain field's draft, or a step's notes, are saved. */
const DRAFT_MS = 500
const NOTES_MS = 600

/**
 * A wizard in a tab: a manual procedure an agent wrote for the human to walk
 * through (shared/wizard.ts), with the route down the side and one step at a
 * time beside it.
 *
 * Main owns the wizard. This tab shows what main last said, moved ahead by
 * whatever the human has just done (a tick, a jump to another step) so nothing
 * waits on the round trip, and takes main's answer once no request of its own
 * is still on the way. Everything that matters across a restart goes to main
 * as it happens: the step on screen, ticks, opened links, notes, and drafts of
 * plain fields.
 *
 * Secrets are the exception, on purpose. What is typed into a secret field
 * stays in this component's memory and goes to main exactly once, in the
 * completion that writes it to where it belongs. It is never part of a draft.
 */
export default function WizardTab({ tab, active }: { tab: Tab; active: boolean }): JSX.Element {
  const wizardId = tab.config.wizardId
  if (!wizardId) return <div className="px-4 py-3 text-[12px] text-dim">This tab has no wizard to show.</div>
  // Keyed by wizard: what was typed for one is never carried over to another.
  return <Wizard key={wizardId} wizardId={wizardId} tab={tab} active={active} />
}

function Wizard({ wizardId, tab, active }: { wizardId: string; tab: Tab; active: boolean }): JSX.Element {
  const tabId = tab.id
  const panels = useWizardPanels(tab, wizardId, active)
  const [view, setView] = useState<WizardView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** What has been typed into each field since it was last saved, by field name. Secrets live only here. */
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<Busy>(null)
  const [stepError, setStepError] = useState<{ stepId: string; message: string } | null>(null)
  /** Why progress could not be saved, when it could not. */
  const [problem, setProblem] = useState<string | null>(null)
  /** Bumped when the human moves through the wizard, to put focus at the top of the page they land on. */
  const [moved, setMoved] = useState(0)

  const viewRef = useRef(view)
  viewRef.current = view
  const inputsRef = useRef(inputs)
  inputsRef.current = inputs
  const activeRef = useRef(active)
  activeRef.current = active
  const busyRef = useRef(false)
  const pageRef = useRef<HTMLElement>(null)

  /** Requests of this tab's still on the way to main. */
  const inFlight = useRef(0)
  /** A view arrived while one was: read again once they have all landed. */
  const stale = useRef(false)
  const pendingDrafts = useRef<Record<string, string>>({})
  const draftTimer = useRef<ReturnType<typeof setTimeout>>()
  const pendingNotes = useRef<Record<string, string>>({})
  const notesTimer = useRef<ReturnType<typeof setTimeout>>()

  const adopt = useCallback((next: WizardView) => {
    setView((cur) => (!cur || next.state.updatedAt >= cur.state.updatedAt ? next : cur))
  }, [])

  const load = useCallback(() => {
    window.orbital.wizardView(wizardId).then(
      (next) => {
        setLoadError(null)
        // Main's answer to a change of ours is on its way and is newer than this.
        if (inFlight.current > 0) stale.current = true
        else adopt(next)
      },
      (err: unknown) => setLoadError(cleanIpcError(err) || 'The wizard could not be read.')
    )
  }, [wizardId, adopt])

  /** Run a call that changes the wizard, and take its answer unless a later one is still out. */
  const request = useCallback(
    (call: Promise<WizardView>, shown: (next: WizardView) => WizardView = (next) => next): Promise<WizardView> => {
      inFlight.current++
      const landed = (): boolean => {
        inFlight.current--
        if (inFlight.current > 0) return false
        if (stale.current) {
          stale.current = false
          load()
        }
        return true
      }
      return call.then(
        (next) => {
          if (landed()) adopt(shown(next))
          return next
        },
        (err: unknown) => {
          // Whatever was shown ahead of main's answer may not have happened.
          if (landed()) load()
          throw err
        }
      )
    },
    [adopt, load]
  )

  const patch = useCallback(
    (change: WizardStatePatch) => {
      setView((cur) => (cur ? applyPatch(cur, change) : cur))
      request(window.orbital.wizardPatch(wizardId, change)).then(
        () => setProblem(null),
        (err: unknown) => setProblem(cleanIpcError(err))
      )
    },
    [wizardId, request]
  )

  const flushDrafts = useCallback(() => {
    clearTimeout(draftTimer.current)
    const current = viewRef.current
    const values = pendingDrafts.current
    pendingDrafts.current = {}
    if (!current) return
    // Only plain fields are ever queued; this is the second lock on that door.
    const plain = withoutSecrets(current, values)
    if (Object.keys(plain).length > 0) patch({ values: plain })
  }, [patch])

  const flushNotes = useCallback(() => {
    clearTimeout(notesTimer.current)
    const notes = pendingNotes.current
    pendingNotes.current = {}
    for (const [id, text] of Object.entries(notes)) patch({ step: { id, notes: text } })
  }, [patch])

  const flush = useCallback(() => {
    flushDrafts()
    flushNotes()
  }, [flushDrafts, flushNotes])

  useEffect(() => {
    if (active) load()
  }, [active, load])

  useEffect(
    () =>
      window.orbital.onWizardChanged((id) => {
        // A hidden tab reads again when it is next shown.
        if (id === wizardId && activeRef.current) load()
      }),
    [wizardId, load]
  )

  // Closing the tab mid-word still saves the word.
  useEffect(() => flush, [flush])

  useEffect(() => {
    if (moved === 0 || !activeRef.current) return
    pageRef.current?.querySelector<HTMLElement>('h1')?.focus()
  }, [moved])

  if (!view) {
    if (loadError) {
      return (
        <div role="alert" className="flex flex-col items-start gap-2.5 px-4 py-3 text-[12px] text-text-3">
          <span className="allow-select">{loadError}</span>
          <button type="button" onClick={load} className={BTN_QUIET}>
            Try again
          </button>
        </div>
      )
    }
    return (
      <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-muted">
        <Spinner className="text-[11px]" />
        Loading the wizard
      </div>
    )
  }

  const { steps } = view.definition
  const total = steps.length
  const current = Math.max(-1, Math.min(total, view.state.current))
  const step = current >= 0 && current < total ? steps[current] : null

  const go = (index: number): void => {
    flush()
    setStepError(null)
    setMoved((n) => n + 1)
    patch({ current: index })
  }

  const onInput = (field: WizardField, value: string): void => {
    setInputs((all) => ({ ...all, [field.name]: value }))
    setStepError(null)
    if (field.secret) return
    pendingDrafts.current[field.name] = value
    clearTimeout(draftTimer.current)
    draftTimer.current = setTimeout(flushDrafts, DRAFT_MS)
  }

  const onNotes = (stepId: string, text: string): void => {
    setNotesDraft((all) => ({ ...all, [stepId]: text }))
    pendingNotes.current[stepId] = text
    clearTimeout(notesTimer.current)
    notesTimer.current = setTimeout(flushNotes, NOTES_MS)
  }

  /** Hand the step's values to main, which validates, writes them and moves on. */
  const complete = (): void => {
    if (!step || busyRef.current) return
    flush()
    const index = current
    const values: Record<string, string> = {}
    for (const field of step.fields ?? []) {
      const value = (inputsRef.current[field.name] ?? savedValue(view, field)).trim()
      // A blank is left out: main then keeps what the env file already has.
      if (value) values[field.name] = value
    }
    const failedIn = (next: WizardView): Set<string> => {
      const now = next.definition.steps.find((s) => s.id === step.id)
      return new Set(now ? failedWrites(next, now).map((w) => w.name) : [])
    }
    busyRef.current = true
    setBusy('complete')
    setStepError(null)
    request(
      window.orbital.wizardComplete(wizardId, step.id, values),
      // Something didn't save: stay on the step, where it says what and why, rather than move on past it.
      (next) => (failedIn(next).size > 0 ? applyPatch(next, { current: index }) : next)
    )
      .then(
        (next) => {
          const failed = failedIn(next)
          // What was saved needs typing no more. A value whose write failed is kept, so saving again is one click.
          setInputs((all) => {
            const rest = { ...all }
            for (const field of step.fields ?? []) if (!failed.has(field.name)) delete rest[field.name]
            return rest
          })
          setMoved((n) => n + 1)
          if (failed.size > 0 && next.state.current !== index) patch({ current: index })
        },
        (err: unknown) => setStepError({ stepId: step.id, message: cleanIpcError(err) || 'The step could not be completed.' })
      )
      .finally(() => {
        busyRef.current = false
        setBusy(null)
      })
  }

  const skip = (): void => {
    if (!step || busyRef.current) return
    flush()
    busyRef.current = true
    setBusy('skip')
    setStepError(null)
    request(window.orbital.wizardSkip(wizardId, step.id))
      .then(
        () => setMoved((n) => n + 1),
        (err: unknown) => setStepError({ stepId: step.id, message: cleanIpcError(err) || 'The step could not be skipped.' })
      )
      .finally(() => {
        busyRef.current = false
        setBusy(null)
      })
  }

  return (
    <WizardFrame panels={panels} active={active}>
      <div className="flex h-full min-h-0 flex-col @[760px]:flex-row">
        <Outline view={view} disabled={!!busy} onGo={go} />
        <section ref={pageRef} aria-label={view.definition.title} className="@container flex min-h-0 min-w-0 flex-1 flex-col">
          {problem !== null && (
            <div role="alert" className="flex flex-none items-start gap-2 border-b border-line bg-red/10 px-3 py-2 text-[12px] leading-[1.45] text-red-2">
              <TriangleAlert size={13} strokeWidth={1.75} aria-hidden className="mt-[2px] flex-none" />
              <span className="allow-select min-w-0 flex-1 break-words">Your progress could not be saved. {problem}</span>
              <button type="button" aria-label="Dismiss" title="Dismiss" onClick={() => setProblem(null)} className={ICON_BTN}>
                <X size={13} strokeWidth={1.5} />
              </button>
            </div>
          )}
          {step ? (
            <StepPage
              // Keyed by step: each has its own controls and its own "tried to complete" state.
              key={step.id}
              tabId={tabId}
              view={view}
              index={current}
              inputs={Object.fromEntries((step.fields ?? []).map((f) => [f.name, inputs[f.name] ?? savedValue(view, f)]))}
              notes={notesDraft[step.id] ?? view.state.steps[step.id]?.notes ?? ''}
              busy={busy}
              error={stepError?.stepId === step.id ? stepError.message : null}
              onInput={onInput}
              onNotes={(text) => onNotes(step.id, text)}
              onFlush={flush}
              onPatchStep={(change) => patch({ step: { id: step.id, ...change } })}
              onGo={go}
              onComplete={complete}
              onSkip={skip}
              onRunCommand={panels.runCommand}
              onStuck={() => panels.askChat(`I'm stuck on step ${current + 1}, "${step.title}". `)}
            />
          ) : current === -1 ? (
            <OpeningPage tabId={tabId} view={view} onGo={go} />
          ) : (
            <SummaryPage
              view={view}
              wizardId={wizardId}
              onGo={go}
              onReopen={() => {
                setMoved((n) => n + 1)
                patch({ reopen: true })
              }}
            />
          )}
          <TerminalDock panels={panels} active={active} />
        </section>
      </div>
    </WizardFrame>
  )
}
