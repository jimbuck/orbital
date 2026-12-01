import { useEffect, useRef, useState, type JSX } from 'react'
import {
  Terminal,
  Globe,
  FileText,
  Plus,
  X,
  CopyX,
  Pencil,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Columns2,
  TextSearch,
  MessagesSquare,
  SquareTerminal
} from 'lucide-react'
import type { AgentConfig, Worktree, Pane, Tab, TabConfig, TabType } from '@shared/types'
import { ownsPty, providerLabel, resolveAgentRef } from '@shared/types'
import { ClaudeIcon, CodexIcon, CursorIcon } from '../icons'
import { useStore } from '@renderer/store'
import { useSetting } from '@renderer/lib/settings'
import { StatusDot } from '@renderer/lib/status'
import { ContextMenu, MenuItem, MenuConfirm, clampMenuPos, type MenuPos } from '../rail/menu'
import { dropSlot, isNoopDrop } from '@shared/tabOrder'
import { TAB_DND } from './PaneGroup'
import { agentViewOf, switchAgentView } from './chat/viewSwitch'
import { fileIcon } from '@renderer/lib/fileIcons'
import { saveFileTab } from '@renderer/lib/fileTabSave'
import UnsavedPrompt from './UnsavedPrompt'

/** Compact display label for a dev-server URL: host:port (or the URL itself). */
export function serverLabel(url: string): string {
  try {
    const u = new URL(url)
    return u.port ? `${u.hostname}:${u.port}` : u.hostname
  } catch {
    return url
  }
}

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** Glyph for a tab type (agent tabs get their provider's brand mark, file tabs their file type's). */
function TypeIcon({
  type,
  provider,
  path,
  className
}: {
  type: TabType
  provider?: string
  /** file: the file shown, whose type picks the glyph and its tint. */
  path?: string
  className?: string
}): JSX.Element {
  const props = { size: 14, strokeWidth: 1.5, className }
  if (type === 'file') {
    const { Icon, className: tint } = fileIcon(path ?? '')
    return <Icon size={14} strokeWidth={1.5} className={tint} />
  }
  if (type === 'browser') return <Globe {...props} />
  if (type === 'editor') return <FileText {...props} />
  if (type === 'search') return <TextSearch {...props} />
  if (type === 'agent') {
    if (provider === 'codex') return <CodexIcon {...props} />
    if (provider === 'cursor') return <CursorIcon {...props} />
    return <ClaudeIcon {...props} />
  }
  return <Terminal {...props} />
}

/** Non-agent tab types in the add-tab popover; the workspace's agent profiles slot in after Terminal. */
const ADD_OPTIONS: { type: TabType; label: string; config?: TabConfig; provider?: string }[] = [
  { type: 'terminal', label: 'Terminal' },
  { type: 'browser', label: 'Browser' },
  { type: 'editor', label: 'Editor' },
  { type: 'search', label: 'Search' }
]

/**
 * The agent profile a tab launches: the one it names, else the repo's
 * default. Undefined when that profile is no longer configured.
 */
function tabAgent(tab: Tab, agents: AgentConfig[], defaultAgentId?: string): AgentConfig | undefined {
  // Same order main launches by (see spawnAgent), so the chip never names an
  // agent other than the one running in it.
  return resolveAgentRef(agents, tab.config.agentId, tab.config.agentProvider, defaultAgentId)
}

/** The last segment of a file path, either slash. */
const baseName = (path: string): string => path.split(/[\\/]/).pop() || path

/**
 * Display title: explicit override, else something derived from the config.
 * An editor is always "Editor" — it holds many files, and the one it was
 * opened with is just the first of them. A file tab is its file's name (the
 * full path is the chip's tooltip). A browser is "Browser" until it has
 * loaded a page, then that page's host.
 */
export function tabTitle(tab: Tab, agent?: AgentConfig): string {
  if (tab.config.title) return tab.config.title
  if (tab.type === 'editor') return 'Editor'
  if (tab.type === 'file') return tab.config.filePath ? baseName(tab.config.filePath) : 'File'
  // The query, once there is one: several Search tabs are only tellable apart
  // by what they are searching for.
  if (tab.type === 'search') {
    const q = tab.config.search?.query?.trim()
    return q ? `Search: ${q}` : 'Search'
  }
  if (tab.type === 'browser') {
    const u = tab.config.url
    if (!u) return 'Browser'
    try {
      return new URL(u).hostname || u
    } catch {
      return u
    }
  }
  if (tab.type === 'agent') {
    // A profile that has since been removed leaves only its reference to show.
    return agent?.name ?? providerLabel(tab.config.agentId || tab.config.agentProvider || 'claude')
  }
  return 'Terminal'
}

/**
 * The h-9 tab strip atop a pane: a chip per tab (draggable between panes,
 * right-click for rename / split / close options), an add-tab popover, and a
 * pane-options menu (split across / below / close). The strip is also a drop
 * target — dropping a tab here moves it into this pane.
 */
export default function TabStrip({ pane, worktree }: { pane: Pane; worktree: Worktree }): JSX.Element {
  const [addOpen, setAddOpen] = useState(false)
  const [paneMenu, setPaneMenu] = useState(false)
  const [tabMenu, setTabMenu] = useState<{ pos: MenuPos; tab: Tab } | null>(null)
  // Close was requested for tabs that still have a live process — confirm first.
  const [closeConfirm, setCloseConfirm] = useState<{ pos: MenuPos; tabs: Tab[] } | null>(null)
  // Closing file tabs with unsaved edits: asked about one at a time (the head
  // of `queue`), then `then` carries on with whatever the close was.
  const [unsaved, setUnsaved] = useState<{ queue: Tab[]; then: () => void } | null>(null)
  const [unsavedBusy, setUnsavedBusy] = useState(false)
  const [unsavedError, setUnsavedError] = useState<string | null>(null)
  const dirtyTabs = useStore((s) => s.dirtyTabs)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const renameRef = useRef<HTMLInputElement>(null)
  // Tab being dragged from this strip, and where a drop would land (slot + marker x).
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ slot: number; left: number } | null>(null)
  const onlyPane = worktree.panes.length <= 1
  const servers = useStore((s) => s.devServers[worktree.id]) ?? []
  const defaultAgentId = useStore((s) => s.repos.find((p) => p.id === worktree.repoId)?.defaultAgentId)
  // The workspace's agent profiles (Settings → Agents) fill the popover's agent
  // entries, in list order. Undefined (state not loaded yet) means the default
  // lineup.
  const agents = useSetting('agents')
  const addOptions = [
    ADD_OPTIONS[0],
    ...agents.map((a) => ({
      type: 'agent' as TabType,
      label: a.name,
      config: { agentId: a.id },
      provider: a.provider
    })),
    ...ADD_OPTIONS.slice(1)
  ]

  useEffect(() => {
    if (renamingId) renameRef.current?.select()
  }, [renamingId])

  const addTab = (type: TabType, config?: TabConfig): void => {
    setAddOpen(false)
    void window.orbital.createTab(worktree.id, pane.id, type, config)
  }

  const openTabMenu = (e: React.MouseEvent, tab: Tab): void => {
    e.preventDefault()
    e.stopPropagation()
    setTabMenu({ pos: clampMenuPos(e, 190, 200), tab })
  }

  const startRename = (tab: Tab): void => {
    setDraft(tabTitle(tab, tabAgent(tab, agents, defaultAgentId)))
    setRenamingId(tab.id)
    setTabMenu(null)
  }
  const commitRename = (tab: Tab): void => {
    const title = draft.trim()
    setRenamingId(null)
    if (title && title !== tabTitle(tab, tabAgent(tab, agents, defaultAgentId)))
      void window.orbital.renameTab(tab.id, title)
  }

  /**
   * Ask save / discard / cancel for each file tab in `tabs` with unsaved
   * edits, closing each once answered, then run `then` with the rest. Cancel
   * at any point stops the whole close.
   */
  const closeUnsavedFirst = (tabs: Tab[], then: (rest: Tab[]) => void): void => {
    const dirty = useStore.getState().dirtyTabs
    const queue = tabs.filter((t) => dirty[t.id])
    const rest = tabs.filter((t) => !dirty[t.id])
    if (queue.length === 0) then(rest)
    else {
      setUnsavedError(null)
      setUnsaved({ queue, then: () => then(rest) })
    }
  }
  /** The head of the unsaved queue was answered (and closed): on to the next, or finish. */
  const nextUnsaved = (): void => {
    setUnsavedError(null)
    if (!unsaved) return
    const queue = unsaved.queue.slice(1)
    if (queue.length > 0) setUnsaved({ ...unsaved, queue })
    else {
      setUnsaved(null)
      unsaved.then()
    }
  }
  const saveUnsaved = async (tab: Tab): Promise<void> => {
    setUnsavedBusy(true)
    const error = await saveFileTab(tab.id)
    setUnsavedBusy(false)
    if (error !== null) {
      setUnsavedError(error)
      return
    }
    void window.orbital.closeTab(tab.id)
    nextUnsaved()
  }

  /**
   * Close tabs: file tabs with unsaved edits ask first (save / discard /
   * cancel), then the rest close — after a confirm when any is a terminal or
   * agent whose process is still alive (an exited shell or a non-pty tab
   * closes straight away).
   */
  const requestClose = (pos: MenuPos, tabs: Tab[]): void => {
    closeUnsavedFirst(tabs, (rest) => void closeLive(pos, rest))
  }
  const closeLive = async (pos: MenuPos, tabs: Tab[]): Promise<void> => {
    if (tabs.length === 0) return
    const alive = await Promise.all(
      tabs.map((t) =>
        ownsPty(t)
          ? window.orbital.terminalAlive(t.id)
          : t.type === 'agent' && (t.status === 'working' || t.status === 'needs_attention')
      )
    )
    if (alive.some(Boolean)) setCloseConfirm({ pos, tabs })
    else for (const t of tabs) void window.orbital.closeTab(t.id)
  }

  const closeOthers = (tab: Tab, pos: MenuPos): void => {
    setTabMenu(null)
    requestClose(
      pos,
      pane.tabs.filter((t) => t.id !== tab.id)
    )
  }

  /** Insertion slot under the pointer, from the chips' midpoints. */
  const slotAt = (e: React.DragEvent): number => {
    const chips = e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')
    const mids = Array.from(chips, (c) => {
      const r = c.getBoundingClientRect()
      return r.left + r.width / 2
    })
    return dropSlot(mids, e.clientX)
  }
  /** Strip-relative x of a slot's edge, for the insertion marker. */
  const markerLeft = (strip: HTMLElement, slot: number): number => {
    const chips = strip.querySelectorAll<HTMLElement>('[role="tab"]')
    if (chips.length === 0) return 0
    const chip = chips[Math.min(slot, chips.length - 1)].getBoundingClientRect()
    const atEnd = slot >= chips.length
    // Centre the 2px marker in the gap between chips.
    return (atEnd ? chip.right + 1 : chip.left - 1) - strip.getBoundingClientRect().left
  }
  const onStripDragOver = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(TAB_DND)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const slot = slotAt(e)
    // The dragged id is only readable on drop, so a drag from another pane
    // always shows its marker; our own tab's neighbouring slots do not.
    const noop = draggingId !== null && isNoopDrop(pane.tabs.map((t) => t.id), draggingId, slot)
    setDropAt(noop ? null : { slot, left: markerLeft(e.currentTarget as HTMLElement, slot) })
  }
  const onStripDragLeave = (e: React.DragEvent): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
  }
  const onStripDrop = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(TAB_DND)) return
    e.preventDefault()
    const slot = slotAt(e)
    setDropAt(null)
    const tabId = e.dataTransfer.getData(TAB_DND)
    if (!tabId || isNoopDrop(pane.tabs.map((t) => t.id), tabId, slot)) return
    void window.orbital.moveTab(tabId, pane.id, slot)
  }

  return (
    <div
      onDragOver={onStripDragOver}
      onDragLeave={onStripDragLeave}
      onDrop={onStripDrop}
      className="relative flex h-9 flex-none items-stretch gap-0.5 border-b border-line bg-bar px-1.5 pt-0.5"
    >
      {pane.tabs.map((tab) => {
        const isActive = tab.id === pane.activeTabId
        const showDot =
          (tab.type === 'terminal' || tab.type === 'agent') && !!tab.status && tab.status !== 'idle'
        const isPreview = tab.type === 'file' && !!tab.config.preview
        const isDirty = !!dirtyTabs[tab.id]
        const chipClass = isActive
          ? '-mb-px rounded-t-btn border border-line-2 border-b-pane bg-pane text-text'
          : 'text-text-3 hover:text-text'
        return (
          <div
            key={tab.id}
            role="tab"
            tabIndex={0}
            aria-selected={isActive}
            onContextMenu={(e) => openTabMenu(e, tab)}
            draggable={renamingId !== tab.id}
            onDragEnd={() => {
              setDraggingId(null)
              setDropAt(null)
            }}
            onDragStart={(e) => {
              setDraggingId(tab.id)
              e.dataTransfer.setData(TAB_DND, tab.id)
              e.dataTransfer.effectAllowed = 'move'
              // The native drag image snapshots the chip's border box, so a tab that's
              // only rounded on top (active) or unstyled (inactive) drags as a hard-
              // cornered rectangle. Snapshot a fully-rounded clone for a clean ghost.
              const node = e.currentTarget
              const r = node.getBoundingClientRect()
              const ghost = node.cloneNode(true) as HTMLElement
              ghost.style.cssText = `position:fixed;top:-1000px;left:-1000px;margin:0;width:${r.width}px;height:${r.height}px;border-radius:var(--radius-btn);border:1px solid var(--color-line-2);background:var(--color-pane);pointer-events:none`
              document.body.appendChild(ghost)
              e.dataTransfer.setDragImage(ghost, e.nativeEvent.offsetX, e.nativeEvent.offsetY)
              // The browser snapshots synchronously; drop the clone on the next tick.
              setTimeout(() => ghost.remove(), 0)
            }}
            title={tab.type === 'file' && tab.config.filePath ? tab.config.filePath : 'Drag to reorder or move to another pane'}
            data-preview={isPreview || undefined}
            data-dirty={isDirty || undefined}
            onClick={() => window.orbital.setActiveTab(pane.id, tab.id)}
            // A preview tab (the italic one the next single-click open replaces)
            // is kept by double-clicking it. Renaming is on the context menu.
            onDoubleClick={() => {
              if (isPreview) void window.orbital.updateTabConfig(tab.id, { preview: false })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                void window.orbital.setActiveTab(pane.id, tab.id)
              }
            }}
            className={`group flex cursor-pointer items-center gap-2 px-3 ${chipClass} ${FOCUS}`}
          >
            {showDot && tab.status ? (
              <StatusDot status={tab.status} />
            ) : (
              <TypeIcon
                type={tab.type}
                provider={tabAgent(tab, agents, defaultAgentId)?.provider}
                path={tab.config.filePath}
                className="text-text-3"
              />
            )}
            {renamingId === tab.id ? (
              <input
                ref={renameRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitRename(tab)
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    setRenamingId(null)
                  }
                }}
                onBlur={() => commitRename(tab)}
                onClick={(e) => e.stopPropagation()}
                className="allow-select w-24 rounded border border-accent/60 bg-bg px-1 py-0.5 text-xs text-text outline-none"
              />
            ) : (
              <span
                className={`text-xs ${isActive ? 'font-semibold' : 'font-medium'} ${isPreview ? 'italic' : ''}`}
              >
                {tabTitle(tab, tabAgent(tab, agents, defaultAgentId))}
              </span>
            )}
            {tab.type === 'agent' && <ViewToggle tab={tab} />}
            <button
              onClick={(e) => {
                e.stopPropagation()
                requestClose(clampMenuPos(e, 220, 120), [tab])
              }}
              aria-label={isDirty ? 'Close tab (unsaved changes)' : 'Close tab'}
              className={`-mr-1 flex size-4 items-center justify-center rounded text-faint hover:text-text-2 ${FOCUS}`}
            >
              {/* Unsaved edits: a dot that turns into the X under the pointer,
                  so the dot never has to be aimed at (VS Code's convention). */}
              {isDirty && (
                <span
                  aria-hidden
                  data-testid="dirty-dot"
                  className="size-[7px] rounded-full bg-text-2 group-hover:hidden"
                />
              )}
              <X size={12} strokeWidth={1.5} className={isDirty ? 'hidden group-hover:block' : ''} />
            </button>
          </div>
        )
      })}

      {dropAt && (
        <div
          aria-hidden
          className="pointer-events-none absolute bottom-0 top-1 z-10 w-0.5 rounded-full bg-accent"
          style={{ left: dropAt.left }}
        />
      )}

      {/* Add-tab popover */}
      <div className="relative flex items-center">
        <button
          onClick={() => setAddOpen((v) => !v)}
          aria-label="New tab"
          aria-haspopup="menu"
          aria-expanded={addOpen}
          className={`flex size-7 items-center justify-center rounded text-faint hover:text-text-2 ${FOCUS}`}
        >
          <Plus size={16} strokeWidth={1.5} />
        </button>
        {addOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setAddOpen(false)} />
            <div
              role="menu"
              className="absolute left-0 top-8 z-[41] w-40 rounded-card border border-line-strong bg-elev p-1 elev-menu"
            >
              {addOptions.map(({ type, label, config, provider }) => (
                <button
                  // Profile names are free text and may repeat; the id does not.
                  key={config?.agentId ?? type}
                  role="menuitem"
                  onClick={() => addTab(type, config)}
                  className={`flex w-full items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-xs font-medium text-text-2 hover:bg-hover ${FOCUS}`}
                >
                  <TypeIcon type={type} provider={provider} className="text-muted" />
                  {label}
                </button>
              ))}

              {/* Live dev servers (registered via `orbital server add`) open as browser tabs. */}
              {servers.length > 0 && (
                <>
                  <div className="my-1 h-px bg-soft" />
                  <div className="px-2.5 pb-1 pt-1.5 text-[9.5px] font-bold uppercase tracking-[0.6px] text-faint">
                    Dev servers
                  </div>
                  {servers.map((url) => (
                    <button
                      key={url}
                      role="menuitem"
                      title={url}
                      onClick={() => addTab('browser', { url })}
                      className={`flex w-full items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-xs font-medium text-text-2 hover:bg-hover ${FOCUS}`}
                    >
                      <span className="relative size-[7px] flex-none">
                        <span className="absolute inset-0 rounded-full bg-green animate-pulse-dot" />
                      </span>
                      <span className="truncate font-mono">{serverLabel(url)}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </>
        )}
      </div>

      <div className="flex-1" />

      {/* Pane-options menu */}
      <div className="relative flex items-center">
        <button
          onClick={() => setPaneMenu((v) => !v)}
          aria-label="Pane options"
          title="Pane options"
          aria-haspopup="menu"
          aria-expanded={paneMenu}
          className={`flex size-7 items-center justify-center self-center rounded text-faint hover:text-text-2 ${FOCUS}`}
        >
          <Columns2 size={15} strokeWidth={1.5} />
        </button>
        {paneMenu && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setPaneMenu(false)} />
            <div
              role="menu"
              className="absolute right-0 top-8 z-[41] w-44 rounded-card border border-line-strong bg-elev p-1 elev-menu"
            >
              <PaneMenuItem
                icon={<SplitSquareHorizontal size={14} strokeWidth={1.5} />}
                label="Split across"
                onClick={() => {
                  setPaneMenu(false)
                  void window.orbital.splitPane(worktree.id, pane.id, 'row', 'after')
                }}
              />
              <PaneMenuItem
                icon={<SplitSquareVertical size={14} strokeWidth={1.5} />}
                label="Split below"
                onClick={() => {
                  setPaneMenu(false)
                  void window.orbital.splitPane(worktree.id, pane.id, 'column', 'after')
                }}
              />
              <div className="my-1 h-px bg-soft" />
              <PaneMenuItem
                icon={<X size={14} strokeWidth={1.5} />}
                label="Close pane"
                danger
                disabled={onlyPane}
                onClick={() => {
                  setPaneMenu(false)
                  // The pane's tabs go with it, so unsaved files ask first.
                  closeUnsavedFirst(pane.tabs, () => void window.orbital.closePane(worktree.id, pane.id))
                }}
              />
            </div>
          </>
        )}
      </div>

      {/* Tab context menu (right-click on a chip) */}
      {tabMenu && (
        <ContextMenu pos={tabMenu.pos} width={190} onClose={() => setTabMenu(null)}>
          <MenuItem
            icon={<Pencil size={13} strokeWidth={1.5} />}
            label="Rename tab"
            onClick={() => startRename(tabMenu.tab)}
          />
          {tabMenu.tab.type === 'agent' &&
            (agentViewOf(tabMenu.tab) === 'chat' ? (
              <MenuItem
                icon={<SquareTerminal size={13} strokeWidth={1.5} />}
                label="Switch to terminal view"
                onClick={() => {
                  setTabMenu(null)
                  void switchAgentView(tabMenu.tab.id, 'terminal')
                }}
              />
            ) : (
              <MenuItem
                icon={<MessagesSquare size={13} strokeWidth={1.5} />}
                label="Switch to chat view"
                onClick={() => {
                  setTabMenu(null)
                  void switchAgentView(tabMenu.tab.id, 'chat')
                }}
              />
            ))}
          <div className="my-1 h-px bg-soft" />
          <MenuItem
            icon={<SplitSquareHorizontal size={13} strokeWidth={1.5} />}
            label="Split across"
            onClick={() => {
              setTabMenu(null)
              void window.orbital.splitPane(worktree.id, pane.id, 'row', 'after')
            }}
          />
          <MenuItem
            icon={<SplitSquareVertical size={13} strokeWidth={1.5} />}
            label="Split below"
            onClick={() => {
              setTabMenu(null)
              void window.orbital.splitPane(worktree.id, pane.id, 'column', 'after')
            }}
          />
          <div className="my-1 h-px bg-soft" />
          <MenuItem
            icon={<X size={13} strokeWidth={1.5} />}
            label="Close tab"
            danger
            onClick={() => {
              setTabMenu(null)
              requestClose(tabMenu.pos, [tabMenu.tab])
            }}
          />
          {pane.tabs.length > 1 && (
            <MenuItem
              icon={<CopyX size={13} strokeWidth={1.5} />}
              label="Close other tabs"
              danger
              onClick={() => closeOthers(tabMenu.tab, tabMenu.pos)}
            />
          )}
        </ContextMenu>
      )}

      {/* Save / discard / cancel for a file tab with unsaved edits being closed. */}
      {unsaved && (
        <UnsavedPrompt
          key={unsaved.queue[0].id}
          placement="window"
          name={tabTitle(unsaved.queue[0])}
          busy={unsavedBusy}
          error={unsavedError}
          onSave={() => void saveUnsaved(unsaved.queue[0])}
          onDiscard={() => {
            void window.orbital.closeTab(unsaved.queue[0].id)
            nextUnsaved()
          }}
          onCancel={() => {
            setUnsaved(null)
            setUnsavedError(null)
          }}
        />
      )}

      {/* Close confirm — the close target still has a running process */}
      {closeConfirm && (
        <ContextMenu pos={closeConfirm.pos} width={220} onClose={() => setCloseConfirm(null)}>
          <MenuConfirm
            message={
              closeConfirm.tabs.length === 1
                ? `Close “${tabTitle(closeConfirm.tabs[0], tabAgent(closeConfirm.tabs[0], agents, defaultAgentId))}”? ${
                    closeConfirm.tabs[0].type === 'agent'
                      ? 'Its agent session is still running.'
                      : 'Its process is still running.'
                  }`
                : `Close ${closeConfirm.tabs.length} tabs? Some still have running processes.`
            }
            confirmLabel={closeConfirm.tabs.length === 1 ? 'Close tab' : 'Close tabs'}
            onConfirm={() => {
              for (const t of closeConfirm.tabs) void window.orbital.closeTab(t.id)
              setCloseConfirm(null)
            }}
            onCancel={() => setCloseConfirm(null)}
          />
        </ContextMenu>
      )}
    </div>
  )
}

/**
 * An agent tab's view, as a glyph on its chip: a conversation for the chat
 * view, a prompt for the terminal. It is also the switch between them, on the
 * same session (see chat/viewSwitch).
 */
function ViewToggle({ tab }: { tab: Tab }): JSX.Element {
  const chat = agentViewOf(tab) === 'chat'
  const label = chat ? 'Chat view. Switch to terminal view' : 'Terminal view. Switch to chat view'
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        void switchAgentView(tab.id, chat ? 'terminal' : 'chat')
      }}
      aria-label={label}
      title={label}
      className={`-mx-0.5 flex size-4 items-center justify-center rounded text-faint hover:text-text-2 ${FOCUS}`}
    >
      {chat ? <MessagesSquare size={12} strokeWidth={1.5} /> : <SquareTerminal size={12} strokeWidth={1.5} />}
    </button>
  )
}

function PaneMenuItem({
  icon,
  label,
  danger,
  disabled,
  onClick
}: {
  icon: JSX.Element
  label: string
  danger?: boolean
  disabled?: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-xs font-medium hover:bg-hover ${FOCUS} disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-transparent ${
        danger ? 'text-red-2' : 'text-text-2'
      }`}
    >
      <span className={`flex-none ${danger ? 'text-red-2' : 'text-muted'}`}>{icon}</span>
      {label}
    </button>
  )
}
