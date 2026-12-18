import { useCallback, useEffect, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, MessageSquareText, SquareTerminal, SendHorizontal, TriangleAlert, X } from 'lucide-react'
import type { Tab, TabEmbed } from '@shared/types'
import { useStore } from '@renderer/store'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import ChatView from '../chat/ChatView'
import { addToComposer } from '../chat/Composer'
import { FOCUS, ICON_BTN } from '../chat/ui'
import TerminalTab from '../TerminalTab'

/**
 * The wizard's own chat (a column beside the steps) and terminal (a drawer
 * under them). Both are tabs embedded in the wizard tab (TabConfig.embed):
 * main makes each on first use, keeps it while the wizard tab is open, and
 * keeps the chat's session on the wizard after that. Which panels are open,
 * and how tall the drawer is, is remembered per wizard on this machine.
 */

interface PanelPrefs {
  chat: boolean
  terminal: boolean
  /** The terminal drawer's height, px. */
  height: number
  /** The chat column's width, px. */
  width: number
}

const DEFAULT_PREFS: PanelPrefs = { chat: false, terminal: false, height: 240, width: 400 }
const MIN_HEIGHT = 120
/** The panel bar's height, px (h-8). */
const BAR_HEIGHT = 32
const MIN_WIDTH = 300
/** What the steps keep beside a dragged-wide chat. */
const STEPS_MIN_WIDTH = 360
const prefsKey = (wizardId: string): string => `orbital.wizardPanels.${wizardId}`

function readPrefs(wizardId: string): PanelPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey(wizardId)) ?? 'null') as Partial<PanelPrefs> | null
    return {
      chat: raw?.chat === true,
      terminal: raw?.terminal === true,
      height: typeof raw?.height === 'number' && raw.height >= MIN_HEIGHT ? raw.height : DEFAULT_PREFS.height,
      width: typeof raw?.width === 'number' && raw.width >= MIN_WIDTH ? raw.width : DEFAULT_PREFS.width
    }
  } catch {
    return DEFAULT_PREFS
  }
}

/** The tab of the wizard's chat or terminal, once main has made it. */
function useEmbed(worktreeId: string, wizardId: string, role: TabEmbed['role']): Tab | undefined {
  return useStore((s) =>
    s.worktrees
      .find((w) => w.id === worktreeId)
      ?.panes.flatMap((p) => p.embedded ?? [])
      .find((t) => t.config.embed?.wizardId === wizardId && t.config.embed.role === role)
  )
}

export interface WizardPanels {
  prefs: PanelPrefs
  chatTab: Tab | undefined
  terminalTab: Tab | undefined
  /** A panel being made, or why it couldn't be. */
  starting: TabEmbed['role'] | null
  error: string | null
  dismissError(): void
  toggle(role: TabEmbed['role']): void
  setHeight(height: number): void
  setWidth(width: number): void
  /** Open the chat with `text` in its composer. */
  askChat(text: string): void
  /** Open the terminal and run `command` in it. */
  runCommand(command: string): void
  /** Put the terminal's recent output in the chat's composer. */
  sendTerminalToChat(): void
}

export function useWizardPanels(tab: Tab, wizardId: string, active: boolean): WizardPanels {
  const [prefs, setPrefs] = useState<PanelPrefs>(() => readPrefs(wizardId))
  const [starting, setStarting] = useState<TabEmbed['role'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const chatTab = useEmbed(tab.worktreeId, wizardId, 'chat')
  const terminalTab = useEmbed(tab.worktreeId, wizardId, 'terminal')

  const update = useCallback(
    (change: Partial<PanelPrefs>) =>
      setPrefs((cur) => {
        const next = { ...cur, ...change }
        try {
          localStorage.setItem(prefsKey(wizardId), JSON.stringify(next))
        } catch {
          // Storage full or unavailable: the panels just won't be remembered.
        }
        return next
      }),
    [wizardId]
  )

  /** Make the panel's tab if it isn't there yet; resolves with its id. */
  const ensure = useCallback(
    async (role: TabEmbed['role']): Promise<string | null> => {
      setStarting(role)
      setError(null)
      try {
        return await window.orbital.wizardEmbed(tab.id, role)
      } catch (err) {
        setError(cleanIpcError(err) || `The ${role} could not be opened.`)
        return null
      } finally {
        setStarting(null)
      }
    },
    [tab.id]
  )

  // A panel left open last time comes back with the tab (its tab is made again if it was closed).
  const restored = useRef(false)
  useEffect(() => {
    if (!active || restored.current) return
    restored.current = true
    if (prefs.chat && !chatTab) void ensure('chat')
    if (prefs.terminal && !terminalTab) void ensure('terminal')
  }, [active, prefs.chat, prefs.terminal, chatTab, terminalTab, ensure])

  const toggle = useCallback(
    (role: TabEmbed['role']) => {
      const open = !prefs[role]
      update({ [role]: open })
      if (open && !(role === 'chat' ? chatTab : terminalTab)) void ensure(role)
    },
    [prefs, update, chatTab, terminalTab, ensure]
  )

  const askChat = useCallback(
    (text: string) => {
      update({ chat: true })
      void (async () => {
        const id = chatTab?.id ?? (await ensure('chat'))
        if (id) addToComposer(id, text)
      })()
    },
    [update, chatTab, ensure]
  )

  const runCommand = useCallback(
    (command: string) => {
      update({ terminal: true })
      setError(null)
      window.orbital.wizardRunCommand(tab.id, command).catch((err: unknown) => {
        setError(cleanIpcError(err) || 'The command could not be run.')
      })
    },
    [tab.id, update]
  )

  const sendTerminalToChat = useCallback(() => {
    void (async () => {
      const output = (await window.orbital.wizardTerminalText(tab.id, 60).catch(() => null))?.trim()
      if (!output) {
        setError('The terminal has no output to send.')
        return
      }
      askChat(['Here is what the terminal shows:', '', '```', output, '```', ''].join('\n'))
    })()
  }, [tab.id, askChat])

  return {
    prefs,
    chatTab,
    terminalTab,
    starting,
    error,
    dismissError: () => setError(null),
    toggle,
    setHeight: (height) => update({ height }),
    setWidth: (width) => update({ width }),
    askChat,
    runCommand,
    sendTerminalToChat
  }
}

const BAR_BTN = `inline-flex h-6 items-center gap-1.5 rounded-[6px] px-1.5 text-[11.5px] font-medium ${FOCUS}`

function Starting({ what }: { what: string }): JSX.Element {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-[12px] text-muted">
      <Spinner className="text-[11px]" />
      {what}
    </div>
  )
}

/** Follow a drag from a handle, calling `onMove` with each pointer position until it is let go. */
function dragFrom(e: ReactPointerEvent<HTMLElement>, onMove: (ev: PointerEvent) => void): void {
  e.preventDefault()
  const target = e.currentTarget
  target.setPointerCapture(e.pointerId)
  const up = (): void => {
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerup', up)
    target.removeEventListener('pointercancel', up)
  }
  target.addEventListener('pointermove', onMove)
  target.addEventListener('pointerup', up)
  target.addEventListener('pointercancel', up)
}

/**
 * The bar at the foot of the wizard's page (under the step it serves, not
 * under the outline): the terminal's toggle on the left, the chat's on the
 * right, and the terminal drawer opening below it.
 */
export function TerminalDock({ panels, active }: { panels: WizardPanels; active: boolean }): JSX.Element {
  const { prefs, terminalTab, starting, error } = panels
  const dock = useRef<HTMLDivElement>(null)

  const onDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // Dragging the bar up grows the drawer under it, until the page above keeps about 160px.
    const page = dock.current?.parentElement?.getBoundingClientRect()
    const bottom = dock.current?.getBoundingClientRect().bottom
    if (!page || bottom === undefined) return
    dragFrom(e, (ev) => {
      const max = Math.max(MIN_HEIGHT, page.height - 160 - BAR_HEIGHT)
      panels.setHeight(Math.round(Math.min(max, Math.max(MIN_HEIGHT, bottom - ev.clientY - BAR_HEIGHT))))
    })
  }

  return (
    <div ref={dock} className="relative flex flex-none flex-col border-t border-line">
      {prefs.terminal && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the terminal"
          onPointerDown={onDrag}
          className="absolute inset-x-0 -top-[3px] z-10 h-[5px] cursor-row-resize hover:bg-accent/40"
        />
      )}
      <div className="flex h-8 flex-none items-center gap-1 bg-rail px-1.5">
        <button
          type="button"
          aria-pressed={prefs.terminal}
          onClick={() => panels.toggle('terminal')}
          title={prefs.terminal ? 'Hide the terminal' : "Show the wizard's terminal"}
          className={`${BAR_BTN} ${prefs.terminal ? 'bg-accent/15 text-blue' : 'text-muted hover:bg-hover hover:text-text'}`}
        >
          {starting === 'terminal' ? (
            <Spinner className="text-[10px]" />
          ) : prefs.terminal ? (
            <ChevronDown size={12} strokeWidth={1.75} />
          ) : (
            <SquareTerminal size={12} strokeWidth={1.75} />
          )}
          Terminal
        </button>
        {prefs.terminal && terminalTab && (
          <button
            type="button"
            onClick={panels.sendTerminalToChat}
            title="Put the terminal's recent output in the chat's message box"
            className={`${BAR_BTN} text-muted hover:bg-hover hover:text-text`}
          >
            <SendHorizontal size={12} strokeWidth={1.75} />
            <span className="hidden @[480px]:inline">Send output to chat</span>
          </button>
        )}
        {error && (
          <span role="alert" className="flex min-w-0 items-center gap-1.5 px-1 text-[11.5px] text-red-2">
            <TriangleAlert size={12} strokeWidth={1.75} aria-hidden className="flex-none" />
            <span className="allow-select truncate">{error}</span>
            <button type="button" aria-label="Dismiss" title="Dismiss" onClick={panels.dismissError} className={ICON_BTN}>
              <X size={12} strokeWidth={1.5} />
            </button>
          </span>
        )}
        <div className="min-w-0 flex-1" />
        <button
          type="button"
          aria-label="Chat"
          aria-pressed={prefs.chat}
          onClick={() => panels.toggle('chat')}
          title={prefs.chat ? 'Hide the chat' : "Open the wizard's chat: ask about the step you're on"}
          className={`${BAR_BTN} ${prefs.chat ? 'bg-accent/15 text-blue' : 'text-muted hover:bg-hover hover:text-text'}`}
        >
          {starting === 'chat' ? <Spinner className="text-[10px]" /> : <MessageSquareText size={12} strokeWidth={1.75} />}
          Chat
        </button>
      </div>
      {prefs.terminal && (
        <div className="min-h-0 border-t border-line bg-bg pl-2 pt-1" style={{ height: prefs.height }}>
          {terminalTab ? <TerminalTab tab={terminalTab} active={active && prefs.terminal} /> : <Starting what="Starting the terminal" />}
        </div>
      )}
    </div>
  )
}

/**
 * The wizard (children) with its chat on the right edge, once opened (from
 * the Chat button on the panel bar, see {@link TerminalDock}): a column with a
 * header and a draggable left edge. In a narrow tab it covers the steps rather
 * than squeezing them.
 */
export function WizardFrame({ panels, active, children }: { panels: WizardPanels; active: boolean; children: ReactNode }): JSX.Element {
  const { prefs, chatTab } = panels
  const frame = useRef<HTMLDivElement>(null)

  const onDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const box = frame.current?.getBoundingClientRect()
    if (!box) return
    dragFrom(e, (ev) => {
      const max = Math.max(MIN_WIDTH, box.width - STEPS_MIN_WIDTH)
      panels.setWidth(Math.round(Math.min(max, Math.max(MIN_WIDTH, box.right - ev.clientX))))
    })
  }

  return (
    <div ref={frame} className="@container relative flex h-full w-full bg-pane">
      <div className="@container min-h-0 min-w-0 flex-1">{children}</div>
      {prefs.chat ? (
        <aside
          aria-label="Wizard chat"
          className="absolute inset-0 z-10 flex min-h-0 flex-col bg-pane @[900px]:relative @[900px]:inset-auto @[900px]:flex-none @[900px]:border-l @[900px]:border-line @[900px]:[width:var(--chat-w)]"
          style={{ ['--chat-w' as string]: `${prefs.width}px` }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the chat"
            onPointerDown={onDrag}
            onDoubleClick={() => panels.setWidth(DEFAULT_PREFS.width)}
            className="absolute inset-y-0 -left-[3px] z-20 hidden w-[5px] cursor-col-resize hover:bg-accent/40 @[900px]:block"
          />
          <div className="flex h-8 flex-none items-center gap-1.5 border-b border-line bg-rail pl-2.5 pr-1">
            <MessageSquareText size={12} strokeWidth={1.75} aria-hidden className="flex-none text-text-3" />
            <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-text-2">Wizard chat</span>
            <button type="button" aria-label="Hide the chat" title="Hide the chat" onClick={() => panels.toggle('chat')} className={ICON_BTN}>
              <ChevronRight size={13} strokeWidth={1.75} />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {chatTab ? <ChatView tab={chatTab} active={active && prefs.chat} /> : <Starting what="Starting the wizard's chat" />}
          </div>
        </aside>
      ) : null}
    </div>
  )
}
