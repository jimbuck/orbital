import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { ArrowUp, FileText, Folder, ListPlus, Paperclip, Square, X } from 'lucide-react'
import type { ChatImage, SlashCommand } from '@shared/chat'
import { isPathLike } from '@shared/filePath'
import type { MentionHit } from '@shared/types'
import { fireAndForget } from '@renderer/lib/bridge'
import { editQueued, isBusy, queueHeld, removeQueued, saveQueued, sendChat, sendQueuedNow, useChat, type QueuedInput } from '@renderer/lib/chatStore'
import { shortcutLabel } from '@renderer/lib/platform'
import { addAttachments, fileSize, MAX_FILES, withAttachments, type FileAttachment } from './attachments'
import { composerMarks, type MarkKind } from './composerMarks'
import { CHAT_COLUMN, CHAT_UNDER_SCROLL, FOCUS, ICON_BTN, imageDataUrl } from './ui'
import {
  expandPastes,
  lineCount,
  livePastes,
  markerAt,
  nextPasteId,
  pasteLabel,
  pasteMarker,
  removeMarker,
  shouldCondense,
  type Paste
} from './pastes'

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
 *
 * A long paste is held as an attachment with a marker in the text (see
 * ./pastes), so the box stays readable; attachments enlarge on hover.
 */

const MAX_IMAGES = 8
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_HEIGHT = 240

/** How each run of light Markdown shows in the box: colour, tint and shadow only, nothing that changes a glyph's width. */
const MARK_CLASS: Record<Exclude<MarkKind, 'plain'>, string> = {
  mark: 'text-faint',
  code: 'rounded-[3px] bg-accent/10 text-accent',
  fence: 'rounded-[3px] bg-panel-2 text-text-2',
  // A hairline shadow reads as bold without the wider glyphs of a heavier weight.
  bold: 'text-text [text-shadow:0.4px_0_0_currentColor]',
  italic: 'text-text-2'
}
const MENU_ROWS = 40

/** What is typed but not sent, per tab: it outlives the view (a Worktree switch unmounts it). */
const drafts = new Map<string, { text: string; images: ChatImage[]; pastes?: Paste[]; files?: FileAttachment[] }>()

/** The live composer per tab, for text added from elsewhere (the conversation's Quote in reply). */
const inserters = new Map<string, (text: string, images?: ChatImage[]) => void>()

/** Text added to a draft: on a paragraph of its own after what is already there. */
export function appendToDraft(draft: string, add: string): string {
  const kept = draft.replace(/\s+$/, '')
  return kept ? `${kept}

${add}` : add
}

/**
 * Add text (and images) to a tab's composer and put the caret after it; kept in
 * the draft when the composer is not mounted.
 */
export function addToComposer(tabId: string, text: string, images: ChatImage[] = []): void {
  const live = inserters.get(tabId)
  if (live) {
    live(text, images)
    return
  }
  const draft = drafts.get(tabId) ?? { text: '', images: [] }
  drafts.set(tabId, {
    ...draft,
    text: text ? appendToDraft(draft.text, text) : draft.text,
    images: [...draft.images, ...images].slice(0, MAX_IMAGES)
  })
}

export function __resetDrafts(): void {
  drafts.clear()
}

export type Trigger = {
  type: 'slash' | 'mention'
  query: string
  start: number
  end: number
  /** A mention typed as `@"…`, for a path with spaces in it. */
  quoted?: true
}

/** The command or mention being typed at the caret, if any. */
export function detectTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  // A command is the message's first word, and only while it is still one word.
  const slash = /^\/([\w:.-]*)$/.exec(before)
  if (slash) return { type: 'slash', query: slash[1], start: 0, end: caret }
  // `@name`, or `@"a path with spaces` while its quote is still open.
  const mention = /(^|\s)@("[^"]*|[^\s@"]*)$/.exec(before)
  if (mention) {
    const start = mention.index + mention[1].length
    const raw = mention[2]
    return raw.startsWith('"')
      ? { type: 'mention', query: raw.slice(1), start, end: caret, quoted: true }
      : { type: 'mention', query: raw, start, end: caret }
  }
  return null
}

/**
 * The text a chosen mention puts in the box. A folder is left open (no space,
 * so the menu goes on into it); a file is closed with a space. A path with a
 * space in it is quoted, which Claude Code reads as one mention.
 */
export function mentionText(path: string, dir: boolean, quoted = false): string {
  const quote = quoted || /\s/.test(path)
  if (dir) return quote ? `@"${path}` : `@${path}`
  return quote ? `@"${path}" ` : `@${path} `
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

/** A dropped or picked file as an attachment: its own path, or a saved copy when it has none. */
async function attachmentFor(file: File): Promise<FileAttachment | null> {
  const path = window.orbital.pathForFile(file)
  if (path) return { path, name: file.name || path.split(/[\\/]/).pop() || path, size: file.size }
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error)
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.readAsDataURL(file)
    })
    const saved = await window.orbital.chatSaveAttachment(file.name || 'attachment', url.slice(url.indexOf(',') + 1))
    return { path: saved, name: file.name || 'attachment', size: file.size }
  } catch {
    return null
  }
}

type MenuItem = { key: string; primary: string; secondary?: string; hint?: string; insert: string; /** A folder mention. */ dir?: boolean }

/**
 * One attachment above the box: a thumbnail, its name, and an X. Hovering it
 * (or focusing its X) shows `preview` larger, above the box. The preview is
 * placed against the whole box rather than the chip (the chip is not
 * positioned), so it is never wider than the box and the pane can't clip it.
 */
function AttachmentChip({
  thumb,
  name,
  removeLabel,
  onRemove,
  preview
}: {
  thumb: React.ReactNode
  name: string
  removeLabel: string
  onRemove: () => void
  preview: React.ReactNode
}): JSX.Element {
  return (
    <li className="group/att flex items-center gap-1.5 rounded-[7px] border border-line-2 bg-bg py-1 pl-1 pr-0.5 transition-colors hover:border-line-strong">
      {thumb}
      <span className="max-w-[180px] truncate text-[11px] text-text-3">{name}</span>
      <button type="button" aria-label={removeLabel} onClick={onRemove} className={`${ICON_BTN} size-5`}>
        <X size={11} strokeWidth={1.75} />
      </button>
      {preview && (
        <div
          role="tooltip"
          className="pointer-events-none invisible absolute bottom-full left-0 z-40 mb-2 max-w-full origin-bottom-left scale-95 rounded-card border border-line-strong bg-elev p-1.5 opacity-0 elev-menu transition-[opacity,transform,visibility] duration-150 group-focus-within/att:visible group-focus-within/att:scale-100 group-focus-within/att:opacity-100 group-hover/att:visible group-hover/att:scale-100 group-hover/att:opacity-100 group-hover/att:delay-150"
        >
          {preview}
        </div>
      )}
    </li>
  )
}

/** The start of a long paste, as it will be sent. */
function PastePreview({ paste }: { paste: Paste }): JSX.Element {
  const lines = paste.text.split('\n')
  const head = lines.slice(0, 24).join('\n')
  const more = lines.length - 24
  return (
    <div className="w-[560px] max-w-full">
      <pre className="m-0 max-h-[300px] overflow-hidden whitespace-pre-wrap break-words px-2 py-1.5 font-mono text-[11px] leading-[1.5] text-text-2 [mask-image:linear-gradient(to_bottom,black_80%,transparent)]">
        {head.length > 4000 ? `${head.slice(0, 4000)}…` : head}
      </pre>
      <div className="border-t border-soft px-2 pt-1.5 text-[10.5px] text-faint">
        {lineCount(paste.text).toLocaleString()} lines · {paste.text.length.toLocaleString()} chars
        {more > 0 ? ` · ${more.toLocaleString()} more lines not shown` : ''}
      </div>
    </div>
  )
}

/**
 * A queued message being edited. It holds the queue at its place until saved:
 * Enter saves, Shift+Enter is a new line, Escape puts the text back.
 */
function QueuedEditor({ tabId, entry }: { tabId: string; entry: QueuedInput }): JSX.Element {
  const [text, setText] = useState(entry.text)
  return (
    <li className="flex flex-col gap-1.5 rounded-[10px] border border-accent/50 bg-panel px-3 py-2 text-[12px]">
      <textarea
        autoFocus
        value={text}
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            saveQueued(tabId, entry.id, text)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            saveQueued(tabId, entry.id)
          }
        }}
        aria-label="Edit queued message"
        className="w-full resize-none bg-transparent text-[12.5px] leading-[1.5] text-text outline-none"
      />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-[11px] text-faint">Waits here until you save.</span>
        <button type="button" onClick={() => saveQueued(tabId, entry.id)} className={`rounded px-1.5 text-[11px] text-muted hover:text-text ${FOCUS}`}>
          Cancel
        </button>
        <button
          type="button"
          onClick={() => saveQueued(tabId, entry.id, text)}
          className={`rounded px-1.5 text-[11px] font-semibold text-accent hover:underline ${FOCUS}`}
        >
          Save
        </button>
      </div>
    </li>
  )
}

function QueuedRow({ tabId, entry, held, first }: { tabId: string; entry: QueuedInput; held: boolean; first: boolean }): JSX.Element {
  if (entry.editing) return <QueuedEditor tabId={tabId} entry={entry} />
  return (
    <li className="flex items-center gap-2 rounded-[10px] border border-dashed border-line-strong px-3 py-1 text-[12px]">
      <ListPlus size={13} strokeWidth={1.5} className="flex-none text-muted" />
      <button
        type="button"
        onClick={() => editQueued(tabId, entry.id)}
        title="Edit this message before it goes"
        aria-label={`Edit queued message: ${entry.text}`}
        className={`min-w-0 flex-1 cursor-text truncate rounded text-left text-text-3 hover:text-text ${FOCUS}`}
      >
        {entry.text || `${entry.images?.length ?? 0} image${entry.images?.length === 1 ? '' : 's'}`}
      </button>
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
  // Every long paste of this draft; only those whose marker is still in the
  // text count (deleting or editing the marker drops the paste).
  const [pastes, setPastes] = useState<Paste[]>(() => drafts.get(tabId)?.pastes ?? [])
  const [attached, setAttached] = useState<FileAttachment[]>(() => drafts.get(tabId)?.files ?? [])
  const shownPastes = useMemo(() => livePastes(text, pastes), [text, pastes])
  const [caret, setCaret] = useState(0)
  /** The trigger text the menu was dismissed for (Escape); typing on reopens it. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [mentions, setMentions] = useState<MentionHit[]>([])
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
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
    drafts.set(tabId, { text, images, pastes, files: attached })
  }, [tabId, text, images, pastes, attached])

  /** Where the caret goes once text added from outside has rendered. */
  const caretAfterAdd = useRef<number | null>(null)
  useEffect(() => {
    inserters.set(tabId, (add, added) => {
      if (added?.length) setImages((cur) => [...cur, ...added].slice(0, MAX_IMAGES))
      if (!add) return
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

  // The formatting layer behind the textarea: the same scrollbar (so lines
  // wrap at the same width) and the same scroll position.
  useLayoutEffect(() => {
    const el = inputRef.current
    const back = backdropRef.current
    if (!el || !back) return
    back.style.overflowY = el.style.overflowY === 'auto' ? 'scroll' : 'hidden'
    back.scrollTop = el.scrollTop
  })
  const marks = useMemo(() => composerMarks(text), [text])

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
    if (mentionQuery === null) {
      setMentions([])
      return
    }
    let live = true
    // A bare `@`, or a path (`../`, `~/`, `C:/`): what is in the folder it
    // points into, anywhere on disk. A name: this checkout's files and folders.
    const browse = mentionQuery === '' || isPathLike(mentionQuery)
    const timer = setTimeout(() => {
      const found: Promise<MentionHit[]> = browse
        ? window.orbital.chatCompletePath(tabId, mentionQuery).then((entries) => entries.map(({ path, dir }) => ({ path, dir })))
        : window.orbital.chatMentionSearch(tabId, mentionQuery)
      found.then(
        (hits) => {
          if (live) setMentions(hits)
        },
        () => {
          if (live) setMentions([])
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
    return mentions.map(({ path, dir }) => {
      const bare = dir ? path.slice(0, -1) : path
      const cut = bare.lastIndexOf('/')
      return {
        key: path,
        primary: dir ? `${bare.slice(cut + 1)}/` : bare.slice(cut + 1),
        secondary: cut === -1 ? undefined : bare.slice(0, cut + 1),
        insert: mentionText(path, dir, trigger.quoted),
        dir
      }
    })
  }, [trigger, commands, mentions])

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

  /* ---- Attachments ----------------------------------------------------- */
  /**
   * Dropped, pasted or picked files. Images go as images when the agent takes
   * them (and are small enough); everything else, a folder included, goes by
   * path (see ./attachments). A file with no path on disk (dragged from a web
   * page) is saved first, so it has one.
   */
  const addFiles = (list: File[]): void => {
    if (list.length === 0) return
    const asImage = (f: File): boolean => canImages && f.type.startsWith('image/') && f.size <= MAX_IMAGE_BYTES
    const pictures = list.filter(asImage)
    const others = list.filter((f) => !asImage(f))
    const room = MAX_IMAGES - images.length
    const notices: string[] = []
    if (pictures.length > room) notices.push(`A message carries at most ${MAX_IMAGES} images.`)
    if (attached.length + others.length > MAX_FILES) notices.push(`A message carries at most ${MAX_FILES} files.`)
    setNotice(notices.join(' ') || null)
    void Promise.all(pictures.slice(0, Math.max(0, room)).map(readImage)).then((read) => {
      const ok = read.filter((i): i is ChatImage => i !== null)
      if (ok.length > 0) setImages((cur) => [...cur, ...ok].slice(0, MAX_IMAGES))
    })
    void Promise.all(others.map(attachmentFor)).then((made) => {
      const ok = made.filter((f): f is FileAttachment => f !== null)
      if (ok.length < made.length) setNotice('Some files could not be attached.')
      if (ok.length > 0) setAttached((cur) => addAttachments(cur, ok))
    })
  }

  /* ---- Long pastes ----------------------------------------------------- */
  /** Put `next` in the box with the caret at `pos`, once it has rendered. */
  const setTextAt = (next: string, pos: number): void => {
    setText(next)
    setCaret(pos)
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(pos, pos))
  }

  /** Hold a long paste as an attachment, its marker where the text would have gone. */
  const condensePaste = (pasted: string): void => {
    const el = inputRef.current
    const from = el?.selectionStart ?? text.length
    const to = el?.selectionEnd ?? text.length
    const paste: Paste = { id: nextPasteId(pastes), text: pasted }
    const marker = pasteMarker(paste)
    setPastes((cur) => [...cur, paste])
    setTextAt(text.slice(0, from) + marker + text.slice(to), from + marker.length)
  }

  const removePaste = (paste: Paste): void => {
    setText((cur) => removeMarker(cur, paste))
    setPastes((cur) => cur.filter((p) => p.id !== paste.id))
    inputRef.current?.focus()
  }

  /* ---- Sending --------------------------------------------------------- */
  const sendable = !blocked && (text.trim() !== '' || images.length > 0 || attached.length > 0)

  const submit = (): void => {
    if (!sendable) return
    const draft = { text, pastes, attached }
    const sent = { text: withAttachments(expandPastes(text, shownPastes), attached), images: images.length > 0 ? images : undefined }
    setText('')
    setImages([])
    setPastes([])
    setAttached([])
    setNotice(null)
    setDismissed(null)
    sendChat(tabId, sent).catch(() => {
      // Main refused it. Hand the words back rather than lose them, unless
      // something new has been typed in the meantime.
      setText((cur) => (cur === '' ? draft.text : cur))
      setPastes((cur) => (cur.length === 0 ? draft.pastes : cur))
      setImages((cur) => (cur.length === 0 ? (sent.images ?? []) : cur))
      setAttached((cur) => (cur.length === 0 ? draft.attached : cur))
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
      return
    }
    // A paste marker is one unit: Backspace/Delete take it whole, and the
    // arrow keys step over it.
    const el = e.currentTarget
    if (el.selectionStart !== el.selectionEnd || e.ctrlKey || e.metaKey || e.altKey) return
    const pos = el.selectionStart
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const hit = markerAt(text, shownPastes, pos, e.key === 'Backspace' ? 'back' : 'forward')
      if (!hit) return
      e.preventDefault()
      setPastes((cur) => cur.filter((p) => p.id !== hit.paste.id))
      setTextAt(text.slice(0, hit.start) + text.slice(hit.end), hit.start)
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey) {
      const hit = markerAt(text, shownPastes, pos, e.key === 'ArrowLeft' ? 'back' : 'forward')
      if (!hit) return
      e.preventDefault()
      const to = e.key === 'ArrowLeft' ? hit.start : hit.end
      el.setSelectionRange(to, to)
      setCaret(to)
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
            if (blocked || !e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
          }}
          onDrop={(e) => {
            if (blocked || !e.dataTransfer.types.includes('Files')) return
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
              aria-label={trigger?.type === 'slash' ? 'Commands' : 'Files and folders'}
              className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-[248px] overflow-y-auto rounded-card border border-line-strong bg-elev p-1 elev-menu"
            >
              {menuItems.length === 0 ? (
                <div className="px-2 py-1.5 text-[11.5px] text-muted">
                  {trigger?.type === 'slash'
                    ? 'No command matches.'
                    : mentionQuery === ''
                      ? 'Type a file or folder name, or a path like ../ to look outside the project.'
                      : mentionQuery !== null && isPathLike(mentionQuery)
                        ? 'Nothing there matches.'
                        : 'No file or folder matches.'}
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
                    {trigger?.type === 'mention' &&
                      (item.dir ? (
                        <Folder size={12} strokeWidth={1.5} className="flex-none self-center text-muted" />
                      ) : (
                        <FileText size={12} strokeWidth={1.5} className="flex-none self-center text-muted" />
                      ))}
                    <span className="flex-none font-mono text-[11.5px] font-medium text-text">{item.primary}</span>
                    {item.hint && <span className="flex-none font-mono text-[11px] text-faint">{item.hint}</span>}
                    {item.secondary && <span className="min-w-0 truncate text-[11.5px] text-muted">{item.secondary}</span>}
                  </div>
                ))
              )}
            </div>
          )}

          {(images.length > 0 || shownPastes.length > 0 || attached.length > 0) && (
            <ul aria-label="Attachments" className="m-0 flex list-none flex-wrap gap-1.5 px-3 pt-3">
              {images.map((image, i) => {
                const url = imageDataUrl(image)
                const name = image.name ?? `Image ${i + 1}`
                return (
                  <AttachmentChip
                    key={`i${i}`}
                    thumb={url && <img src={url} alt="" className="size-7 rounded-[4px] object-cover" />}
                    name={name}
                    removeLabel={`Remove ${image.name ?? `image ${i + 1}`}`}
                    onRemove={() => setImages((cur) => cur.filter((_, k) => k !== i))}
                    preview={url && <img src={url} alt={name} className="block max-h-[320px] w-auto max-w-[min(480px,100%)] rounded-[6px] object-contain" />}
                  />
                )
              })}
              {attached.map((file) => (
                <AttachmentChip
                  key={`f${file.path}`}
                  thumb={
                    <span className="grid size-7 place-items-center rounded-[4px] bg-panel-2 text-muted">
                      {file.size === 0 && !/\.[^\\/.]+$/.test(file.name) ? <Folder size={14} strokeWidth={1.5} /> : <FileText size={14} strokeWidth={1.5} />}
                    </span>
                  }
                  name={file.name}
                  removeLabel={`Remove ${file.name}`}
                  onRemove={() => setAttached((cur) => cur.filter((f) => f.path !== file.path))}
                  preview={
                    <span className="block max-w-[480px] break-all font-mono text-[11px] text-text-3">
                      {file.path}
                      {file.size > 0 && <span className="text-faint"> · {fileSize(file.size)}</span>}
                    </span>
                  }
                />
              ))}
              {shownPastes.map((paste) => (
                <AttachmentChip
                  key={`p${paste.id}`}
                  thumb={
                    <span className="grid size-7 place-items-center rounded-[4px] bg-panel-2 text-muted">
                      <FileText size={14} strokeWidth={1.5} />
                    </span>
                  }
                  name={pasteLabel(paste)}
                  removeLabel={`Remove pasted text #${paste.id}`}
                  onRemove={() => removePaste(paste)}
                  preview={<PastePreview paste={paste} />}
                />
              ))}
            </ul>
          )}

          <div className="relative">
          {/* The formatting, drawn behind the textarea (whose own text is transparent). Same box, same font, same wrap. */}
          <div
            ref={backdropRef}
            aria-hidden
            data-testid="composer-marks"
            className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-4 pb-1.5 pt-3 text-[13px] leading-[1.5] text-text ${blocked ? 'opacity-50' : ''}`}
          >
            {marks.map((m, i) =>
              m.kind === 'plain' ? (
                m.text
              ) : (
                <span key={i} className={MARK_CLASS[m.kind]}>
                  {m.text}
                </span>
              )
            )}
            {/* A trailing newline needs a line after it to take up room, as it does in the textarea. */}
            {'​'}
          </div>
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            onScroll={(e) => {
              if (backdropRef.current) backdropRef.current.scrollTop = e.currentTarget.scrollTop
            }}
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
              const pasted = Array.from(e.clipboardData.files)
              if (pasted.length > 0) {
                e.preventDefault()
                addFiles(pasted)
                return
              }
              const pastedText = (e.clipboardData.getData?.('text/plain') ?? '').replace(/\r\n?/g, '\n')
              if (!shouldCondense(pastedText)) return
              e.preventDefault()
              condensePaste(pastedText)
            }}
            className="allow-select relative block max-h-[240px] w-full resize-none overflow-y-hidden bg-transparent px-4 pb-1.5 pt-3 text-[13px] leading-[1.5] text-transparent caret-text outline-none placeholder:text-faint selection:bg-accent/30 disabled:cursor-not-allowed"
          />
          </div>

          <div className="flex items-center gap-1.5 pb-2 pl-2.5 pr-2">
            <button
              type="button"
              disabled={!!blocked}
              onClick={() => fileRef.current?.click()}
              aria-label="Attach files"
              title={canImages ? 'Attach images or files (or paste, or drop them here)' : 'Attach files (or drop them here)'}
              className={`flex size-7 flex-none items-center justify-center rounded-full text-muted hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted ${FOCUS}`}
            >
              <Paperclip size={15} strokeWidth={1.5} />
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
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
