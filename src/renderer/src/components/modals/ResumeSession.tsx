import { useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { History, Search, X } from 'lucide-react'
import type { ResumableSession } from '@shared/chat'
import { useStore } from '@renderer/store'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import { shortcutLabel } from '@renderer/lib/platform'
import { ProviderIcon } from '../body/chat/ChatHeader'

/** modalData for the Resume Session picker. */
export interface ResumeSessionData {
  worktreeId: string
  /** Where the reopened tab goes; null for the worktree's first pane. */
  paneId: string | null
}

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** "just now", "12m ago", "3h ago", "4d ago", then the date. */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 14) return `${d}d ago`
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** The line under a session's title. */
export function sessionMeta(s: ResumableSession, now = Date.now()): string {
  const parts = [s.agentName]
  if (s.source === 'closed') {
    if (s.messages) parts.push(`${s.messages} message${s.messages === 1 ? '' : 's'}`)
    parts.push(`closed ${ago(s.at, now)}`)
  } else {
    if (s.branch) parts.push(s.branch)
    if (s.size !== undefined) parts.push(bytes(s.size))
    parts.push(ago(s.at, now))
  }
  return parts.join(' · ')
}

/**
 * Pick a conversation to carry on: the worktree's closed chats first, then
 * Claude's other sessions in its folder (started in a terminal, or closed
 * before Orbital kept them). Type to filter; Enter or a click reopens one.
 */
export default function ResumeSession(): JSX.Element {
  const data = useStore((s) => s.modalData) as ResumeSessionData | null
  const closeModal = useStore((s) => s.closeModal)
  const worktree = useStore((s) => s.worktrees.find((w) => w.id === data?.worktreeId))
  const [list, setList] = useState<ResumableSession[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!data) return
    let live = true
    window.orbital
      .listResumableSessions(data.worktreeId)
      .then((l) => live && setList(l))
      .catch((err: unknown) => live && setError(cleanIpcError(err)))
    return () => {
      live = false
    }
  }, [data])

  // Claude names sessions in the background as the list is shown: each name replaces its title as it lands.
  useEffect(
    () =>
      window.orbital.onSessionNamed(({ key, title }) =>
        setList((cur) => cur?.map((s) => (s.key === key ? { ...s, title } : s)) ?? cur)
      ),
    []
  )

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!list) return []
    return q ? list.filter((s) => `${s.title} ${s.agentName} ${s.branch ?? ''}`.toLowerCase().includes(q)) : list
  }, [list, query])

  useEffect(() => setAt(0), [query])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [at])

  if (!data) return <></>

  const resume = (s: ResumableSession): void => {
    if (busy) return
    setBusy(s.key)
    setError(null)
    window.orbital
      .resumeSession(data.worktreeId, s.key, data.paneId)
      .then(() => closeModal())
      .catch((err: unknown) => {
        setBusy(null)
        setError(cleanIpcError(err))
      })
  }

  const forget = (s: ResumableSession): void => {
    window.orbital
      .forgetClosedChat(data.worktreeId, s.key)
      .then(() => setList((cur) => cur?.filter((x) => x.key !== s.key) ?? cur))
      .catch((err: unknown) => setError(cleanIpcError(err)))
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!shown.length) return
      setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const s = shown[at]
      if (s) resume(s)
    }
  }

  const closed = shown.filter((s) => s.source === 'closed')
  const claude = shown.filter((s) => s.source === 'claude')
  const now = Date.now()

  const row = (s: ResumableSession): JSX.Element => {
    const index = shown.indexOf(s)
    const current = index === at
    return (
      <li key={s.key} className="group relative">
        <button
          type="button"
          data-index={index}
          aria-current={current ? 'true' : undefined}
          disabled={!!busy}
          onClick={() => resume(s)}
          onMouseMove={() => setAt(index)}
          className={`flex w-full items-start gap-2.5 rounded-btn px-3 py-2 pr-9 text-left disabled:opacity-60 ${FOCUS} ${
            current ? 'bg-accent/10' : 'hover:bg-hover'
          }`}
        >
          <ProviderIcon provider={s.provider} size={14} className="mt-[2px] flex-none text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-semibold text-text">{s.title}</span>
            <span className="block truncate text-[11px] text-muted">{sessionMeta(s, now)}</span>
          </span>
          {busy === s.key && <Spinner className="mt-1 text-[11px] text-working" />}
        </button>
        {s.source === 'closed' && !busy && (
          <button
            type="button"
            onClick={() => forget(s)}
            aria-label={`Remove “${s.title}” from the list`}
            title="Remove from the list"
            className={`absolute right-2 top-2 flex size-6 items-center justify-center rounded text-faint opacity-0 hover:bg-hover hover:text-text group-hover:opacity-100 focus-visible:opacity-100 ${FOCUS}`}
          >
            <X size={12} strokeWidth={1.75} />
          </button>
        )}
      </li>
    )
  }

  const heading = (text: string): JSX.Element => (
    <li className="px-3 pb-1 pt-3 text-[9.5px] font-bold uppercase tracking-[0.6px] text-faint">{text}</li>
  )

  return (
    <div
      role="dialog"
      aria-label="Resume a session"
      className="flex max-h-[min(640px,80vh)] w-[620px] max-w-full flex-col overflow-hidden rounded-card border border-line-strong bg-elev elev-menu"
    >
      <div className="flex flex-none items-center gap-2 border-b border-line px-4 py-3">
        <History size={15} strokeWidth={1.5} className="text-muted" />
        <h2 className="m-0 text-[13px] font-semibold text-text">Resume a session</h2>
        {worktree && <span className="truncate font-mono text-[11px] text-faint">{worktree.name}</span>}
        <div className="flex-1" />
        <button type="button" onClick={closeModal} aria-label="Close" className={`flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-text ${FOCUS}`}>
          <X size={14} strokeWidth={1.5} />
        </button>
      </div>
      <div className="flex flex-none items-center gap-2 border-b border-line px-4 py-2">
        <Search size={13} strokeWidth={1.5} className="text-faint" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
          placeholder="Filter sessions"
          aria-label="Filter sessions"
          spellCheck={false}
          className="h-7 flex-1 bg-transparent text-[12.5px] text-text outline-none placeholder:text-faint"
        />
      </div>
      <ul ref={listRef} aria-label="Sessions" className="m-0 min-h-[120px] flex-1 list-none overflow-y-auto p-1.5">
        {!list && !error && (
          <li className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
            <Spinner className="text-[11px] text-working" /> Looking for sessions
          </li>
        )}
        {list && !shown.length && (
          <li className="px-3 py-3 text-[12px] text-muted">
            {list.length ? 'No session matches.' : 'Nothing to resume here yet. Chats you close in this worktree show up here.'}
          </li>
        )}
        {closed.length > 0 && heading('Recently closed')}
        {closed.map(row)}
        {claude.length > 0 && heading('Claude sessions in this folder')}
        {claude.map(row)}
      </ul>
      <div className="flex flex-none items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-faint">
        {error ? <span className="text-red-2">{error}</span> : <span>Enter to resume · {shortcutLabel('Ctrl+Shift+T')} reopens the last closed chat</span>}
      </div>
    </div>
  )
}
