import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { AgentSetupStatus, AgentView, ApiKeyStatus } from '@shared/chat'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import { SegmentedControl, type SegmentedOption } from '../SegmentedControl'
import { fieldLabel } from './ModalRoot'

/**
 * The chat view's settings: what one agent profile needs before its tabs can
 * open as a conversation, and which view a new agent tab starts in.
 *
 * Two rules from the integration policy shape this file (PROPOSAL.md, "The
 * subscription question"):
 *
 *  - Orbital never offers a sign-in. A profile that is logged out is shown the
 *    command to run in a terminal, and that is all; there is no login button
 *    here and there must never be one.
 *  - An API key is a first-class way to run, not a fallback, so it sits beside
 *    the status instead of behind it. The renderer never holds a stored key:
 *    main hands back "set" and its last four characters, nothing more.
 */

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** A compact secondary button, for actions inside a profile card. The ink is separate so a variant sets its own. */
const smallBtnBase =
  'inline-flex flex-none items-center justify-center gap-1.5 rounded-btn border border-line-2 bg-hover px-2.5 py-[5px] ' +
  `text-[11.5px] font-semibold hover:bg-panel-2 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`
const smallBtn = `${smallBtnBase} text-text-2`
const dangerBtn = `${smallBtnBase} text-red-2`

/** The guidance a logged-out profile is given. Policy fixes the wording: a command to run, never a flow. */
export const LOGIN_GUIDANCE = 'Run `claude` and `/login` in a terminal'

type Stage = AgentSetupStatus['stage']

/** How each outcome is badged. Amber is "you can fix this"; red is reserved for a check that broke. */
const STAGE_BADGE: Record<Stage, { label: string; tone: string }> = {
  ok: { label: 'Ready', tone: 'bg-green/15 text-green-2' },
  missing: { label: 'Not installed', tone: 'bg-amber/15 text-amber-2' },
  logged_out: { label: 'Signed out', tone: 'bg-amber/15 text-amber-2' },
  rate_limited: { label: 'Rate limited', tone: 'bg-amber/15 text-amber-2' },
  timeout: { label: 'Timed out', tone: 'bg-amber/15 text-amber-2' },
  failed: { label: 'Check failed', tone: 'bg-red/15 text-red-2' },
  unsupported: { label: 'Not available', tone: 'bg-hover text-dim' }
}

/** "Subscription (Max)" / "API key …ab12", or null when the check could not tell. */
export function billingLabel(status: Pick<AgentSetupStatus, 'billing' | 'subscriptionType' | 'apiKeyLast4'>): string | null {
  if (status.billing === 'api-key') return status.apiKeyLast4 ? `API key …${status.apiKeyLast4}` : 'API key'
  if (status.billing === 'subscription') {
    const plan = status.subscriptionType?.trim()
    return plan ? `Subscription (${plan.charAt(0).toUpperCase()}${plan.slice(1)})` : 'Subscription'
  }
  return null
}

/** Main writes commands in backticks; show those spans as code. */
function withCode(text: string): ReactNode[] {
  return text.split('`').map((part, i) =>
    i % 2 === 1 ? (
      <code key={i} className="rounded-chip bg-hover px-1 py-px font-mono text-[11px] text-text-2">
        {part}
      </code>
    ) : (
      part
    )
  )
}

/**
 * Chat readiness for one saved agent profile, and its optional API key.
 *
 * Renders nothing for a profile whose agent has no chat at all (the check
 * answers `unsupported`): a card for an agent that cannot chat has nothing to
 * set up, and a panel saying so on every one of them would be noise.
 */
export function AgentChatPanel({ agentId, provider }: { agentId: string; provider: string }): JSX.Element | null {
  const [status, setStatus] = useState<AgentSetupStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [checkError, setCheckError] = useState<string | null>(null)
  // Guards a slow check (it makes a real call, about three seconds) from
  // landing on a panel that has since moved to another profile or gone.
  const runRef = useRef(0)

  const check = useCallback(
    (refresh: boolean): void => {
      const run = ++runRef.current
      setChecking(true)
      setCheckError(null)
      window.orbital
        .agentSetupCheck(agentId, refresh)
        .then((next) => {
          if (runRef.current === run) setStatus(next)
        })
        .catch((err: unknown) => {
          if (runRef.current === run) setCheckError(cleanIpcError(err) || 'The setup check could not be run.')
        })
        .finally(() => {
          if (runRef.current === run) setChecking(false)
        })
    },
    [agentId]
  )

  /** Disown whatever check is in flight: its answer is for a panel that has moved on. */
  const abandon = useCallback((): void => {
    runRef.current++
  }, [])

  useEffect(() => {
    setStatus(null)
    check(false)
    // Main also announces every finished check, including ones something else
    // started (a chat tab opening, a key change in another window).
    const unsubscribe = window.orbital.onAgentSetupStatus((next) => {
      if (next.agentId === agentId) setStatus(next)
    })
    return () => {
      abandon()
      unsubscribe()
    }
  }, [agentId, check, abandon])

  const isClaude = provider === 'claude'
  if (!isClaude && (!status || status.stage === 'unsupported')) return null

  const badge = status ? STAGE_BADGE[status.stage] : null
  const billing = status ? billingLabel(status) : null
  // Main's own message already carries the command whenever it applies; this
  // only covers a logged-out result that somehow arrives without it.
  const needsLoginHint =
    status?.stage === 'logged_out' && !status.apiKeyLast4 && !status.message.includes('/login')

  return (
    <div className="mt-3 rounded-card border border-line-2 bg-bg/40 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-text-2">
            Chat
            {!isClaude && (
              <span className="rounded-chip bg-hover px-1.5 py-0.5 text-[10px] font-bold text-dim">Experimental</span>
            )}
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-text-3 text-pretty">
            {isClaude
              ? 'Agent tabs for this profile can open as a conversation instead of a terminal: the same CLI, the same sign-in, the same session.'
              : 'Chat for this agent is experimental. The terminal view stays one click away on every tab.'}
          </p>
        </div>
        <span
          aria-live="polite"
          className={`mt-0.5 inline-flex flex-none items-center gap-1.5 rounded-chip px-2 py-0.5 text-[10px] font-bold ${
            checking || !badge ? 'bg-hover text-dim' : badge.tone
          }`}
        >
          {checking && <Spinner className="text-[10px]" />}
          {checking ? 'Checking…' : (badge?.label ?? 'Unknown')}
        </span>
      </div>

      <div className="mt-3 flex items-start justify-between gap-3">
        <div className="min-w-0 text-[11.5px] leading-relaxed">
          {status ? (
            <p className={`text-pretty ${status.ok ? 'text-text-3' : 'text-text-2'}`}>{withCode(status.message)}</p>
          ) : checkError ? null : (
            <p className="text-dim">Checking the CLI, its sign-in and a test call. This takes a few seconds.</p>
          )}
          {needsLoginHint && <p className="mt-1 text-text-2">{withCode(`${LOGIN_GUIDANCE}, then check again.`)}</p>}
          {checkError && (
            <p role="alert" className="text-red-2">
              {checkError}
            </p>
          )}
          {status && (status.version || billing) && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
              {status.version && (
                <>
                  <dt className="text-dim">Version</dt>
                  <dd className="font-mono text-text-3">{status.version}</dd>
                </>
              )}
              {billing && (
                <>
                  <dt className="text-dim">Billing</dt>
                  <dd className="text-text-3">{billing}</dd>
                </>
              )}
            </dl>
          )}
        </div>
        <button type="button" className={smallBtn} onClick={() => check(true)} disabled={checking}>
          <RefreshCw size={12} strokeWidth={1.5} className={checking ? 'animate-spin' : ''} aria-hidden />
          Check again
        </button>
      </div>

      {isClaude && <ApiKeyField agentId={agentId} onChanged={() => check(true)} />}
    </div>
  )
}

/**
 * A profile's Console API key: set it, replace it, remove it.
 *
 * The typed key lives in this component only until Save is pressed and is
 * dropped the moment main has it. What comes back is never the key.
 */
function ApiKeyField({ agentId, onChanged }: { agentId: string; onChanged: () => void }): JSX.Element | null {
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const inputId = useId()
  const noteId = useId()

  useEffect(() => {
    let live = true
    setKeyStatus(null)
    setDraft('')
    setError(null)
    setConfirmRemove(false)
    void window.orbital
      .agentApiKeyStatus(agentId)
      .then((s) => live && setKeyStatus(s))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [agentId])

  const write = async (key: string | null): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setKeyStatus(await window.orbital.agentSetApiKey(agentId, key))
      setDraft('')
      setConfirmRemove(false)
      // Main only drops its cached readiness on a key change; the fresh check
      // (which is what shows the new billing) is asked for here.
      onChanged()
    } catch (err) {
      // Main's refusals are written for the user (a subscription token, a
      // malformed key), so they are shown as they are.
      setError(cleanIpcError(err) || "The key couldn't be saved.")
    } finally {
      setBusy(false)
    }
  }

  if (!keyStatus) return null

  const heading = (
    <label className={`${fieldLabel} block`} htmlFor={keyStatus.unavailable ? undefined : inputId}>
      API key <span className="font-normal text-faint">· optional, from the Anthropic Console</span>
    </label>
  )

  // Nowhere safe to keep a key, so there is nothing to type one into.
  if (keyStatus.unavailable) {
    return (
      <div className="mt-3.5 border-t border-line pt-3">
        {heading}
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-dim text-pretty">
          This system has no secure key storage, so Orbital can&apos;t store an API key here. Chat uses this
          profile&apos;s Claude Code login.
        </p>
      </div>
    )
  }

  const typed = draft.trim()
  return (
    <div className="mt-3.5 border-t border-line pt-3">
      {heading}
      <div className="mt-1.5 flex items-center gap-2">
        <input
          id={inputId}
          type="password"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed && !busy) void write(typed)
          }}
          placeholder={keyStatus.set ? 'Paste a new key to replace it' : 'sk-ant-api…'}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={noteId}
          aria-invalid={error ? true : undefined}
          className={`min-w-0 flex-1 rounded-btn border border-line-2 bg-bg px-2.5 py-[6px] font-mono text-[12px] text-text-2 placeholder:font-sans placeholder:text-faint focus:border-accent/40 ${FOCUS}`}
        />
        <button type="button" className={smallBtn} onClick={() => void write(typed)} disabled={!typed || busy}>
          {keyStatus.set ? 'Replace key' : 'Save key'}
        </button>
      </div>

      {keyStatus.set && (
        <div className="mt-2 flex min-h-[26px] items-center justify-between gap-3 text-[11.5px]">
          <span className="text-text-3">
            <span className="font-semibold text-green-2">set</span> · ends{' '}
            <span className="font-mono text-text-2">{keyStatus.last4 ?? '????'}</span>
          </span>
          {confirmRemove ? (
            <span className="flex items-center gap-2">
              <span className="text-dim">Remove this key?</span>
              <button type="button" className={smallBtn} onClick={() => setConfirmRemove(false)} disabled={busy}>
                Keep
              </button>
              <button type="button" className={dangerBtn} onClick={() => void write(null)} disabled={busy}>
                Remove key
              </button>
            </span>
          ) : (
            <button type="button" className={smallBtn} onClick={() => setConfirmRemove(true)} disabled={busy}>
              Remove
            </button>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 text-[11.5px] leading-relaxed text-red-2 text-pretty">
          {error}
        </p>
      )}
      <p id={noteId} className="mt-2 text-[11px] leading-relaxed text-dim text-pretty">
        A key takes precedence over this profile&apos;s Claude Code login and is billed to your Console account. It
        is stored encrypted on this machine.
      </p>
    </div>
  )
}

const VIEW_OPTIONS: readonly SegmentedOption<AgentView>[] = [
  { value: 'chat', label: 'Chat' },
  { value: 'terminal', label: 'Terminal' }
]

/** Which view a new agent tab starts in. A working copy of the modal's, saved with the rest. */
export function AgentDefaultViewRow({
  value,
  onChange
}: {
  value: AgentView
  onChange: (value: AgentView) => void
}): JSX.Element {
  const hintId = useId()
  return (
    <div className="mt-3 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[12.5px] text-text-2">New agent tabs open in</div>
        <div id={hintId} className="mt-px text-[11px] text-dim text-pretty">
          A profile that can&apos;t chat yet opens in the terminal and says why. Either view can be switched per tab.
        </div>
      </div>
      <SegmentedControl
        label="Default view for new agent tabs"
        options={VIEW_OPTIONS}
        value={value}
        onChange={onChange}
        describedBy={hintId}
        className="flex-none"
      />
    </div>
  )
}
