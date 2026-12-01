import { useEffect, useRef } from 'react'
import { Spinner } from '@renderer/lib/status'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * The save / discard / cancel prompt for closing a file with unsaved edits.
 * Not routed through the app modal hub: UnsavedCloseHost draws it over the
 * window (`placement="window"`) for every close; `placement="pane"` draws it
 * over the nearest positioned ancestor instead. Save is the default; Escape
 * (or clicking the scrim) is Cancel, so a stray key can't lose work — except
 * while a save is under way, when nothing but its outcome moves it on.
 */
export default function UnsavedPrompt({
  name,
  busy,
  error,
  onSave,
  onDiscard,
  onCancel,
  placement = 'pane'
}: {
  name: string
  busy: boolean
  error: string | null
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
  /** Over the nearest positioned ancestor, or over the whole window. */
  placement?: 'pane' | 'window'
}): JSX.Element {
  const saveRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    saveRef.current?.focus()
  }, [])
  // Escape and the scrim are Cancel — but not while a save is under way: the
  // buttons are disabled then, and these must not be a way round that.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      if (!busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, busy])

  const btn = `rounded-btn px-3 py-[6px] text-[12px] font-semibold transition-colors disabled:cursor-default disabled:opacity-60 ${FOCUS}`
  return (
    <div
      className={`${placement === 'window' ? 'fixed z-50' : 'absolute z-20'} inset-0 grid place-items-center bg-scrim p-6`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        style={{ animation: 'panelIn .16s ease-out' }}
        className="w-[360px] max-w-full rounded-modal border border-line-strong bg-panel p-[18px] elev-modal"
      >
        <div id="unsaved-title" className="text-[13.5px] font-bold text-text">
          Save changes to <span className="font-mono">{name}</span>?
        </div>
        <div className="mt-1.5 text-[12px] leading-relaxed text-dim">
          Your changes will be lost if you close it without saving.
        </div>
        {error && <div className="allow-select mt-2 text-[11.5px] leading-snug text-red-2">{error}</div>}
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onDiscard}
            className={`${btn} mr-auto bg-red/15 text-red-2 hover:bg-red/25 disabled:hover:bg-red/15`}
          >
            Don&apos;t Save
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className={`${btn} border border-line-2 bg-hover text-text-2 hover:bg-panel-2 disabled:hover:bg-hover`}
          >
            Cancel
          </button>
          <button
            ref={saveRef}
            type="button"
            disabled={busy}
            onClick={onSave}
            className={`${btn} flex items-center gap-1.5 bg-accent text-on-accent hover:bg-accent-hover disabled:hover:bg-accent`}
          >
            {busy && <Spinner className="text-[10px]" />}
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
