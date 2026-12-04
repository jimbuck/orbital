import { join } from 'node:path'
import { app, BrowserWindow, Menu } from 'electron'
import { IPC } from '@shared/contract'
import { closeDb } from './db/database'
import { runtime } from './runtime'
import { updater } from './services/updater'
import { logger } from './services/logger'
import {
  resolveBootWorkspace,
  activeControlPipePath,
  migrateLegacyWorkspaceFiles
} from './services/workspaces'
import { getSettings } from './services/settings'
import { refreshJumpList } from './services/jump-list'
import { zoom } from './services/zoom'
import { isReopenChatShortcut, paletteShortcutPrefix } from './services/palette-shortcut'
import { primaryModHeld } from './services/shortcut-mod'
import { applicationMenu } from './services/app-menu'
import { adoptLoginShellPath } from './services/login-env'
import { appImageShimPath } from './services/agents/paths'
import { stopAllChatSessions } from './services/agents/chat/sessions'
import { reconcileDelegations } from './delegation'
import {
  registerIpc,
  handleControl,
  resumeRepos,
  resumeTerminals,
  stopWorktreesWatchers,
  watchPtyExits
} from './ipc'

const RENDERER_URL = process.env['ELECTRON_RENDERER_URL']

// Settle this instance's workspace before ANYTHING opens. All data lives in ONE
// global DB under the app-storage root (workspaces are rows in it); what varies
// per instance is which workspace it scopes to (`--workspace-id` /
// ORBITAL_WORKSPACE_ID, defaulting to the most recently opened) and its own
// Chromium profile dir — which also keys the single-instance lock, giving
// exactly one window per workspace. ORBITAL_USER_DATA relocates the whole root
// for sandboxed test runs.
const bootWorkspace = resolveBootWorkspace(app.getPath('userData'))
app.setPath('userData', bootWorkspace.profileDir)

// Must match `appId` in electron-builder.yml so notifications, taskbar pinning
// and jump-list identity line up between the dev run and the installed app.
const APP_ID = 'dev.jimbuck.orbital'

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 940,
    minHeight: 600,
    show: false,
    // Orbital draws its own titlebar. macOS keeps its traffic lights, inset
    // into that bar (TitleBar leaves room for them); elsewhere the window is
    // fully frameless and TitleBar draws minimize/maximize/close itself.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 10 } }
      : { frame: false }),
    backgroundColor: '#0a0d12',
    title: 'Orbital',
    // In dev the host process is electron.exe, so without an explicit icon the
    // taskbar/Alt-Tab show the generic Electron logo. Point at the source icon
    // (build/ isn't shipped, but a packaged build embeds it in the exe instead).
    // Linux takes a PNG; macOS ignores this and uses the bundle's icon.
    icon: app.isPackaged
      ? undefined
      : join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false
    }
  })

  win.once('ready-to-show', () => win.show())

  // The renderer's static <title> would reset the window title to plain
  // "Orbital" on every (re)load; the workspace-aware title is owned by
  // runtime.refreshWindowTitle().
  win.on('page-title-updated', (e) => e.preventDefault())

  // Push the initial state once the renderer is live, and restore the
  // persisted UI zoom (a reload resets Chromium's level for the document).
  win.webContents.on('did-finish-load', () => {
    zoom.apply(win)
    runtime.broadcastState()
  })

  // Ctrl+Shift+R (Cmd+Shift+R on macOS) reloads the window. Handled in the main process (not a renderer
  // keydown listener) so it still fires when the renderer itself is wedged —
  // which is exactly when a reload is most useful. The zoom shortcuts
  // (Ctrl +/-/0) live here too, so they work with focus in a terminal, where
  // xterm would otherwise swallow the keystroke.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && primaryModHeld(input) && input.shift && !input.alt && input.code === 'KeyR') {
      event.preventDefault()
      win.webContents.reloadIgnoringCache()
      return
    }
    // Ctrl+Shift+P opens the command palette. Handled here for the same reason
    // the zoom shortcuts are: with focus in a terminal, xterm swallows the
    // keystroke before any renderer listener sees it, and the palette has to
    // work from wherever you happen to be looking. (Plain Ctrl+P is left alone
    // on purpose — it is readline's "previous command", and taking it from
    // every shell in the cockpit would cost more than it gives. The renderer
    // binds it only while focus is outside a terminal.)
    const prefix = paletteShortcutPrefix(input)
    if (prefix !== null) {
      event.preventDefault()
      win.webContents.send(IPC.evtOpenPalette, prefix)
      return
    }
    if (isReopenChatShortcut(input)) {
      event.preventDefault()
      win.webContents.send(IPC.evtReopenClosedChat)
      return
    }
    if (zoom.handleInput(win, input)) event.preventDefault()
  })

  // Dev diagnostics: surface renderer console + load/crash failures in the terminal.
  if (RENDERER_URL) {
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      const tag = level >= 3 ? 'error' : level === 2 ? 'warn' : 'log'
      console.log(`[renderer:${tag}] ${message}${line ? ` (${sourceId}:${line})` : ''}`)
    })
    win.webContents.on('did-fail-load', (_e, code, desc, url) =>
      console.error(`[renderer] did-fail-load ${code} ${desc} ${url}`)
    )
    win.webContents.on('render-process-gone', (_e, details) =>
      console.error('[renderer] render-process-gone', details.reason)
    )
  }

  const load = RENDERER_URL ? win.loadURL(RENDERER_URL) : win.loadFile(join(__dirname, '../renderer/index.html'))
  // Otherwise a failed initial load in a packaged build is a silent blank window.
  load.catch((err) => console.error('[main] window load failed:', err))

  return win
}

// A single instance keeps one owner of the control-channel pipe.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = runtime.window
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
    // The relaunch (e.g. from the taskbar jump list) bumped this workspace's
    // last_opened_at during its boot resolution before hitting the lock.
    refreshJumpList()
  })

  // Before anything resolves a command by name (agents, git, terminals).
  adoptLoginShellPath()

  app.whenReady().then(async () => {
    // No native menu bar on Windows/Linux — TitleBar draws the app menu. macOS
    // gets a minimal one, since that is where Cmd+C/V/Q and friends live there.
    Menu.setApplicationMenu(applicationMenu())
    // Register Orbital's identity with Windows so the shell attributes the taskbar
    // group, pinning and notifications to "Orbital" rather than to "Electron".
    app.setAppUserModelId(APP_ID)
    // The global DB opened (and migrated) during boot resolution; fold in any
    // files left behind by the short-lived files-as-source-of-truth design.
    migrateLegacyWorkspaceFiles(bootWorkspace.globalRoot)
    // Bring the opt-in debug logger up first thing so it can capture the rest of
    // startup. It writes to Electron's per-user logs dir and no-ops unless the
    // setting is on. The crash handlers add a log breadcrumb but must NOT change
    // the app's failure contract: they always mirror to console, and a fatal
    // uncaughtException still terminates. (Installing an uncaughtException
    // listener otherwise suppresses Node's default print-and-exit, silently
    // limping on in a corrupted state — and, with logging off, with no record.)
    logger.init(app.getPath('logs'))
    logger.setEnabled(getSettings().debugLogging)
    process.on('uncaughtException', (err) => {
      logger.error('uncaughtException', { message: err.message, stack: err.stack })
      console.error(err)
      app.exit(1)
    })
    process.on('unhandledRejection', (reason) => {
      logger.error('unhandledRejection', { reason: String(reason) })
      console.error(reason)
    })
    runtime.init()
    watchPtyExits()
    registerIpc()

    const win = createWindow()
    runtime.setWindow(win)
    win.on('closed', () => runtime.setWindow(null))

    resumeRepos()
    // Start the CLI control channel BEFORE respawning terminals so a single bad
    // worktree can never prevent the orbital-CLI pipe from coming up. The pipe is
    // scoped to this workspace so multiple instances never collide on one name.
    await runtime.control.start(handleControl, activeControlPipePath()).catch((err) => {
      console.error('control channel failed to start:', err)
    })
    resumeTerminals()
    // Delegation trees carry on where the last run left them: orphans placed,
    // cut-off children told to continue, undelivered messages delivered.
    void reconcileDelegations()

    // An AppImage's mount point moves every launch; keep the stable CLI copy
    // the Claude hooks point at current with this build (see appImageShimPath).
    if (process.env.APPIMAGE) appImageShimPath(process.env.APPIMAGE)

    // Publish the taskbar jump list of recent workspaces (boot resolution
    // already bumped this workspace's last_opened_at, so it sorts first).
    refreshJumpList()

    // Background update check against GitHub releases (no-op in dev).
    updater.init((channel, payload) => runtime.send(channel, payload))

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const w = createWindow()
        runtime.setWindow(w)
        w.on('closed', () => runtime.setWindow(null))
      }
    })
  }).catch((err) => {
    console.error('startup failed:', err)
  })

  // Quitting the app stops the agents (PTYs); minimizing does not (PRD §5, §12).
  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    updater.stop()
    stopWorktreesWatchers()
    // Before closeDb: the chat SDK processes are children that must not outlive the app.
    stopAllChatSessions()
    runtime.shutdown()
    closeDb()
  })
}
