import { shell, webContents } from 'electron'
import { IPC } from '@shared/contract'
import { isOpenableExternalUrl } from '@shared/urls'
import { runtime, tables } from '../runtime'
import { git } from '../services/git'
import { logger } from '../services/logger'
import { spawnExternalTerminal } from '../services/external-terminal'
import { spawnExternalEditor } from '../services/external-editor'
import { getSettings } from '../services/settings'
import { createTabInWorktree } from '../tabs'
import { handle } from './handle'
import { projectSessionPath, repoPathOf, worktreeRepoPath } from './resolve'

/** Where each registered browser tab's popups open, by its guest's webContents id. */
const browserViews = new Map<number, { worktreeId: string; paneId: string }>()

/** How long a blank popup has to navigate somewhere before it is shown as the window it is. */
const POPUP_WAIT_MS = 3000
const CAPTURE_MAX_WIDTH = 1600
const CAPTURE_MAX_PNG_BYTES = 3 * 1024 * 1024

/** What a popup may become: a page an Orbital browser tab can load. */
function isTabUrl(url: string): boolean {
  return /^(https?|blob):/i.test(url)
}

/** A browser tab's guest page, and only that: the renderer names it by id. */
function guestOf(webContentsId: number): Electron.WebContents {
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') throw new Error(`no browser view ${webContentsId}`)
  return wc
}

/** Hand-offs to the OS and the embedded browser: external links, webview popups, Explorer, external terminals. */
export function register(): void {
  const h = handle
  // ---- browser / window ----
  // Renderer-supplied and OS-launched: only schemes a browser handles (see urls.ts).
  h(IPC.openExternal, (_e, url) => {
    if (!isOpenableExternalUrl(url)) throw new Error(`refusing to open ${JSON.stringify(url)}: not a web or mail link`)
    return shell.openExternal(url)
  })
  // A <webview>'s popups (Ctrl/Cmd-click, target=_blank, window.open) can only be
  // intercepted on the guest's webContents in main. Route them to a NEW internal
  // browser tab in the same worktree/pane and deny the real popup window.
  h(IPC.registerBrowserView, (_e, webContentsId, worktreeId, paneId) => {
    const wc = guestOf(webContentsId)
    // Called on every page load of the tab: the pane is refreshed (the tab may
    // have moved), the listeners are bound once.
    const known = browserViews.get(wc.id)
    browserViews.set(wc.id, { worktreeId, paneId })
    if (known) return
    wc.once('destroyed', () => browserViews.delete(webContentsId))

    const openAsTab = (url: string): void => {
      const at = browserViews.get(webContentsId)
      if (!at || !tables.worktrees.get(at.worktreeId)) return
      createTabInWorktree(at.worktreeId, at.paneId, 'browser', { url })
      runtime.broadcastState()
    }

    wc.setWindowOpenHandler((details) => {
      const url = details.url
      if (isTabUrl(url)) {
        openAsTab(url)
        return { action: 'deny' }
      }
      // A blank popup is one the page fills itself: `window.open()` then
      // `w.location = url` (Azure DevOps' "View raw log", OAuth flows). Let it
      // open, unseen, and turn its first real navigation into a tab.
      if (url === '' || url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { show: false } }
      logger.info('browser popup refused', { url: url.slice(0, 200) })
      return { action: 'deny' }
    })

    wc.on('did-create-window', (win) => {
      let settled = false
      const settle = (): void => {
        settled = true
        clearTimeout(timer)
      }
      win.webContents.on('did-start-navigation', (details) => {
        if (settled || !details.isMainFrame || !isTabUrl(details.url)) return
        settle()
        openAsTab(details.url)
        win.destroy()
      })
      // Nothing navigated: the page wrote the popup's content itself, so the
      // window is the only place it can be seen. Show it as it is.
      const timer = setTimeout(() => {
        if (settled || win.isDestroyed()) return
        settle()
        win.show()
      }, POPUP_WAIT_MS)
      win.once('closed', settle)
    })
  })
  h(IPC.browserCopyImageAt, (_e, webContentsId, x, y) => {
    guestOf(webContentsId).copyImageAt(Math.round(x), Math.round(y))
  })
  h(IPC.browserCapture, async (_e, webContentsId) => {
    let image = await guestOf(webContentsId).capturePage()
    const { width } = image.getSize()
    if (width > CAPTURE_MAX_WIDTH) image = image.resize({ width: CAPTURE_MAX_WIDTH, quality: 'good' })
    const png = image.toPNG()
    // A busy page as PNG can outgrow what a chat image may be; JPEG keeps it small.
    if (png.length <= CAPTURE_MAX_PNG_BYTES) return { mediaType: 'image/png', data: png.toString('base64'), name: 'page.png' }
    return { mediaType: 'image/jpeg', data: image.toJPEG(85).toString('base64'), name: 'page.jpg' }
  })
  /* ---- OS hand-offs ------------------------------------------------------
   *
   * These three used to take an absolute path straight from the renderer, so
   * `shell.openPath('C:\\evil.exe')` was one compromised-renderer message
   * away — the strongest of the three, since openPath LAUNCHES whatever it is
   * given with its registered application. They now take the same
   * `(worktreeId, path)` pair as every other file operation and do the
   * resolution here, so the absolute path handed to Electron is one main
   * derived itself from a checkout it knows about.
   *
   * The gate is the LEXICAL `resolveInRepo`, on all three, and that is a
   * decision rather than an oversight — so it is worth writing down what it
   * does not catch. A symlink or junction committed inside the checkout is a
   * directory entry like any other; the OS follows it, so `link/app.exe` (or
   * `link` itself) can resolve anywhere on the machine and still be handed to
   * `shell.openPath`. `resolveInRepoReal` was weighed for this and turned down:
   *
   *  - It would only half-close it. That gate resolves the ANCESTORS and leaves
   *    the final segment alone on purpose (so a link entry can be renamed and
   *    binned like the ordinary directory entry it is), which means the natural
   *    shape here — one committed symlink aimed at an executable, named
   *    directly — sails straight through it. Only a target NESTED under a
   *    linked directory would be refused. A leaf-resolving variant would close
   *    that, at the cost below, and it exists nowhere else in the codebase.
   *  - The cost is a false rejection of exactly what the user clicked. These
   *    three act on an entry the tree is showing, and some of those entries are
   *    links out of the checkout by design: a junction-backed folder someone
   *    dropped in the working copy, a package pulled in by `npm link` /
   *    `pnpm link --global`, a yarn `link:`/`portal:` dependency, or a monorepo
   *    workspace rooted ABOVE the checkout. (Not, note, an ordinary install:
   *    pnpm's default hoisted layout leaves no symlinks under `node_modules` at
   *    all, and even `node-linker=isolated` points its links back INTO the
   *    checkout, at `node_modules/.pnpm/…`. Its link to the global store is a
   *    HARDLINK, which `realpath` does not follow — so real-path containment
   *    would not have rejected a plain `pnpm install` tree. The escaping cases
   *    are real but narrower than "every node_modules".) Refusing to reveal a
   *    file the tree just drew is still a bug the user meets; the escape is one
   *    they have to be attacked with.
   *  - And it would not buy the guarantee it looks like it buys. Containment
   *    here is least-authority scoping — main never takes an absolute path from
   *    the renderer on faith — not an exploit barrier, because there isn't one
   *    to be had at this layer: a payload committed IN the checkout satisfies
   *    every containment gate there is, so real-path resolution changes which
   *    file can be launched, not whether one can be. And a renderer compromised
   *    enough to call these unattended already has `IPC.createTab` +
   *    `IPC.terminalInput`, i.e. arbitrary commands in a PTY, by design —
   *    Orbital is a terminal multiplexer. Nothing decided here narrows that.
   *
   * What the gate does earn is real: the renderer can only name entries in a
   * checkout main already knows about, `..` and absolute paths are refused with
   * a message, and every caller is an explicit click on a visible entry.
   *
   * An empty `path` means the checkout root, which is what a Worktree row's
   * "Open in Explorer" / "Open in External Terminal" want. A REPO header's
   * two equivalents do not come through here at all — see the repo-scoped
   * pair below, which need no Worktree to exist.
   */
  const worktreePath = (worktreeId: string, path: string): string =>
    git.resolveInRepo(worktreeRepoPath(worktreeId), path)

  h(IPC.openPath, async (_e, worktreeId, path) => {
    // `shell.openPath` reports failure by RESOLVING with a message rather than
    // rejecting, so without this an unopenable file is a silent no-op — the
    // context menu closes and nothing happens. Rethrowing puts the OS's own
    // words in front of the user from the file context menu; the rail's
    // callers have no error line and route through `fireAndForget`, so there
    // the rejection lands in the app log (the handler wrapper logs it) instead.
    const err = await shell.openPath(worktreePath(worktreeId, path))
    if (err) throw new Error(err)
  })
  // showItemInFolder, not openPath: this opens the CONTAINING folder with the
  // item selected, which is what "Reveal in File Explorer" means for a file
  // (openPath on a file would launch its default application instead).
  h(IPC.revealPath, (_e, worktreeId, path) => {
    shell.showItemInFolder(worktreePath(worktreeId, path))
  })
  h(IPC.openLogFolder, async () => {
    // Reveal the rotating debug-log folder in Explorer so users can grab the file.
    // No containment check: the path is `logger.dir`, main's own, not the
    // renderer's — there is nothing here for a caller to influence.
    await shell.openPath(logger.dir)
  })
  h(IPC.openInTerminal, (_e, worktreeId, path) => {
    spawnExternalTerminal(worktreePath(worktreeId, path))
  })
  h(IPC.openInEditor, (_e, worktreeId, path) =>
    spawnExternalEditor(getSettings().externalEditor, worktreePath(worktreeId, path))
  )

  /* ---- Repo-scoped hand-offs -------------------------------------------
   *
   * The rail's repo header offers "Open in Explorer" and "Open in External
   * Terminal" too, and those cannot route through the pair above. Both of those
   * need a Worktree id, and a repo does not always have one: the root row is
   * created by `reconcileRepoWorktrees`, which returns without touching the
   * stored rows when `git worktree list` fails — a directory that was never a
   * repo, or is no longer readable. That is a PERMANENT state, not a gap before
   * the first scan, and it is precisely the state in which a user reaches for
   * "open the folder and let me look at why".
   *
   * So these two take a repo id and NOTHING else. The directory comes from
   * `repo.repoPath`, which main stored when the user picked the folder — the
   * same provenance as `worktreeRepoPath`'s `w.path`, and equally not something
   * the renderer can influence. With no renderer-supplied path in the call
   * there is nothing to contain, which is why `resolveInRepo` is absent here
   * rather than skipped: it would be gating a string main wrote itself. The
   * alternative — letting the renderer pass the absolute path it can see in the
   * rail — is the exact shape this PR removed, and is not coming back.
   */
  h(IPC.openRepoPath, async (_e, repoId) => {
    // Same resolve-with-a-message quirk as `IPC.openPath` above; rethrowing is
    // what puts "the folder is gone" in front of a user whose repo moved.
    const err = await shell.openPath(repoPathOf(repoId))
    if (err) throw new Error(err)
  })
  h(IPC.openRepoInTerminal, (_e, repoId) => {
    spawnExternalTerminal(repoPathOf(repoId))
  })
  // The project twins: an id only, and main picks the directory it stored
  // (the home repo's path, else the root folder).
  h(IPC.openProjectPath, async (_e, projectId) => {
    const err = await shell.openPath(projectSessionPath(projectId))
    if (err) throw new Error(err)
  })
  h(IPC.openProjectInTerminal, (_e, projectId) => {
    spawnExternalTerminal(projectSessionPath(projectId))
  })
}
