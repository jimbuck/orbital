import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useStore } from '@renderer/store'
import { useAccentColor } from '@renderer/lib/accent'
import { useTheme } from '@renderer/lib/theme'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { fireAndForget } from '@renderer/lib/bridge'
import { openFileInEditor, openTab } from '@renderer/lib/openTab'
import { artifactTheme, type ArtifactTheme } from './artifactDocument'
import { isWebUrl, type ArtifactItem } from './artifactModel'

/** The applied theme and workspace accent, as the frame is told them. */
export function useArtifactTheme(): ArtifactTheme {
  const spec = useTheme()
  const accent = useAccentColor()
  return useMemo(() => artifactTheme(spec, accent), [spec, accent])
}

/** Where a chat tab lives: what opening a file or a browser tab beside it needs. */
export interface TabPlace {
  worktreeId: string
  paneId: string
  /** The Worktree's working directory. */
  root: string
}

export function useTabPlace(tabId: string): TabPlace | null {
  // Selects the Worktree object, which the store keeps identical across
  // broadcasts that did not change it; a fresh `{…}` here would re-render on all of them.
  const worktree = useStore((s) => s.worktrees.find((w) => w.panes.some((p) => p.tabs.some((t) => t.id === tabId))))
  return useMemo(() => {
    const pane = worktree?.panes.find((p) => p.tabs.some((t) => t.id === tabId))
    return worktree && pane ? { worktreeId: worktree.id, paneId: pane.id, root: worktree.path } : null
  }, [worktree, tabId])
}

/**
 * Open a web link the way the rest of the app does: a plain click is an
 * Orbital browser tab, Ctrl/Cmd-click the OS browser. The tab goes wherever
 * the Default Open Action says, kept clear of the conversation's own pane so
 * the page lands beside the chat instead of on top of it.
 */
export function openWebUrl(url: string, place: TabPlace | null, external: boolean): void {
  if (!isWebUrl(url)) return
  if (external || !place) fireAndForget(window.orbital.openExternal(url))
  else fireAndForget(openTab(place.worktreeId, 'browser', { url }, place.paneId))
}

/** Show a Worktree file in the editor, beside the conversation. */
export function openOrigin(path: string, place: TabPlace): void {
  openFileInEditor(place.worktreeId, path, { avoidPaneId: place.paneId })
}

/* ---- Copy ------------------------------------------------------------------- */

/** How long a copy button shows its tick. */
const COPIED_MS = 1400

/** A copy action plus the "just copied" flag its button shows. */
export function useCopy(): { copied: boolean; copy: (text: string) => void } {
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

/* ---- Publish ----------------------------------------------------------------- */

/**
 * Publishing is not a call that returns a link. Orbital never talks to
 * claude.ai (PROPOSAL, Decisions §3): `chatPublishArtifact` asks the SESSION to
 * publish with its own tooling and login, and the link arrives later as an
 * update to the item (`publishedUrl`). So "pending" spans from the click until
 * that update, and has to end some other way when no link ever comes — the
 * session may answer that it could not publish, in the conversation.
 */
export type PublishState =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'error'; message: string }

const IDLE: PublishState = { status: 'idle' }

/** How long to wait for a link before giving the button back. */
export const PUBLISH_TIMEOUT_MS = 120_000

/**
 * Kept outside React, keyed by tab and artifact, because the same artifact is
 * often on screen twice (its card in the conversation and the pane beside it)
 * and both must show one publish, not two.
 */
const states = new Map<string, PublishState>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function setPublishState(key: string, state: PublishState): void {
  clearTimeout(timers.get(key))
  timers.delete(key)
  if (state.status === 'idle') states.delete(key)
  else states.set(key, state)
  for (const notify of listeners) notify()
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

/** Test seam: forget every publish in flight. */
export function resetPublishStates(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  states.clear()
  for (const notify of listeners) notify()
}

export function usePublish(tabId: string, item: ArtifactItem): { state: PublishState; publish: () => void } {
  const key = `${tabId}\n${item.id}`
  const state = useSyncExternalStore(subscribe, () => states.get(key) ?? IDLE)

  // The link arriving is what ends a publish.
  const published = !!item.publishedUrl
  useEffect(() => {
    if (published && states.has(key)) setPublishState(key, IDLE)
  }, [published, key])

  const publish = useCallback(() => {
    if (states.get(key)?.status === 'pending') return
    setPublishState(key, { status: 'pending' })
    timers.set(
      key,
      setTimeout(() => {
        setPublishState(key, {
          status: 'error',
          message: 'No link came back. The reply in the conversation says why.'
        })
      }, PUBLISH_TIMEOUT_MS)
    )
    window.orbital.chatPublishArtifact(tabId, item.id).catch((err: unknown) => {
      setPublishState(key, { status: 'error', message: cleanIpcError(err) || "Couldn't ask the session to publish." })
    })
  }, [key, tabId, item.id])

  return { state, publish }
}
