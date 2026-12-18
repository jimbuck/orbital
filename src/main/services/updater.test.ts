// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  updater: {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    on: vi.fn(),
    checkForUpdates: vi.fn(async () => undefined),
    quitAndInstall: vi.fn()
  }
}))

vi.mock('electron', () => ({ app: { isPackaged: true, quit: vi.fn() }, dialog: { showMessageBox: vi.fn() } }))
vi.mock('electron-updater', () => ({ autoUpdater: hoisted.updater }))
vi.mock('../db/repositories', () => ({ requireWorkspaceId: () => 'ws1', workspaces: { list: () => [], touchOpened: vi.fn() } }))
vi.mock('./logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }))
vi.mock('./peer-instances', () => ({ findLivePeers: vi.fn(async () => []), peerUpdatePrompt: vi.fn(), quitPeers: vi.fn() }))

import { updater } from './updater'

describe('the updater', () => {
  it('downloads in the background but installs only from the Update button, never because a window closed', async () => {
    updater.init(() => {})
    updater.stop()
    expect(hoisted.updater.autoDownload).toBe(true)
    // Quitting one workspace's window must not run the installer (it would close the others).
    expect(hoisted.updater.autoInstallOnAppQuit).toBe(false)

    const downloaded = hoisted.updater.on.mock.calls.find(([event]) => event === 'update-downloaded')?.[1] as (info: { version: string }) => void
    downloaded({ version: '9.9.9' })
    await updater.install(null)
    expect(hoisted.updater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })
})
