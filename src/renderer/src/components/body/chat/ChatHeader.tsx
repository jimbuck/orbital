import { useState, type ComponentType, type JSX } from 'react'
import { Brain, FoldVertical, Gauge, MessagesSquare, Sparkles, Search, ShieldAlert, ShieldCheck, ShieldQuestion, Map as MapIcon, Square, SquareTerminal } from 'lucide-react'
import type { ChatSessionInfo, EffortLevel, PermissionMode, RateLimitInfo } from '@shared/chat'
import { fireAndForget } from '@renderer/lib/bridge'
import { useChat } from '@renderer/lib/chatStore'
import { shortcutLabel } from '@renderer/lib/platform'
import { Spinner } from '@renderer/lib/status'
import { ClaudeIcon, CodexIcon, CursorIcon, type BrandIconProps } from '../../icons'
import { costLabel, duration } from './Conversation'
import { FOCUS, ICON_BTN, Picker, type PickerOption } from './ui'
import { switchAgentView } from './viewSwitch'

/**
 * The status bar under a conversation: which agent this is, the two choices that
 * shape how it works (model, permission mode), how much room is left, and the
 * way back to the terminal.
 *
 * Everything is gated on the session's `capabilities`, never on the agent's
 * name: a driver that cannot change model simply has no model picker.
 */

const PROVIDER_ICON: Record<string, ComponentType<BrandIconProps>> = {
  claude: ClaudeIcon,
  codex: CodexIcon,
  cursor: CursorIcon
}

export function ProviderIcon({ provider, ...props }: BrandIconProps & { provider: string | undefined }): JSX.Element {
  const Icon = (provider && PROVIDER_ICON[provider]) || MessagesSquare
  return <Icon {...props} />
}

const MODES: (PickerOption<PermissionMode> & { Icon: ComponentType<BrandIconProps> })[] = [
  { value: 'default', label: 'Ask first', description: 'Asks before it edits a file or runs a command.', Icon: ShieldQuestion },
  {
    value: 'acceptEdits',
    label: 'Accept edits',
    description: 'Edits files without asking. Still asks before commands.',
    tone: 'accent',
    Icon: ShieldCheck
  },
  { value: 'plan', label: 'Plan only', description: 'Reads and proposes a plan. Changes nothing until you approve it.', tone: 'purple', Icon: MapIcon },
  {
    value: 'auto',
    label: 'Auto',
    description: 'A classifier approves safe actions and blocks risky ones. Asks you only when it can’t tell.',
    tone: 'accent',
    Icon: Sparkles
  },
  {
    value: 'bypassPermissions',
    label: 'Skip permissions',
    description: 'Runs everything without asking. Use it only where a mistake is cheap.',
    tone: 'amber',
    Icon: ShieldAlert
  }
]

const EFFORT: Record<EffortLevel, { label: string; description: string }> = {
  low: { label: 'Low', description: 'Quick answers with little thinking. Fastest and cheapest.' },
  medium: { label: 'Medium', description: 'Some thinking. A balance of speed and depth.' },
  high: { label: 'High', description: 'Thinks things through. Slower and uses more tokens.' },
  xhigh: { label: 'Extra high', description: 'Thinks harder than high, for tricky problems.' },
  max: { label: 'Max', description: 'As much thinking as the model allows. For this session only.' }
}

/** The "model default" entry of the effort picker; picking it clears the override. */
const DEFAULT_EFFORT = 'default'

const WINDOW_LABEL: Record<string, [short: string, long: string]> = {
  five_hour: ['5h', '5-hour window'],
  seven_day: ['7d', '7-day window'],
  seven_day_opus: ['7d', '7-day Opus window'],
  seven_day_sonnet: ['7d', '7-day Sonnet window']
}

function count(n: number | undefined): string {
  if (n === undefined) return 'unknown'
  return n >= 1000 ? `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k` : String(n)
}

function resetText(rate: RateLimitInfo): string | null {
  if (!rate.resetsAt) return null
  const at = new Date(rate.resetsAt * 1000)
  const sameDay = at.toDateString() === new Date().toDateString()
  return sameDay
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

/** A 4px bar. Quiet until it matters: neutral, then amber past 70%, red past 90%. */
function Bar({ label, fraction }: { label: string; fraction: number }): JSX.Element {
  const pct = Math.max(0, Math.min(1, fraction))
  const fill = pct >= 0.9 ? 'bg-red' : pct >= 0.7 ? 'bg-amber' : 'bg-dim'
  return (
    <span className="flex items-center gap-1">
      <span className="font-mono text-[10px] text-faint">{label}</span>
      <span className="relative block h-1 w-[30px] overflow-hidden rounded-full bg-line-strong">
        <span className={`absolute inset-y-0 left-0 rounded-full ${fill}`} style={{ width: `${Math.max(pct * 100, pct > 0 ? 6 : 0)}%` }} />
      </span>
    </span>
  )
}

function Row({ term, children }: { term: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="contents">
      <dt className="text-muted">{term}</dt>
      <dd className="allow-select m-0 min-w-0 break-words text-text-2">{children}</dd>
    </div>
  )
}

/**
 * How full the context window is and how much of the plan's usage window is
 * spent, as two small bars; the numbers behind them one click away.
 */
function UsageMeter({ session }: { session: ChatSessionInfo }): JSX.Element {
  const [open, setOpen] = useState(false)
  const usage = session.lastTurnUsage
  const rate = session.rateLimit
  const ctx = usage?.contextTokens !== undefined && usage.contextWindow ? usage.contextTokens / usage.contextWindow : null
  const windowLabel = rate?.type ? (WINDOW_LABEL[rate.type] ?? [rate.type, rate.type]) : ['plan', 'Usage window']
  const limited = rate?.status === 'rejected'
  const warned = rate?.status === 'allowed_warning'
  const reset = rate ? resetText(rate) : null
  const cost = costLabel(usage, session.billing)
  const subscription = session.billing !== 'api-key'

  return (
    <div className="relative flex flex-none items-center">
      <button
        type="button"
        aria-label="Usage and session details"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Usage and session details"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-6 items-center gap-2 rounded-[6px] px-1.5 hover:bg-hover ${FOCUS}`}
      >
        {limited ? (
          <span className="text-[11px] font-semibold text-red-2">Limit reached{reset ? `, resets ${reset}` : ''}</span>
        ) : (
          <>
            {ctx !== null && <Bar label="ctx" fraction={ctx} />}
            {rate?.utilization !== undefined && <Bar label={windowLabel[0]} fraction={rate.utilization} />}
            {warned && rate?.utilization === undefined && <span className="text-[11px] font-semibold text-amber-2">Near limit</span>}
            {ctx === null && rate?.utilization === undefined && !warned && <Gauge size={13} strokeWidth={1.5} className="text-muted" />}
          </>
        )}
        {cost && <span className="hidden font-mono text-[10.5px] text-faint @[620px]:inline">{cost}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            role="dialog"
            aria-label="Usage and session details"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setOpen(false)
              }
            }}
            className="absolute bottom-7 right-0 z-[41] w-[300px] rounded-card border border-line-strong bg-elev p-3 elev-menu"
          >
            <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[11.5px] leading-[1.45]">
              <Row term="Context">
                {ctx !== null
                  ? `${count(usage?.contextTokens)} of ${count(usage?.contextWindow)} tokens (${Math.round(ctx * 100)}%)`
                  : 'Known after the first turn'}
              </Row>
              {rate && (
                <Row term={windowLabel[1]}>
                  <span className={limited ? 'text-red-2' : warned ? 'text-amber-2' : ''}>
                    {limited ? 'Limit reached' : warned ? 'Close to the limit' : 'Within the limit'}
                  </span>
                  {rate.utilization !== undefined && `, ${Math.round(rate.utilization * 100)}% used`}
                  {reset && `, resets ${reset}`}
                </Row>
              )}
              {usage && (
                <Row term="Last turn">
                  {count(usage.inputTokens)} in, {count(usage.outputTokens)} out
                  {usage.cacheReadTokens !== undefined && `, ${count(usage.cacheReadTokens)} from cache`}
                  {usage.durationMs !== undefined && `, ${duration(usage.durationMs)}`}
                </Row>
              )}
              {cost && (
                <Row term="Cost">
                  {cost}
                  {subscription && <span className="block text-muted">An estimate at API prices. Your plan covers this turn.</span>}
                </Row>
              )}
              <Row term="Billing">
                {session.billing === 'subscription'
                  ? 'Subscription'
                  : session.billing === 'api-key'
                    ? `API key${session.apiKeyLast4 ? ` ending ${session.apiKeyLast4}` : ''}`
                    : 'Not known'}
              </Row>
              {session.version && <Row term="CLI version">{session.version}</Row>}
              {session.sessionId && (
                <Row term="Session">
                  <span className="font-mono text-[10.5px]">{session.sessionId}</span>
                </Row>
              )}
            </dl>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * The picker option a session's model is. The CLI reports the resolved id
 * (`claude-haiku-5-5`) where the options are aliases (`haiku`, labelled
 * "Haiku 5.5"), so an id with no exact match is matched by its name: the
 * longest option label it starts with.
 */
export function matchModelOption(model: string | undefined, options: { value: string; label: string }[]): string | undefined {
  // Nothing picked yet (before the first turn): the agent runs its default.
  if (!model) return options.find((o) => o.value === 'default')?.value
  if (options.some((o) => o.value === model)) return model
  const words = (s: string): string => s.toLowerCase().replace(/^claude[-\s]/, '').replace(/[^a-z0-9]+/g, ' ').trim()
  const id = `${words(model)} `
  let best: { value: string; len: number } | undefined
  for (const o of options) {
    const name = words(o.label)
    if (name && id.startsWith(`${name} `) && name.length > (best?.len ?? 0)) best = { value: o.value, len: name.length }
  }
  return best?.value ?? model
}

export function ChatHeader({
  tabId,
  agentName,
  provider,
  onFind,
  canSwitchView = true
}: {
  tabId: string
  agentName: string
  provider: string | undefined
  onFind: () => void
  /** Offer the switch to the terminal view (not for a chat embedded in another tab). */
  canSwitchView?: boolean
}): JSX.Element {
  const session = useChat(tabId, (s) => s?.session)
  const running = useChat(tabId, (s) => s?.turn?.state === 'running')
  const caps = session?.capabilities
  const mode = session?.permissionMode
  const offered = session?.permissionModes
  const modeOptions = MODES.filter((m) => (offered ? offered.includes(m.value) : m.value !== 'auto')).filter(
    (m) => m.value !== 'plan' || caps?.planMode
  )
  const ModeIcon = MODES.find((m) => m.value === mode)?.Icon ?? ShieldQuestion
  const models = session?.models ?? []
  const modelValue = matchModelOption(session?.model, models.map((m) => ({ value: m.id, label: m.label })))
  const efforts = models.find((m) => m.id === modelValue)?.efforts ?? []
  const effortOptions = [
    { value: DEFAULT_EFFORT, label: 'Default effort', description: 'Whatever this model uses unless told otherwise.' },
    ...efforts.map((e) => ({ value: e, ...EFFORT[e] }))
  ]
  const canCompact = session?.state === 'ready' && !!session.commands?.some((c) => c.name === 'compact')

  return (
    <div className="flex h-8 flex-none items-center gap-1 border-t border-line bg-rail pl-3 pr-1.5">
      <ProviderIcon provider={provider ?? session?.provider} size={13} className="flex-none text-text-3" />
      <span className="mr-1 hidden min-w-0 max-w-[160px] truncate text-[12px] font-semibold text-text-2 @[340px]:inline">{agentName}</span>
      {session?.state === 'starting' && (
        <span className="flex flex-none items-center gap-1.5 text-[11px] text-muted">
          <Spinner className="text-[10px] text-working" />
          <span className="hidden @[480px]:inline">Starting</span>
        </span>
      )}
      {session?.state === 'ended' && <span className="flex-none text-[11px] text-muted">Session ended</span>}
      {session?.state === 'error' && <span className="flex-none text-[11px] font-semibold text-red-2">Session stopped</span>}

      {caps?.setModel && models.length > 0 && (
        <Picker
          ariaLabel="Model"
          value={modelValue}
          fallbackLabel={session?.model ?? 'Default model'}
          options={models.map((m) => ({ value: m.id, label: m.label, description: m.description }))}
          onPick={(id) => fireAndForget(window.orbital.chatSetModel(tabId, id))}
        />
      )}
      {!caps?.setModel && session?.model && <span className="flex-none px-1.5 text-[11.5px] text-muted">{session.model}</span>}

      {caps?.setEffort && efforts.length > 0 && (
        <Picker
          ariaLabel="Effort"
          value={session?.effort ?? DEFAULT_EFFORT}
          fallbackLabel={session?.effort ? EFFORT[session.effort].label : 'Effort'}
          icon={<Brain size={12} strokeWidth={1.75} className="flex-none" />}
          hideLabelWhenNarrow
          options={effortOptions}
          onPick={(next) =>
            fireAndForget(window.orbital.chatSetEffort(tabId, next === DEFAULT_EFFORT ? null : (next as EffortLevel)))
          }
        />
      )}

      {caps?.setPermissionMode && (
        <Picker
          ariaLabel="Permission mode"
          value={mode}
          fallbackLabel="Permissions"
          icon={<ModeIcon size={12} strokeWidth={1.75} className="flex-none" />}
          hideLabelWhenNarrow
          options={modeOptions}
          onPick={(next) => fireAndForget(window.orbital.chatSetPermissionMode(tabId, next))}
        />
      )}

      <div className="min-w-0 flex-1" />

      {session && <UsageMeter session={session} />}

      {canCompact && (
        <button
          type="button"
          disabled={running}
          onClick={() => fireAndForget(window.orbital.chatSend(tabId, { text: '/compact' }))}
          aria-label="Compact conversation"
          title={running ? 'Compact conversation (after this reply)' : 'Compact conversation: summarize it to free up context'}
          className={`${ICON_BTN} disabled:opacity-40`}
        >
          <FoldVertical size={13} strokeWidth={1.5} />
        </button>
      )}

      {running && caps?.interrupt && (
        <button
          type="button"
          onClick={() => fireAndForget(window.orbital.chatInterrupt(tabId))}
          title="Stop the agent"
          className={`flex h-6 flex-none items-center gap-1.5 rounded-[6px] px-1.5 text-[11.5px] font-semibold text-text-2 hover:bg-red/10 hover:text-red-2 ${FOCUS}`}
        >
          <Square size={9} strokeWidth={0} className="fill-current" />
          <span className="hidden @[420px]:inline">Stop</span>
          <span className="sr-only @[420px]:hidden">Stop</span>
        </button>
      )}

      <button
        type="button"
        onClick={onFind}
        aria-label="Find in conversation"
        title={shortcutLabel('Find in conversation (Ctrl+F)')}
        className={ICON_BTN}
      >
        <Search size={13} strokeWidth={1.5} />
      </button>

      {canSwitchView && caps?.terminalView !== false && (
        <div role="group" aria-label="View" className="ml-0.5 flex flex-none items-center rounded-[7px] border border-line-2 p-[1px]">
          <span
            aria-current="true"
            title="Chat view"
            className="flex h-[20px] w-[24px] items-center justify-center rounded-[5px] bg-accent/15 text-blue"
          >
            <MessagesSquare size={12} strokeWidth={1.75} />
            <span className="sr-only">Chat view (current)</span>
          </span>
          <button
            type="button"
            onClick={() => void switchAgentView(tabId, 'terminal')}
            aria-label="Switch to terminal view"
            title="Switch to terminal view (same session)"
            className={`flex h-[20px] w-[24px] items-center justify-center rounded-[5px] text-muted hover:bg-hover hover:text-text ${FOCUS}`}
          >
            <SquareTerminal size={12} strokeWidth={1.5} />
          </button>
        </div>
      )}
    </div>
  )
}
