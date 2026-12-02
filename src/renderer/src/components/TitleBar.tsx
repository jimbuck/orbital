import { useEffect, useState, type JSX } from 'react'
import type { WorkspaceInfo } from '@shared/types'
import { Minus, Square, X, ChevronRight, RefreshCw, Globe, Check } from 'lucide-react'
import { useStore, activeProject, activeRepo, activeWorktree } from '@renderer/store'
import { serverLabel } from './body/TabStrip'
import { openTab } from '@renderer/lib/openTab'
import { fireAndForget } from '@renderer/lib/bridge'
import { OrbitalMark } from './icons'
import { editCopy, editPaste, editSelectAll } from '@renderer/lib/editActions'
import { setThemeMode, themeModeLabel, useSystemThemeId, useThemeMode } from '@renderer/lib/theme'
import { isMac, shortcutLabel } from '@renderer/lib/platform'

interface MenuItem {
  label: string
  onClick?: () => void
  disabled?: boolean
  sep?: boolean
  /**
   * Present (true OR false) turns the row into a `menuitemradio`: it renders a
   * check gutter and reports aria-checked. Absent leaves a plain `menuitem` with
   * no gutter, so the ordinary commands keep their existing look.
   */
  checked?: boolean
  /** Dimmed trailing text — used to show the OS preference 'System' would follow. */
  hint?: string
  /** A non-interactive group caption (e.g. "Theme") rather than a command. */
  heading?: boolean
  /** Rows of a flyout that opens beside this one on hover (or click). */
  submenu?: MenuItem[]
}
/** How many other workspaces File ▸ Open Recent Workspace lists. */
const RECENT_LIMIT = 10

interface Menu {
  id: string
  label: string
  items: MenuItem[]
}

/**
 * Native (frameless) window titlebar: the Orbital brand + an app menu bar
 * (File / View / Help) on the left, the repo ▸ worktree breadcrumb centered,
 * and the needs-attention banner + window controls on the right. The bar itself
 * is the drag region; interactive clusters opt out with `no-drag`.
 */
export default function TitleBar(): JSX.Element {
  // Project › Repo › Worktree. The project crumb shows only for a real group
  // (a plain repo row's project is that repo); a folder session is the project
  // itself and has neither of the other two.
  const projectName = useStore((s) => {
    const project = activeProject(s)
    if (!project) return null
    const flat = project.homeRepoId === null && project.repoIds.length === 1
    return flat ? null : project.name
  })
  const isFolderSession = useStore((s) => activeWorktree(s)?.kind === 'folder')
  const projName = useStore((s) => activeRepo(s)?.name ?? (activeProject(s) ? null : 'orbital'))
  const worktreeName = useStore((s) => (activeWorktree(s)?.kind === 'folder' ? undefined : activeWorktree(s)?.name))
  // Prefix the breadcrumb with the workspace only when it's a named one — the
  // implicit default profile workspace would just be noise.
  const workspaceName = useStore((s) => (s.workspace && s.workspace.name !== 'Default' ? s.workspace.name : null))
  const alertCount = useStore((s) => s.alertCount)
  const updateStatus = useStore((s) => s.updateStatus)
  const zoomFactor = useStore((s) => s.zoomFactor)
  const openModal = useStore((s) => s.openModal)
  const openPalette = useStore((s) => s.openPalette)
  const repo = useStore(activeRepo)

  const [openMenu, setOpenMenu] = useState<string | null>(null)
  // Index of the row whose flyout is showing, within the open menu.
  const [openSub, setOpenSub] = useState<number | null>(null)
  useEffect(() => setOpenSub(null), [openMenu])
  const [devMenu, setDevMenu] = useState(false)

  // The picked mode drives the check mark. The 'System' row's hint is the theme
  // the OS preference would select right now — NOT the theme currently applied —
  // because the question that row answers is "what would I get if I switched to
  // System?". Someone on a light OS who has pinned a dark theme is exactly who
  // opens this menu to decide, and echoing their pin back would tell them the
  // opposite of the truth.
  const themeMode = useThemeMode()
  const systemThemeId = useSystemThemeId()

  const activeWorktreeId = useStore((s) => s.activeWorktreeId)
  const servers = useStore((s) => (s.activeWorktreeId ? s.devServers[s.activeWorktreeId] : undefined)) ?? []

  const openServer = (url: string): void => {
    setDevMenu(false)
    if (!activeWorktreeId) return
    // Opened from outside the pane area, so where it lands is the Default Open
    // Action's call (Settings ▸ Opening tabs).
    fireAndForget(openTab(activeWorktreeId, 'browser', { url }))
  }

  // File ▸ Open Recent Workspace. Fetched each time the menu opens rather than
  // kept in the store: the list only changes when some window opens a
  // workspace, and nothing broadcasts that to the others.
  const workspaceId = useStore((s) => s.workspace?.id)
  const [recent, setRecent] = useState<WorkspaceInfo[]>([])
  useEffect(() => {
    if (openMenu !== 'file') return
    let live = true
    Promise.resolve()
      .then(() => window.orbital.listWorkspaces())
      .then((list) => {
        if (live) setRecent(list.filter((w) => w.id !== workspaceId).slice(0, RECENT_LIMIT))
      })
      .catch(() => {
        if (live) setRecent([])
      })
    return () => {
      live = false
    }
  }, [openMenu, workspaceId])
  const recentItems: MenuItem[] = recent.length
    ? recent.map((w) => ({ label: w.name, onClick: () => fireAndForget(window.orbital.openWorkspace(w.id)) }))
    : [{ label: 'No other workspaces', disabled: true }]

  // Escape closes an open menu (WAI-ARIA menu-button pattern).
  useEffect(() => {
    if (!openMenu) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openMenu])

  const menus: Menu[] = [
    {
      id: 'file',
      label: 'File',
      items: [
        { label: 'Add Repo…', onClick: () => openModal('addRepo') },
        { label: 'New Worktree…', onClick: () => openModal('newWorktree', { repo }), disabled: !repo },
        { sep: true, label: '' },
        { label: 'Open Recent Workspace', submenu: recentItems },
        { label: 'Workspaces…', onClick: () => openModal('workspaces') },
        { label: 'Settings…', onClick: () => openModal('settings') },
        { sep: true, label: '' },
        { label: 'Quit', onClick: () => window.orbital.windowClose() }
      ]
    },
    {
      id: 'edit',
      label: 'Edit',
      items: [
        { label: 'Copy', onClick: editCopy },
        { label: 'Paste', onClick: editPaste },
        { sep: true, label: '' },
        { label: 'Select All', onClick: editSelectAll }
      ]
    },
    {
      id: 'view',
      label: 'View',
      items: [
        { label: 'Command Palette…', hint: 'Ctrl Shift P', onClick: () => openPalette('>') },
        { label: 'Go to File…', hint: 'Ctrl Shift O', onClick: () => openPalette('') },
        { sep: true, label: '' },
        { label: 'Task Board…', onClick: () => openModal('board') },
        { label: 'Commit History…', onClick: () => openModal('commitHistory'), disabled: !activeWorktreeId },
        { label: 'Reload', onClick: () => window.location.reload() },
        { label: 'Toggle Developer Tools', onClick: () => window.orbital.toggleDevTools() },
        { sep: true, label: '' },
        // The heading carries the current scale so the menu answers "how zoomed
        // am I?" without a separate indicator; the shortcuts also work with
        // focus in a terminal (they are handled in main, not here).
        { label: `Zoom · ${Math.round(zoomFactor * 100)}%`, heading: true },
        { label: 'Zoom In', hint: 'Ctrl +', onClick: () => window.orbital.zoomIn() },
        { label: 'Zoom Out', hint: 'Ctrl −', onClick: () => window.orbital.zoomOut() },
        { label: 'Reset Zoom', hint: 'Ctrl 0', disabled: zoomFactor === 1, onClick: () => window.orbital.zoomReset() },
        { sep: true, label: '' },
        // The heading carries the current theme, the way the Zoom heading above
        // carries the current scale — with twenty themes to choose from, the
        // menu has to answer "what am I on?" without listing all of them. The
        // rows are the three someone actually flips between; the rest live in
        // the Settings gallery, one click further on.
        { label: `Theme · ${themeModeLabel(themeMode)}`, heading: true },
        // Applies (and persists) on click through the same path the Settings
        // modal and the palette use, so the three controls always agree.
        ...(['system', 'dark', 'light'] as const).map<MenuItem>((mode) => ({
          label: themeModeLabel(mode),
          checked: themeMode === mode,
          hint: mode === 'system' ? themeModeLabel(systemThemeId) : undefined,
          onClick: () => setThemeMode(mode)
        })),
        { label: 'More Themes…', onClick: () => openModal('settings', { page: 'appearance' }) }
      ]
    },
    {
      id: 'help',
      label: 'Help',
      items: [
        {
          label: 'Check for Updates…',
          onClick: () => {
            void window.orbital.checkForUpdates()
            openModal('about')
          }
        },
        { sep: true, label: '' },
        { label: 'About Orbital', onClick: () => openModal('about') }
      ]
    }
  ]

  const choose = (item: MenuItem): void => {
    if (item.disabled || item.submenu) return
    setOpenMenu(null)
    item.onClick?.()
  }

  const renderItem = (it: MenuItem, i: number, top: boolean): JSX.Element => {
    if (it.sep) return <div key={i} role="separator" className="my-1 h-px bg-soft" />
    if (it.heading)
      return (
        <div
          key={i}
          role="presentation"
          className="px-2.5 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-[0.6px] text-faint"
        >
          {it.label}
        </div>
      )
    const subOpen = top && it.submenu !== undefined && openSub === i
    const row = (
      <button
        key={i}
        type="button"
        role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
        aria-checked={it.checked}
        aria-haspopup={it.submenu ? 'menu' : undefined}
        aria-expanded={it.submenu ? subOpen : undefined}
        disabled={it.disabled}
        // Preserve focus (see the menu button above) so Edit
        // actions target the terminal/input, not this menuitem.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (it.submenu ? setOpenSub((o) => (o === i ? null : i)) : choose(it))}
        // Hovering any other row of the top menu closes an open flyout.
        onMouseEnter={top ? () => setOpenSub(it.submenu ? i : null) : undefined}
        className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] font-medium text-text-2 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-transparent ${
          subOpen ? 'bg-hover' : ''
        }`}
      >
        {/* Reserve the gutter on every radio row so the labels
            line up whether or not that row is the selected one. */}
        {it.checked !== undefined && (
          <Check
            size={12}
            strokeWidth={2.5}
            aria-hidden
            className={`flex-none text-accent ${it.checked ? '' : 'invisible'}`}
          />
        )}
        <span className="min-w-0 truncate">{it.label}</span>
        {it.hint && <span className="ml-auto flex-none text-[11px] text-faint">{shortcutLabel(it.hint)}</span>}
        {it.submenu && <ChevronRight size={12} strokeWidth={2} aria-hidden className="ml-auto flex-none text-faint" />}
      </button>
    )
    if (!it.submenu) return row
    return (
      <div key={i} className="relative">
        {row}
        {subOpen && (
          <div
            role="menu"
            aria-label={it.label}
            className="absolute left-full top-[-5px] z-50 ml-1 min-w-[180px] max-w-[280px] rounded-[9px] border border-line-strong bg-elev p-1 elev-menu"
          >
            {it.submenu.map((sub, j) => renderItem(sub, j, false))}
          </div>
        )}
      </div>
    )
  }

  const ctrl =
    'flex h-full w-[46px] items-center justify-center text-muted outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/60'

  return (
    // The border is the header's own border-b, and every child (menu buttons,
    // window controls) is h-full — i.e. the 33px content box — so opaque child
    // backgrounds can never paint over the hairline.
    <header
      className={`drag-region relative flex h-[34px] flex-none items-center justify-between border-b border-line bg-bar ${
        // macOS draws its traffic lights into the left of the bar (see createWindow).
        isMac ? 'pl-[78px]' : 'pl-[14px]'
      }`}
    >
      {/* Left: brand + app menu bar. bg-bar so the centered breadcrumb is occluded
          here rather than visually colliding at narrow widths. */}
      <div className="no-drag z-50 flex h-full items-center gap-2.5 bg-bar">
        {/* The logo mark in the accent token, not a baked-in blue: with a
            per-workspace accent it is the first thing that says which window this is. */}
        <OrbitalMark size={16} glow={5} className="flex-none text-accent" />
        <span className="text-[12px] font-semibold tracking-[0.2px]">Orbital</span>

        <nav className="flex h-full items-center">
          {menus.map((m) => (
            <div key={m.id} className="relative h-full">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={openMenu === m.id}
                // Don't take focus: Edit-menu copy/paste act on whatever the user
                // was editing (a terminal or input), so focus must stay put.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setOpenMenu((o) => (o === m.id ? null : m.id))}
                onMouseEnter={() => setOpenMenu((o) => (o ? m.id : o))}
                className={`flex h-full items-center px-2.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
                  openMenu === m.id ? 'bg-hover text-text' : 'text-text-3 hover:text-text'
                }`}
              >
                {m.label}
              </button>

              {openMenu === m.id && (
                <div
                  role="menu"
                  className="absolute left-0 top-[34px] z-50 min-w-[210px] rounded-b-[9px] border border-line-strong bg-elev p-1 elev-menu"
                >
                  {m.items.map((it, i) => renderItem(it, i, true))}
                </div>
              )}
            </div>
          ))}
        </nav>
      </div>

      {/* Center: workspace ▸ repo ▸ worktree breadcrumb (non-interactive, so dragging still works) */}
      <div className="pointer-events-none absolute left-1/2 top-0 flex h-full max-w-[40%] -translate-x-1/2 items-center">
        <span className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-dim">
          {workspaceName && (
            <>
              <span className="truncate text-faint">{workspaceName}</span>
              <ChevronRight size={12} strokeWidth={1.5} className="flex-none text-faint" />
            </>
          )}
          {projectName && (
            <>
              <span className="truncate text-faint">{projectName}</span>
              {!isFolderSession && projName && (
                <ChevronRight size={12} strokeWidth={1.5} className="flex-none text-faint" />
              )}
            </>
          )}
          {!isFolderSession && projName && <span className="truncate">{projName}</span>}
          {worktreeName && (
            <>
              <ChevronRight size={12} strokeWidth={1.5} className="flex-none text-faint" />
              <span className="truncate text-text-3">{worktreeName}</span>
            </>
          )}
        </span>
      </div>

      {/* Right: needs-attention banner + window controls. bg-bar occludes the
          centered breadcrumb; clicking here also dismisses any open menu. */}
      <div className="no-drag z-50 flex h-full items-center gap-1 bg-bar" onClick={() => setOpenMenu(null)}>
        {servers.length > 0 && (
          <div className="relative mr-2">
            <button
              type="button"
              title="Live dev servers in this Worktree — click to open one in a browser tab"
              aria-haspopup="menu"
              aria-expanded={devMenu}
              onClick={() => setDevMenu((v) => !v)}
              className="flex items-center gap-[7px] rounded-[7px] border border-green/25 bg-green/10 py-[3px] pl-2 pr-[9px] outline-none hover:bg-green/20 focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              <Globe size={11} strokeWidth={2} className="flex-none text-green-2" />
              <span className="whitespace-nowrap text-[11px] font-semibold text-green-2">
                {servers.length} dev server{servers.length === 1 ? '' : 's'}
              </span>
            </button>
            {devMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setDevMenu(false)} />
                <div
                  role="menu"
                  className="absolute right-0 top-[30px] z-50 min-w-[190px] rounded-[9px] border border-line-strong bg-elev p-1 elev-menu"
                >
                  {servers.map((url) => (
                    <button
                      key={url}
                      type="button"
                      role="menuitem"
                      title={url}
                      onClick={() => openServer(url)}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left font-mono text-[11.5px] text-text-2 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/60"
                    >
                      <span className="relative size-[7px] flex-none">
                        <span className="absolute inset-0 rounded-full bg-green animate-pulse-dot" />
                      </span>
                      <span className="truncate">{serverLabel(url)}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {updateStatus.phase === 'ready' && (
          <button
            type="button"
            title={`Orbital ${updateStatus.version} has been downloaded — close Orbital and install it`}
            onClick={() => window.orbital.installUpdate()}
            className="mr-2 flex items-center gap-[7px] rounded-[7px] border border-accent/30 bg-accent/12 py-[3px] pl-2 pr-[9px] outline-none hover:bg-accent/20 focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            <RefreshCw size={11} strokeWidth={2} className="flex-none text-accent" />
            <span className="whitespace-nowrap text-[11px] font-semibold text-accent">Update</span>
          </button>
        )}
        {alertCount > 0 && (
          <div className="mr-2 flex items-center gap-[7px] rounded-[7px] border border-amber/25 bg-amber/12 py-[3px] pl-2 pr-[9px]">
            <span className="relative size-[7px] flex-none">
              <span className="absolute inset-0 rounded-full bg-amber animate-pulse-dot" />
            </span>
            <span className="whitespace-nowrap text-[11px] font-semibold text-amber-2">
              {alertCount} {alertCount === 1 ? 'agent needs' : 'agents need'} you
            </span>
          </div>
        )}
        {/* macOS keeps its native traffic lights instead. */}
        {!isMac && (
          <>
            <button type="button" aria-label="Minimize" onClick={() => window.orbital.windowMinimize()} className={ctrl}>
              <Minus size={16} strokeWidth={1.5} />
            </button>
            <button type="button" aria-label="Maximize" onClick={() => window.orbital.windowMaximize()} className={ctrl}>
              <Square size={13} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Close"
              onClick={() => window.orbital.windowClose()}
              className="flex h-full w-[46px] items-center justify-center text-muted outline-none hover:bg-[#c4314b] hover:text-white focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              <X size={15} strokeWidth={1.5} />
            </button>
          </>
        )}
      </div>

      {/* Click-away backdrop while a menu is open. */}
      {openMenu && <div className="no-drag fixed inset-0 z-40" onClick={() => setOpenMenu(null)} />}
    </header>
  )
}
