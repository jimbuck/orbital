import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { ArrowUp, FileText, ImagePlus, ListPlus, Square, X } from 'lucide-react'
import type { ChatImage, SlashCommand } from '@shared/chat'
import { fireAndForget } from '@renderer/lib/bridge'
import { isBusy, queueHeld, removeQueued, sendChat, sendQueuedNow, useChat, type QueuedInput } from '@renderer/lib/chatStore'
import { shortcutLabel } from '@renderer/lib/platform'
import { locateTab } from './tabContext'
import { CHAT_COLUMN, CHAT_UNDER_SCROLL, FOCUS, ICON_BTN, imageDataUrl } from './ui'

/**
 * Where the user writes to the agent.
 *
 * Enter sends and Shift+Enter breaks the line: this is a message box, where a
 * line break is the exception, unlike the commit box (Ctrl+Enter) where prose
 * is the point. While a turn runs, Enter QUEUES the message instead (see the
 * note in lib/chatStore on why queue rather than block); what is queued shows
 * above the box and can be taken back.
 *
 * `/` at the start opens the session's commands and `@` opens the Worktree's
 * files, both filtered as you type and both driven from the keyboard without
 * leaving the box.
 */

const MAX_IMAGES = 8
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_HEIGHT = 240
const MENU_ROWS = 40

/** What is typed but not sent, per tab: it outlives the view (a Worktree switch unmounts it). */
const drafts = new Map<string, { text: string; images: ChatImage[] }>()

/** The live composer per tab, for text added from elsewhere (the conversation's Quote in reply). */
const inserters = new Map<string, (text: string) => void>()

/** Text added to a draft: on a paragraph of its own after what is already there. */
export function appendToDraft(draft: string, add: string): string {
  const kept = draft.replace(/\s+$/, '')
  return kept ? `${kept}

${add}` : add
}

/** Add text to a tab's composer and put the caret after it; kept in the draft when the composer is not mounted. */
export function addToComposer(tabId: string, text: string): void {
  const live = inserters.get(tabId)
  if (live) {
    live(text)
    return
  }
  const draft = drafts.get(tabId) ?? { text: '', images: [] }
  drafts.set(tabId, { ...draft, text: appendToDraft(draft.text, text) })
}

export function __resetDrafts(): void {
  drafts.clear()
}

export type Trigger = { type: 'slash' | 'mention'; query: string; start: number; end: number }

/** The command or mention being typed at the caret, if any. */
export function detectTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  // A command is the message's first word, and only while it is still one word.
  const slash = /^\/([\w:.-]*)$/.exec(before)
  if (slash) return { type: 'slash', query: slash[1], start: 0, end: caret }
  const mention = /(^|\s)@([^\s@]*)$/.exec(before)
  if (mention) return { type: 'mention', query: mention[2], start: mention.index + mention[1].length, end: caret }
  return null
}

/**
 * Commands matching what is typed: names that start with it first, then names
 * that contain it, then (once there is enough typed to mean something)
 * descriptions that mention it.
 */
export function filterCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase()
  if (!q) return commands.slice(0, MENU_ROWS)
  const starts: SlashCommand[] = []
  const contains: SlashCommand[] = []
  for (const c of commands) {
    const name = c.name.toLowerCase()
    if (name.startsWith(q)) starts.push(c)
    else if (name.includes(q) || (q.length >= 3 && c.description?.toLowerCase().includes(q))) contains.push(c)
  }
  return [...starts, ...contains].slice(0, MENU_ROWS)
}

function readImage(file: File): Promise<ChatImage | null> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onerror = () => resolve(null)
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      const comma = url.indexOf(',')
      resolve(comma === -1 ? null : { mediaType: file.type, data: url.slice(comma + 1), name: file.name || undefined })
    }
    reader.readAsDataURL(file)
  })
}

type MenuItem = { key: string; primary: string; secondary?: string; hint?: string; insert: string }

function QueuedRow({ tabId, entry, held, first }: { tabId: string; entry: QueuedInput; held: boolean; first: boolean }): JSX.Element {
  return (
    <li className="flex items-center gap-2 rounded-[10px] border border-dashed border-line-strong px-3 py-1 text-[12px]">
      <ListPlus size={13} strokeWidth={1.5} className="flex-none text-muted" />
      <span className="min-w-0 flex-1 truncate text-text-3">
        {entry.text || `${entry.images?.length ?? 0} image${entry.images?.length === 1 ? '' : 's'}`}
      </span>
      {held && first && (
        <button
          type="button"
          onClick={() => sendQueuedNow(tabId)}
          className={`flex-none rounded px-1.5 text-[11px] font-semibold text-accent hover:underline ${FOCUS}`}
        >
          Send now
        </button>
      )}
      <button type="button" aria-label="Remove queued message" onClick={() => removeQueued(tabId, entry.id)} className={`${ICON_BTN} size-5`}>
        <X size={12} strokeWidth={1.5} />
      </button>
    </li>
  )
}

export function Composer({
  tabId,
  active,
  blocked,
  placeholder
}: {
  tabId: string
  /** The tab is the one showing in its pane. */
  active: boolean
  /** Why nothing can be sent right now, or null when it can. */
  blocked: string | null
  placeholder: string
}): JSX.Element {
  const [text, setText] = useState(() => drafts.get(tabId)?.text ?? '')
  const [images, setImages] = useState<ChatImage[]>(() => drafts.get(tabId)?.images ?? [])
  const [caret, setCaret] = useState(0)
  /** The trigger text the menu was dismissed for (Escape); typing on reopens it. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [files, setFiles] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const statusId = useId()

  const busy = useChat(tabId, (s) => isBusy(s, tabId))
  const queue = useChat(tabId, (s) => s?.queue)
  const held = useChat(tabId, queueHeld)
  const sendError = useChat(tabId, (s) => s?.sendError ?? null)
  const commands = useChat(tabId, (s) => (s?.session.capabilities.slashCommands ? s.session.commands : undefined))
  const canImages = useChat(tabId, (s) => s?.session.capabilities.images ?? false)
  const canInterrupt = useChat(tabId, (s) => s?.session.capabilities.interrupt ?? false)
  const running = useChat(tabId, (s) => s?.turn?.state === 'running')

  useEffect(() => {
    drafts.set(tabId, { text, images })
  }, [tabId, text, images])

  /** Where the caret goes once text added from outside has rendered. */
  const caretAfterAdd = useRef<number | null>(null)
  useEffect(() => {
    inserters.set(tabId, (add) => {
      setText((cur) => {
        const next = appendToDraft(cur, add)
        caretAfterAdd.current = next.length
        return next
      })
    })
    return () => {
      inserters.delete(tabId)
    }
  }, [tabId])
  useLayoutEffect(() => {
    const at = caretAfterAdd.current
    const el = inputRef.current
    if (at === null || !el) return
    caretAfterAdd.current = null
    el.focus()
    el.setSelectionRange(at, at)
    el.scrollTop = el.scrollHeight
    setCaret(at)
  }, [text])

  // Grow with the text up to MAX_HEIGHT, and only scroll past that. An empty
  // box drops the inline height and keeps its one-row size: measuring it while
  // the tab is hidden gives a scrollHeight of 0, and half-pixel rounding of the
  // line height can overflow by a fraction, and both showed a scrollbar on an
  // empty box.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    if (!text) {
      el.style.height = ''
      el.style.overflowY = 'hidden'
      return
    }
    el.style.height = 'auto'
    const full = el.scrollHeight
    // Hidden (display: none): nothing to measure; the next change or showing the tab redoes it.
    if (full === 0) return
    el.style.height = `${Math.min(full, MAX_HEIGHT)}px`
    el.style.overflowY = full > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [text, active])

  // Take the keyboard when this tab is shown, or when a request that was
  // blocking the box is answered, unless the user is typing somewhere else.
  useEffect(() => {
    if (!active || blocked) return
    const el = inputRef.current
    const focused = document.activeElement
    const elsewhere =
      (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || (focused instanceof HTMLElement && focused.isContentEditable)) &&
      focused !== el
    if (el && !elsewhere) el.focus()
  }, [active, blocked])

  /* ---- The menu -------------------------------------------------------- */
  const trigger = useMemo(() => {
    const t = detectTrigger(text, caret)
    if (!t) return null
    if (t.type === 'slash' && !commands) return null
    return t
  }, [text, caret, commands])
  const triggerText = trigger ? `${trigger.type}:${trigger.query}` : null
  const menuOpen = trigger !== null && triggerText !== dismissed && !blocked

  const mentionQuery = trigger?.type === 'mention' ? trigger.query : null
  useEffect(() => {
    if (mentionQuery === null || mentionQuery === '') {
      setFiles([])
      return
    }
    let live = true
    const place = locateTab(tabId)
    // The search spans every Worktree; this tab only mentions its own files.
    const timer = setTimeout(() => {
      window.orbital.searchFiles(mentionQuery, 200).then(
        (hits) => {
          if (!live) return
          setFiles(hits.filter((h) => !place || h.worktreeId === place.worktreeId).slice(0, 12).map((h) => h.path))
        },
        () => {
          if (live) setFiles([])
        }
      )
    }, 70)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [mentionQuery, tabId])

  const menuItems = useMemo<MenuItem[]>(() => {
    if (!trigger) return []
    if (trigger.type === 'slash') {
      return filterCommands(commands ?? [], trigger.query).map((c) => ({
        key: c.name,
        primary: `/${c.name}`,
        hint: c.argumentHint,
        secondary: c.description,
        insert: `/${c.name} `
      }))
    }
    return files.map((path) => {
      const cut = path.lastIndexOf('/')
      return { key: path, primary: path.slice(cut + 1), secondary: cut === -1 ? undefined : path.slice(0, cut), insert: `@${path} ` }
    })
  }, [trigger, commands, files])

  useEffect(() => setIndex(0), [triggerText])
  const at = Math.min(index, Math.max(0, menuItems.length - 1))

  const accept = (item: MenuItem): void => {
    if (!trigger) return
    const next = text.slice(0, trigger.start) + item.insert + text.slice(trigger.end)
    const pos = trigger.start + item.insert.length
    setText(next)
    setCaret(pos)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(pos, pos)
    })
  }

  /* ---- Images ---------------------------------------------------------- */
  const addFiles = (list: File[]): void => {
    const picked = list.filter((f) => f.type.startsWith('image/'))
    if (picked.length === 0) return
    const fits = picked.filter((f) => f.size <= MAX_IMAGE_BYTES)
    const room = MAX_IMAGES - images.length
    setNotice(
      fits.length < picked.length
        ? 'Images over 5 MB were left out.'
        : fits.length > room
          ? `A message carries at most ${MAX_IMAGES} images.`
          : null
    )
    void Promise.all(fits.slice(0, Math.max(0, room)).map(readImage)).then((read) => {
      const ok = read.filter((i): i is ChatImage => i !== null)
      if (ok.length > 0) setImages((cur) => [...cur, ...ok].slice(0, MAX_IMAGES))
    })
  }

  /* ---- Sending --------------------------------------------------------- */
  const sendable = !blocked && (text.trim() !== '' || images.length > 0)

  const submit = (): void => {
    if (!sendable) return
    const sent = { text: text.trim(), images: images.length > 0 ? images : undefined }
    setText('')
    setImages([])
    setNotice(null)
    setDismissed(null)
    sendChat(tabId, sent).catch(() => {
      // Main refused it. Hand the words back rather than lose them, unless
      // something new has been typed in the meantime.
      setText((cur) => (cur === '' ? sent.text : cur))
      setImages((cur) => (cur.length === 0 ? (sent.images ?? []) : cur))
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (menuOpen && menuItems.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setIndex((at + (e.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        accept(menuItems[at])
        return
      }
    }
    if (menuOpen && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDismissed(triggerText)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      submit()
    }
  }

  const syncCaret = (): void => setCaret(inputRef.current?.selectionStart ?? 0)
  const activeId = menuOpen && menuItems[at] ? `${listId}-${at}` : undefined
  const status = blocked ?? notice ?? (sendError ? `Not sent: ${sendError}` : null)

  return (
    // Held to the transcript's measure, so the box lines up under what it answers.
    <div className={`flex-none pb-3 ${CHAT_UNDER_SCROLL}`}>
      <div className={CHAT_COLUMN}>
        {queue && queue.length > 0 && (
          <div className="mb-1.5">
            <p className="m-0 mb-1 text-[11px] text-muted">
              {held ? 'Held, because the last turn did not finish:' : 'Queued for when this turn finishes:'}
            </p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {queue.map((q, i) => (
                <QueuedRow key={q.id} tabId={tabId} entry={q} held={held} first={i === 0} />
              ))}
            </ul>
          </div>
        )}
        <div
          onDragOver={(e) => {
            if (!canImages || !e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
          }}
          onDrop={(e) => {
            if (!canImages || !e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(false)
            addFiles(Array.from(e.dataTransfer.files))
          }}
          className={`relative rounded-[18px] border bg-panel transition-colors ${
            dragging ? 'border-accent bg-accent/[0.06]' : blocked ? 'border-line' : 'border-line-strong focus-within:border-accent/50'
          }`}
        >
          {menuOpen && (trigger?.type === 'slash' || mentionQuery !== null) && (
            <div
              id={listId}
              role="listbox"
              aria-label={trigger?.type === 'slash' ? 'Commands' : 'Files'}
              className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-[248px] overflow-y-auto rounded-card border border-line-strong bg-elev p-1 elev-menu"
            >
              {menuItems.length === 0 ? (
                <div className="px-2 py-1.5 text-[11.5px] text-muted">
                  {trigger?.type === 'slash'
                    ? 'No command matches.'
                    : mentionQuery === ''
                      ? 'Type a file name to mention it.'
                      : 'No file matches.'}
                </div>
              ) : (
                menuItems.map((item, i) => (
                  <div
                    key={item.key}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === at}
                    ref={i === at ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                    // mousedown, so the textarea keeps its focus and selection.
                    onMouseDown={(e) => {
                      e.preventDefault()
                      accept(item)
                    }}
                    onMouseEnter={() => setIndex(i)}
                    className={`flex cursor-pointer items-baseline gap-2 rounded-chip px-2 py-1 ${i === at ? 'bg-accent/15' : ''}`}
                  >
                    {trigger?.type === 'mention' && <FileText size={12} strokeWidth={1.5} className="flex-none self-center text-muted" />}
                    <span className="flex-none font-mono text-[11.5px] font-medium text-text">{item.primary}</span>
                    {item.hint && <span className="flex-none font-mono text-[11px] text-faint">{item.hint}</span>}
                    {item.secondary && <span className="min-w-0 truncate text-[11.5px] text-muted">{item.secondary}</span>}
                  </div>
                ))
              )}
            </div>
          )}

          {images.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-1.5 px-3 pt-3">
              {images.map((image, i) => {
                const url = imageDataUrl(image)
                return (
                  <li key={i} className="group/chip relative flex items-center gap-1.5 rounded-[7px] border border-line-2 bg-bg py-1 pl-1 pr-6">
                    {url && <img src={url} alt="" className="size-7 rounded-[4px] object-cover" />}
                    <span className="max-w-[140px] truncate text-[11px] text-text-3">{image.name ?? `Image ${i + 1}`}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${image.name ?? `image ${i + 1}`}`}
                      onClick={() => setImages((cur) => cur.filter((_, k) => k !== i))}
                      className={`absolute right-0.5 top-1/2 -translate-y-1/2 ${ICON_BTN} size-5`}
                    >
                      <X size={11} strokeWidth={1.75} />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            disabled={!!blocked}
            placeholder={placeholder}
            aria-describedby={status ? statusId : undefined}
            aria-label="Message to the agent"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? listId : undefined}
            aria-activedescendant={activeId}
            spellCheck
            onChange={(e) => {
              setText(e.target.value)
              setCaret(e.target.selectionStart)
            }}
            onKeyDown={onKeyDown}
            onKeyUp={syncCaret}
            onClick={syncCaret}
            onPaste={(e) => {
              const pasted = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
              if (pasted.length === 0 || !canImages) return
              e.preventDefault()
              addFiles(pasted)
            }}
            className="allow-select block max-h-[240px] w-full resize-none overflow-y-hidden bg-transparent px-4 pb-1.5 pt-3 text-[13px] leading-[1.5] text-text outline-none placeholder:text-faint disabled:cursor-not-allowed"
          />

          <div className="flex items-center gap-1.5 pb-2 pl-2.5 pr-2">
            {canImages && (
              <>
                <button
                  type="button"
                  disabled={!!blocked}
                  onClick={() => fileRef.current?.click()}
                  aria-label="Attach images"
                  title="Attach images (or paste, or drop them here)"
                  className={`flex size-7 flex-none items-center justify-center rounded-full text-muted hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted ${FOCUS}`}
                >
                  <ImagePlus size={15} strokeWidth={1.5} />
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
              </>
            )}
            <span className="ml-1 hidden min-w-0 truncate text-[10.5px] text-faint @[560px]:inline">
              {shortcutLabel('Enter to send, Shift+Enter for a new line')}
              {commands ? ', / for commands' : ''}, @ for files
            </span>
            <div className="flex-1" />
            {running && canInterrupt && (
              <button
                type="button"
                onClick={() => fireAndForget(window.orbital.chatInterrupt(tabId))}
                title="Stop the agent"
                className={`flex h-7 items-center gap-1.5 rounded-full border border-line-2 px-3 text-[11.5px] font-semibold text-text-2 hover:border-red/40 hover:text-red-2 ${FOCUS}`}
              >
                <Square size={9} strokeWidth={0} className="fill-current" />
                Stop
              </button>
            )}
            <button
              type="button"
              disabled={!sendable}
              onClick={submit}
              aria-label={busy ? 'Queue message' : 'Send message'}
              title={busy ? 'Queue for when this turn finishes (Enter)' : 'Send (Enter)'}
              // A round button, as in the desktop app. While a turn runs it queues, and says so in words.
              className={`flex h-7 flex-none items-center justify-center gap-1 rounded-full text-[11.5px] font-bold disabled:cursor-not-allowed ${
                busy ? 'pl-2 pr-2.5' : 'w-7'
              } ${sendable ? 'bg-accent text-on-accent hover:bg-accent-hover' : 'bg-soft text-faint'} ${FOCUS}`}
            >
              {busy ? <ListPlus size={13} strokeWidth={2} /> : <ArrowUp size={15} strokeWidth={2.25} />}
              {busy && 'Queue'}
            </button>
          </div>
        </div>
        {status && (
          <p id={statusId} role="status" className={`m-0 mt-1.5 px-4 text-[11px] ${!blocked && !notice && sendError ? 'text-red-2' : 'text-muted'}`}>
            {status}
          </p>
        )}
      </div>
    </div>
  )
}
