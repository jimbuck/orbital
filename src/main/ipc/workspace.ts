import { spawn } from 'node:child_process'
import { app, dialog } from 'electron'
import { IPC } from '@shared/contract'
import { runtime, tables } from '../runtime'
import { logger } from '../services/logger'
import { getSettings, patchTouches, setSettings } from '../services/settings'
import { invalidateAgentSetup } from '../services/agents/chat/setup'
import { exportWorkspaceToFile, importWorkspaceFromFile } from '../services/workspaces'
import { refreshJumpList } from '../services/jump-list'
import { handle, broadcast } from './handle'

/**
 * Launch a separate Orbital instance scoped to `workspaceId`. Each workspace
 * gets its own profile dir (and control pipe), so it runs side by side with
 * this instance; if that workspace is already open, the child hits its
 * single-instance lock, focuses the existing window, and quits — either way
 * the caller just fires and forgets.
 */
function launchWorkspace(workspaceId: string): void {
  // Packaged: the exe IS the app. Dev: process.execPath is electron.exe, which
  // needs the app dir as its first argument (same shape electron-vite uses).
  const args = app.isPackaged
    ? ['--workspace-id', workspaceId]
    : [app.getAppPath(), '--workspace-id', workspaceId]
  spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref()
}

/** App state, settings, and the workspace picker. */
export function register(): void {
  const h = handle
  // ---- state / settings ----
  h(IPC.getState, () => runtime.appState())
  h(IPC.setSettings, (_e, patch) => {
    // Merges the patch's keys into the workspace's settings behind the facade,
    // leaving every key the renderer did not send untouched.
    const before = patchTouches(patch, 'agents') ? getSettings().agents : []
    const s = setSettings(patch)
    // Each side effect is gated on the key that actually drives it. Patches are
    // single-key and frequent — a theme click sends { theme }, an untouched Save
    // sends {} — so nothing here may run for a key the patch did not name.
    // (envSyncPatterns has no side effect: the patterns are read fresh at each
    // worktree creation and each explicit resync, and there is no watcher to
    // reconfigure.)
    //
    // Toggling periodicFetch starts/stops the background fetcher live.
    if (patchTouches(patch, 'periodicFetch')) runtime.configureFetch()
    // Toggling debug logging takes effect immediately (no restart needed). Gated
    // on the key, but the VALUE comes from the merged result rather than from the
    // patch: a patch that leaves debugLogging out must not be read as "turn it
    // off", and the stored value is the one another instance may have just set.
    if (patchTouches(patch, 'debugLogging')) logger.setEnabled(s.debugLogging)
    // A profile's exec path, config dir or env decides whether its chat setup
    // check passes, so a saved change re-runs the check on next use.
    if (patchTouches(patch, 'agents')) {
      const changed = new Set(
        [...before, ...s.agents]
          .filter((a) => JSON.stringify(before.find((b) => b.id === a.id)) !== JSON.stringify(s.agents.find((b) => b.id === a.id)))
          .map((a) => a.id)
      )
      for (const id of changed) invalidateAgentSetup(id)
    }
    broadcast()
    return s
  })

  // ---- workspaces ----
  h(IPC.listWorkspaces, () => tables.workspaces.list())

  h(IPC.openWorkspace, (_e, workspaceId) => {
    const info = tables.workspaces.get(workspaceId)
    if (!info) throw new Error('workspace not found')
    // Opening the workspace this instance already runs just means "focus me".
    if (workspaceId === tables.requireWorkspaceId()) {
      const win = runtime.window
      if (win) {
        if (win.isMinimized()) win.restore()
        win.focus()
      }
      return info
    }
    launchWorkspace(workspaceId)
    return info
  })

  h(IPC.createWorkspace, (_e, name) => {
    const trimmed = name.trim()
    if (!trimmed) return null
    const info = tables.workspaces.create(trimmed)
    launchWorkspace(info.id)
    return info
  })

  h(IPC.renameWorkspace, (_e, workspaceId, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    tables.workspaces.rename(workspaceId, trimmed)
    // The title-bar breadcrumb and the OS window title show the current
    // workspace's name.
    if (workspaceId === tables.requireWorkspaceId()) {
      broadcast()
      runtime.refreshWindowTitle()
    }
    refreshJumpList()
  })

  h(IPC.removeWorkspace, (_e, workspaceId) => {
    // Deleting the workspace out from under this window would strand it; the
    // picker greys out the current workspace instead. (An instance of ANOTHER
    // workspace being open while it's deleted is the user's call — its window
    // keeps running on in-memory state until closed.)
    if (workspaceId === tables.requireWorkspaceId()) {
      throw new Error('switch to another workspace before deleting this one')
    }
    tables.workspaces.remove(workspaceId)
    refreshJumpList()
    return tables.workspaces.list()
  })

  h(IPC.exportWorkspace, async (_e, workspaceId) => {
    const ws = tables.workspaces.get(workspaceId)
    if (!ws) throw new Error('workspace not found')
    const win = runtime.window ?? undefined
    const opts = {
      title: 'Export workspace',
      defaultPath: `${ws.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.workspace.yaml`,
      filters: [{ name: 'Orbital workspace', extensions: ['yaml', 'yml'] }]
    }
    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (result.canceled || !result.filePath) return null
    exportWorkspaceToFile(workspaceId, result.filePath)
    return result.filePath
  })

  h(IPC.importWorkspace, async () => {
    const win = runtime.window ?? undefined
    const opts = {
      title: 'Import workspace',
      filters: [{ name: 'Orbital workspace', extensions: ['yaml', 'yml'] }],
      properties: ['openFile' as const]
    }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (result.canceled || result.filePaths.length === 0) return null
    return importWorkspaceFromFile(result.filePaths[0]) // throws readable errors
  })
}
