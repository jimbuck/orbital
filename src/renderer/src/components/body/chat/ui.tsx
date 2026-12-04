import { createContext, useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import type { ChatImage } from '@shared/chat'

/** Small pieces the chat's parts share, so a button looks the same in the header, a card and the composer. */

export const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * The measure the transcript, the request dock and the composer share, so
 * their edges line up: the pane's whole width inside a gutter that grows with
 * it. The cap only bites on a very wide monitor, where a line of prose would
 * otherwise run too long to follow back.
 */
export const CHAT_COLUMN = 'mx-auto w-full max-w-[1600px] px-2 @[760px]:px-4 @[1180px]:px-6'
/**
 * The transcript keeps room for its scrollbar on both sides whether or not it
 * is showing (`scrollbar-gutter: stable both-edges`), so nothing shifts when a
 * reply first overflows. What sits under it gives up the same 8px a side.
 */
export const CHAT_SCROLL_GUTTER = '[scrollbar-gutter:stable_both-edges]'
export const CHAT_UNDER_SCROLL = 'px-2'

export const ICON_BTN = `flex size-6 flex-none items-center justify-center rounded-[6px] text-muted hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted ${FOCUS}`

/** A card's main action. */
export const BTN_PRIMARY = `inline-flex h-7 items-center gap-1.5 rounded-[7px] bg-accent px-3 text-[12px] font-bold text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`
export const BTN_QUIET = `inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-line-2 bg-hover px-3 text-[12px] font-semibold text-text-2 hover:bg-panel-2 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`
export const BTN_DANGER = `inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-red/35 px-3 text-[12px] font-semibold text-red-2 hover:bg-red/10 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`

/**
 * Item ids that must be open whatever their own toggle says: the row find's
 * current hit is in, and every tool call that row is nested under.
 */
export const ForcedOpenContext = createContext<ReadonlySet<string>>(new Set())

export interface PickerOption<T extends string> {
  value: T
  label: string
  description?: string
  /** Tints the option (and the button, when chosen): a mode that deserves a second look. */
  tone?: 'default' | 'accent' | 'purple' | 'amber'
}

const TONE: Record<NonNullable<PickerOption<string>['tone']>, string> = {
  default: 'text-text-3',
  accent: 'text-blue',
  purple: 'text-purple',
  amber: 'text-amber-2'
}

/**
 * A compact dropdown for the header's choices (model, permission mode): the
 * current value as a quiet button, the options in a menu under it. Arrow keys
 * move, Enter picks, Escape closes and hands focus back to the button.
 */
export function Picker<T extends string>({
  ariaLabel,
  value,
  options,
  onPick,
  icon,
  disabled,
  fallbackLabel,
  hideLabelWhenNarrow
}: {
  ariaLabel: string
  value: T | undefined
  options: PickerOption<T>[]
  onPick: (value: T) => void
  icon?: ReactNode
  disabled?: boolean
  /** Shown on the button when `value` is not one of the options. */
  fallbackLabel?: string
  /** Drop to icon-only in a narrow pane (the icon must then carry the meaning). */
  hideLabelWhenNarrow?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
    const chosen = Array.from(items ?? []).find((el) => el.getAttribute('aria-checked') === 'true')
    ;(chosen ?? items?.[0])?.focus()
  }, [open])

  const close = (refocus: boolean): void => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }

  const onMenuKey = (e: KeyboardEvent): void => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
    } else if (e.key === 'Tab') {
      close(false)
    }
  }

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        className={`flex h-6 min-w-0 items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] font-medium hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent ${
          TONE[current?.tone ?? 'default']
        } ${FOCUS}`}
      >
        {icon}
        <span className={`truncate ${hideLabelWhenNarrow ? 'hidden @[420px]:inline' : ''}`}>
          {current?.label ?? fallbackLabel ?? ariaLabel}
        </span>
        <ChevronDown size={11} strokeWidth={1.75} className="flex-none text-faint" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => close(false)} />
          <div
            ref={menuRef}
            id={id}
            role="menu"
            aria-label={ariaLabel}
            onKeyDown={onMenuKey}
            className="absolute bottom-7 left-0 z-[41] max-h-[320px] w-max min-w-[200px] max-w-[320px] overflow-y-auto rounded-card border border-line-strong bg-elev p-1 elev-menu"
          >
            {options.map((o) => (
              <button
                key={o.value}
                type="button"
                role="menuitemradio"
                aria-checked={o.value === value}
                onClick={() => {
                  close(true)
                  if (o.value !== value) onPick(o.value)
                }}
                className={`flex w-full items-start gap-2 rounded-chip px-2 py-1.5 text-left hover:bg-hover focus-visible:bg-hover ${FOCUS}`}
              >
                <span className="mt-[2px] flex size-3.5 flex-none items-center justify-center text-accent">
                  {o.value === value && <Check size={12} strokeWidth={2.25} />}
                </span>
                <span className="min-w-0">
                  <span className={`block text-[12px] font-semibold ${o.tone && o.tone !== 'default' ? TONE[o.tone] : 'text-text-2'}`}>
                    {o.label}
                  </span>
                  {o.description && <span className="block text-[11px] leading-snug text-muted">{o.description}</span>}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

/** A `data:` URL for an image the agent or the user supplied, or null when its type is not an image. */
export function imageDataUrl(image: ChatImage): string | null {
  if (!/^image\/[\w.+-]+$/.test(image.mediaType)) return null
  return `data:${image.mediaType};base64,${image.data}`
}

/**
 * Images as a row of thumbnails; a click shows one at full size over the app.
 * Used for what a tool returned (a screenshot, an image file it read) and for
 * what the user attached to a message.
 */
export function ImageStrip({
  images,
  size = 64,
  align = 'start'
}: {
  images: ChatImage[]
  size?: number
  /** Which edge the thumbnails gather at: `end` for what the user attached, which sits with their message. */
  align?: 'start' | 'end'
}): JSX.Element | null {
  const [shown, setShown] = useState<number | null>(null)
  const urls = images.map(imageDataUrl)
  const shownUrl = shown !== null ? urls[shown] : null

  useEffect(() => {
    if (shown === null) return
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setShown(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  if (!urls.some(Boolean)) return null
  return (
    <div className={`flex flex-wrap gap-1.5 ${align === 'end' ? 'justify-end' : ''}`}>
      {urls.map((url, i) =>
        url ? (
          <button
            key={i}
            type="button"
            onClick={() => setShown(i)}
            aria-label={`View image${images[i].name ? ` ${images[i].name}` : ` ${i + 1}`}`}
            className={`overflow-hidden rounded-[8px] border border-line-2 bg-bg hover:border-line-strong ${FOCUS}`}
          >
            <img src={url} alt={images[i].name ?? ''} style={{ height: size }} className="block w-auto max-w-[220px] object-cover" />
          </button>
        ) : null
      )}
      {shownUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image"
          onClick={() => setShown(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-10"
        >
          <img src={shownUrl} alt="" className="max-h-full max-w-full rounded-btn border border-line-strong elev-modal" />
          <button type="button" aria-label="Close image" autoFocus className={`absolute right-4 top-4 ${ICON_BTN} bg-elev`}>
            <X size={14} strokeWidth={1.5} />
          </button>
        </div>
      )}
    </div>
  )
}
