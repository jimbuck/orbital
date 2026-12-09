import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { Check, Copy, GitBranch, Pencil, Trash2 } from 'lucide-react'
import type { ChatImage } from '@shared/chat'
import { addToComposer } from './Composer'
import { ICON_BTN } from './ui'

/**
 * The row of actions under a message: Copy on every message, Fork on a
 * finished reply, Edit and Delete on a message you stopped.
 *
 * The row sits on a line of its own under the message, never over the text,
 * and is always there (its buttons fade in on hover or keyboard focus), so
 * hovering moves nothing. A failure is said on the row itself, briefly: the
 * app has no notification area for it to go to.
 */

/** How long "Copied" and an error stay on the row. */
const COPIED_MS = 1200
const ERROR_MS = 6000

const HIDDEN_UNTIL_HOVER = 'opacity-0 focus-visible:opacity-100'

function useTimedFlag<T>(ms: number): [T | null, (v: T) => void] {
  const [value, setValue] = useState<T | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const set = (v: T): void => {
    clearTimeout(timer.current)
    setValue(v)
    timer.current = setTimeout(() => setValue(null), ms)
  }
  return [value, set]
}

function ActionButton({
  label,
  title,
  onClick,
  disabled,
  reveal,
  children
}: {
  label: string
  title?: string
  onClick: () => void
  disabled?: boolean
  /** The group-hover class that shows it (the message's group). */
  reveal: string
  children: ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      className={`${HIDDEN_UNTIL_HOVER} ${reveal} ${ICON_BTN}`}
    >
      {children}
    </button>
  )
}

function why(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  // Electron wraps a rejected handler as "Error invoking remote method '<channel>': Error: <message>".
  return message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')
}

/** The row, with what its async actions share: one at a time, and a place to say a failure. */
function ActionRow({ children }: { children: (run: (work: () => Promise<void>) => void, busy: boolean) => ReactNode }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useTimedFlag<string>(ERROR_MS)
  const run = (work: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    work()
      .catch((err: unknown) => setError(why(err)))
      .finally(() => setBusy(false))
  }
  return (
    <div data-find-skip className="-mb-1 flex h-6 items-center justify-end gap-0.5">
      {error && (
        <span role="alert" className="mr-1 min-w-0 truncate text-[11px] text-red-2" title={error}>
          {error}
        </span>
      )}
      {children(run, busy)}
    </div>
  )
}

function CopyButton({ text, label, reveal }: { text: string; label: string; reveal: string }): JSX.Element {
  const [copied, setCopied] = useTimedFlag<true>(COPIED_MS)
  return (
    <ActionButton
      label={label}
      title={`${label} as markdown`}
      reveal={reveal}
      onClick={() => {
        window.orbital.writeClipboard(text)
        setCopied(true)
      }}
    >
      {copied ? <Check size={13} strokeWidth={1.75} className="text-green" /> : <Copy size={13} strokeWidth={1.5} />}
    </ActionButton>
  )
}

const USER_REVEAL = 'group-hover/user:opacity-100'
const REPLY_REVEAL = 'group-hover/msg:opacity-100'

/** Under a message you sent: Copy, and for a stopped one, Edit and Delete. */
export function UserMessageActions({
  tabId,
  itemId,
  text,
  takeBack
}: {
  tabId: string
  itemId: string
  text: string
  /** Edit and Delete apply: this is the message the last (stopped) turn ran on. */
  takeBack: boolean
}): JSX.Element {
  const rewind = (): Promise<{ text: string; images?: ChatImage[] }> => window.orbital.chatRewind(tabId, itemId)
  return (
    <ActionRow>
      {(run, busy) => (
        <>
          {text && <CopyButton text={text} label="Copy message" reveal={USER_REVEAL} />}
          {takeBack && (
            <>
              <ActionButton
                label="Edit message"
                title="Edit: take this message back into the composer"
                reveal={USER_REVEAL}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const taken = await rewind()
                    addToComposer(tabId, taken.text, taken.images)
                  })
                }
              >
                <Pencil size={13} strokeWidth={1.5} />
              </ActionButton>
              <ActionButton
                label="Delete message"
                title="Delete: remove this message from the conversation"
                reveal={USER_REVEAL}
                disabled={busy}
                onClick={() => run(async () => void (await rewind()))}
              >
                <Trash2 size={13} strokeWidth={1.5} />
              </ActionButton>
            </>
          )}
        </>
      )}
    </ActionRow>
  )
}

/** Under a reply: Copy, and Fork when the agent supports it. */
export function ReplyActions({
  tabId,
  itemId,
  markdown,
  canFork
}: {
  tabId: string
  itemId: string
  markdown: string
  canFork: boolean
}): JSX.Element {
  return (
    <ActionRow>
      {(run, busy) => (
        <>
          {canFork && (
            <ActionButton
              label="Fork from here"
              title="Fork: carry on from this reply in a new tab"
              reveal={REPLY_REVEAL}
              disabled={busy}
              onClick={() => run(async () => void (await window.orbital.chatFork(tabId, itemId)))}
            >
              <GitBranch size={13} strokeWidth={1.5} />
            </ActionButton>
          )}
          {markdown.trim() && <CopyButton text={markdown} label="Copy message" reveal={REPLY_REVEAL} />}
        </>
      )}
    </ActionRow>
  )
}
