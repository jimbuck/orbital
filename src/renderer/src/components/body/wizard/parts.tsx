import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { Check, Copy, FileText, KeyRound, SkipForward, TriangleAlert, Variable } from 'lucide-react'
import type { WizardWrite } from '@shared/wizard'
import { ICON_BTN } from '../chat/ui'
import { formatWhen, kindLabel, type StepStatus, type WriteKind } from './wizardModel'

/** Small pieces the wizard's pages share. */

/** The measure every page of the wizard is set to, and the gutter that grows with the pane. */
export const PAGE_X = 'w-full max-w-[780px] px-4 @[560px]:px-7 @[900px]:px-10'

const COPIED_MS = 1400

/** Copy to the clipboard, and say so for a moment. */
export function useCopied(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = useCallback((text: string) => {
    window.orbital.writeClipboard(text)
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), COPIED_MS)
  }, [])
  return { copied, copy }
}

export function CopyButton({ text, label, className = '' }: { text: string; label: string; className?: string }): JSX.Element {
  const { copied, copy } = useCopied()
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={() => copy(text)}
      className={`${ICON_BTN} ${className}`}
    >
      {copied ? <Check size={13} strokeWidth={2} className="text-green-2" /> : <Copy size={13} strokeWidth={1.5} />}
    </button>
  )
}

const KIND_ICON: Record<WriteKind, typeof FileText> = {
  env: FileText,
  'github-secret': KeyRound,
  'github-variable': Variable
}

/**
 * Where a value goes, and once its step has been completed, whether it got
 * there: the same chip turns green when the write went through and red when
 * it failed.
 */
export function DestinationChip({ kind, envFile, write }: { kind: WriteKind; envFile: string; write?: WizardWrite }): JSX.Element {
  const Icon = write && !write.ok ? TriangleAlert : write?.ok ? Check : KIND_ICON[kind]
  const label = kindLabel(kind, envFile)
  const tone = !write ? 'bg-hover text-dim' : write.ok ? 'bg-green/10 text-green-2' : 'bg-red/10 text-red-2'
  const title = !write
    ? kind === 'env'
      ? `Saved to ${envFile} when you complete this step`
      : `Set as a ${label} on this repository when you complete this step`
    : write.ok
      ? `Saved ${formatWhen(write.at)}`
      : (write.error ?? 'This could not be saved.')
  return (
    <span
      title={title}
      className={`inline-flex max-w-full flex-none items-center gap-1 rounded-chip px-1.5 py-0.5 text-[10px] font-bold ${tone}`}
    >
      <Icon size={10} strokeWidth={2.25} aria-hidden className="flex-none" />
      <span className="truncate">{label}</span>
      {write && <span className="sr-only">{write.ok ? ', saved' : ', failed'}</span>}
    </span>
  )
}

/** The env file is tracked by git: anything saved to it could end up in a commit. */
export function EnvWarning({ envFile, className = '' }: { envFile: string; className?: string }): JSX.Element {
  return (
    <div
      role="note"
      aria-label="Warning"
      className={`flex items-start gap-2 rounded-btn border border-amber/40 bg-amber/10 px-3 py-2 text-[12px] leading-[1.5] text-text-2 ${className}`}
    >
      <TriangleAlert size={13} strokeWidth={1.75} aria-hidden className="mt-[2px] flex-none text-amber" />
      <span className="allow-select min-w-0">
        <strong className="font-semibold text-text">Git does not ignore {envFile}.</strong> Secrets saved there could be committed. Add{' '}
        <code className="rounded-[4px] bg-soft px-1 py-px font-mono text-[11.5px] text-text">{envFile}</code> to .gitignore first.
      </span>
    </div>
  )
}

/**
 * A step's mark in the outline: its number while it is still to do, a tick
 * once done, and a warning when it was done but something it wrote failed.
 */
export function StepMarker({
  number,
  status,
  current,
  failed
}: {
  number: number
  status: StepStatus
  /** The step on screen. */
  current: boolean
  /** Done, but one of its writes failed. */
  failed: boolean
}): JSX.Element {
  const base = 'flex size-[18px] flex-none items-center justify-center rounded-full font-mono text-[10px] leading-none'
  if (failed) {
    return (
      <span aria-hidden className={`${base} bg-amber/15 text-amber`}>
        <TriangleAlert size={10} strokeWidth={2.5} />
      </span>
    )
  }
  if (status === 'done') {
    return (
      <span aria-hidden className={`${base} bg-green/15 text-green`}>
        <Check size={10} strokeWidth={3} />
      </span>
    )
  }
  if (status === 'skipped') {
    return (
      <span aria-hidden className={`${base} border border-dashed border-line-strong text-faint`}>
        <SkipForward size={9} strokeWidth={2} />
      </span>
    )
  }
  return (
    <span aria-hidden className={`${base} ${current ? 'bg-accent font-bold text-on-accent' : 'border border-line-strong text-muted'}`}>
      {number}
    </span>
  )
}

/** A step's standing in words, for the outline's accessible names and the summary. */
export function statusWord(status: StepStatus, failed: boolean): string {
  if (failed) return 'done, with a write that failed'
  return status === 'done' ? 'done' : status === 'skipped' ? 'skipped' : 'to do'
}
