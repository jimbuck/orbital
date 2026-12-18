import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { Pencil, CircleOff, FolderOpen, RefreshCw, Terminal, FolderX, Trash2 } from 'lucide-react'
import type { Worktree } from '@shared/types'
import { useStore } from '@renderer/store'
import { Spinner, StatusDot, worktreeStatusLabel, worktreeStatusTextClass } from '@renderer/lib/status'
import { ContextMenu, MenuItem, MenuConfirm, clampMenuPos, type MenuPos } from './menu'
import { AgentsWaitingPill } from './AgentsWaitingPill'
import { fireAndForget } from '@renderer/lib/bridge'
import { fileManagerName } from '@renderer/lib/platform'

type DeleteMode = 'none' | 'confirm' | 'force'

/**
 * The env-file resync's in-menu steps. It overwrites files the user may have
 * edited locally, so it confirms first; `done` keeps the count on screen until
 * the menu is dismissed, since a copy that closed the menu would be
 * indistinguishable from a click that missed.
 */
type SyncStep = { kind: 'none' } | { kind: 'confirm' } | { kind: 'busy' } | { kind: 'done'; copied: number }

/**
 * A single linked Worktree entry inside an expanded repo (the root Worktree
 * is the repo header itself). Click selects it; the leading dot + optional
 * "needs you" label carry its status. Right-click opens a context menu (rename
 * inline, force-clear a stuck status, close keeping the worktree, or delete the
 * worktree).
 */
export default function WorktreeRow({ worktree }: { worktree: Worktree }): JSX.Element {
  const setActiveWorktree = useStore((s) => s.setActiveWorktree)
  const isActive = useStore((s) => s.activeWorktreeId === worktree.id)
  const settingUp = useStore((s) => s.settingUpWorktrees.includes(worktree.id))
  const isDone = worktree.status === 'done'

  const [menu, setMenu] = useState<MenuPos | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(worktree.name)
  const [del, setDel] = useState<DeleteMode>('none')
  const [error, setError] = useState<string | null>(null)
  // Set while a remove is in flight — `git worktree remove` takes a few seconds,
  // so the row shows a spinner and the confirm button locks.
  const [removing, setRemoving] = useState<'closing' | 'deleting' | null>(null)
  const [sync, setSync] = useState<SyncStep>({ kind: 'none' })
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (renaming) inputRef.current?.select()
  }, [renaming])

  const closeMenu = (): void => {
    // Keep the menu up while a sync runs, so its result lands somewhere.
    if (sync.kind === 'busy') return
    setMenu(null)
    setDel('none')
    setSync({ kind: 'none' })
    setError(null)
  }

  const openMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    // Nothing on the menu applies to a worktree that is on its way out.
    if (removing) return
    setDel('none')
    setSync({ kind: 'none' })
    setError(null)
    setMenu(clampMenuPos(e, 200, 200))
  }

  /**
   * Copy the root checkout's env files into this worktree again. The only way
   * a worktree's synced files change after creation — there is no watcher, on
   * purpose (see main/services/env-sync.ts) — so this is where "the root's
   * .env changed" gets acted on. Overwrites, hence the confirm step.
   */
  const syncEnv = async (): Promise<void> => {
    if (sync.kind === 'busy') return
    setSync({ kind: 'busy' })
    setError(null)
    try {
      const { copied } = await window.orbital.syncWorktreeEnv(worktree.id)
      setSync({ kind: 'done', copied: copied.length })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to sync env files.')
      setSync({ kind: 'confirm' })
    }
  }

  const startRename = (): void => {
    setDraft(worktree.name)
    setRenaming(true)
    closeMenu()
  }
  const commitRename = (): void => {
    const name = draft.trim()
    setRenaming(false)
    if (name && name !== worktree.name) void window.orbital.renameWorktree(worktree.id, name)
  }
  const onRenameKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setRenaming(false)
    }
  }

  // Force-reset an out-of-sync status (e.g. a spinner wedged by a lost hook event).
  const clearStatus = (): void => {
    void window.orbital.clearWorktreeStatus(worktree.id)
    closeMenu()
  }

  /**
   * Runs in the background: the menu closes at once and the row itself shows
   * "deleting…" / "closing…", so the rest of the app stays usable while git
   * works. Only a refusal brings the menu back, at the same spot, with the
   * error and the force step.
   */
  const remove = async (removeWorktree: boolean, force = false): Promise<void> => {
    if (removing) return
    const at = menu
    setRemoving(removeWorktree ? 'deleting' : 'closing')
    setMenu(null)
    setDel('none')
    setError(null)
    try {
      await window.orbital.removeWorktree(worktree.id, { removeWorktree, force })
      setRemoving(null)
    } catch (e) {
      // git refuses a dirty worktree without --force; offer a force step.
      setRemoving(null)
      setError(e instanceof Error ? e.message : 'Failed to remove the Worktree.')
      setDel(removeWorktree ? 'force' : 'none')
      if (at) setMenu(at)
    }
  }

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={() => !renaming && setActiveWorktree(worktree.id)}
        onKeyDown={(e) => {
          if (!renaming && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            setActiveWorktree(worktree.id)
          }
        }}
        onContextMenu={openMenu}
        className={`flex w-full cursor-pointer items-center gap-[9px] rounded-[7px] px-[9px] py-[7px] text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
          isActive ? 'bg-panel-2' : 'hover:bg-hover'
        } ${isDone ? 'opacity-60' : ''}`}
      >
        <span className="flex w-[11px] flex-none items-center justify-center">
          {settingUp || removing ? (
            <Spinner className="text-[10px] text-working" />
          ) : (
            <StatusDot status={worktree.status} />
          )}
        </span>

        <span className="min-w-0 flex-1">
          {renaming ? (
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onRenameKey}
              onBlur={commitRename}
              onClick={(e) => e.stopPropagation()}
              className="allow-select w-full rounded border border-accent/60 bg-bg px-1 py-0.5 text-[12.5px] font-semibold text-text outline-none"
            />
          ) : (
            <>
              <span
                className={`block truncate text-[12.5px] ${isActive ? 'font-bold' : 'font-semibold'} ${
                  isActive ? 'text-text' : isDone ? 'text-text-3' : 'text-text-2'
                }`}
              >
                {worktree.name}
              </span>
              <span className="mt-[2px] block truncate font-mono text-[10px] text-faint">{worktree.branch}</span>
            </>
          )}
        </span>

        {!renaming && !removing && <AgentsWaitingPill worktreeId={worktree.id} />}

        {!renaming && removing ? (
          <span
            className="flex-none whitespace-nowrap text-[9.5px] font-semibold text-red-2"
            title={removing === 'deleting' ? 'Removing the worktree from disk…' : 'Closing the worktree…'}
          >
            {removing === 'deleting' ? 'deleting…' : 'closing…'}
          </span>
        ) : !renaming && settingUp ? (
          <span
            className="flex-none whitespace-nowrap text-[9.5px] font-semibold text-blue"
            title="Copying dependencies (node_modules) into the new worktree…"
          >
            setting up…
          </span>
        ) : (
          !renaming &&
          worktree.status === 'needs_attention' && (
            <span
              className={`flex-none whitespace-nowrap text-[9.5px] font-bold ${worktreeStatusTextClass(worktree.status)}`}
            >
              {worktreeStatusLabel(worktree.status)}
            </span>
          )
        )}
      </div>

      {menu && (
        <ContextMenu pos={menu} width={200} onClose={closeMenu}>
          {/* A Close that failed: the error above the usual items. */}
          {del === 'none' && sync.kind === 'none' && error && (
            <div className="px-2 py-2 text-[11.5px] text-red-2">{error}</div>
          )}

          {del === 'none' && !removing && (sync.kind === 'confirm' || sync.kind === 'busy') && (
            <MenuConfirm
              message="Copy env files from the root checkout?"
              hint="Files matching the sync patterns are overwritten with the root's copies."
              confirmLabel="Sync"
              danger={false}
              busy={sync.kind === 'busy'}
              busyLabel="Syncing…"
              error={error}
              onConfirm={() => void syncEnv()}
              onCancel={() => {
                setSync({ kind: 'none' })
                setError(null)
              }}
            />
          )}

          {del === 'none' && !removing && sync.kind === 'done' && (
            <div className="px-2 py-2 text-[11.5px] text-text-3">
              {sync.copied === 0
                ? 'No env files matched the sync patterns.'
                : `Copied ${sync.copied} env file${sync.copied === 1 ? '' : 's'} from the root checkout.`}
            </div>
          )}

          {del === 'none' && !removing && sync.kind === 'none' && (
            <>
              <MenuItem icon={<Pencil size={13} strokeWidth={1.5} />} label="Rename" onClick={startRename} />
              <MenuItem
                icon={<CircleOff size={13} strokeWidth={1.5} />}
                label="Clear Status"
                onClick={clearStatus}
              />
              {/* `''` is the Worktree root: main turns the id into the checkout
                  path itself, so the renderer never names a path to the OS. */}
              <MenuItem
                icon={<FolderOpen size={13} strokeWidth={1.5} />}
                label={`Open in ${fileManagerName}`}
                onClick={() => {
                  fireAndForget(window.orbital.openPath(worktree.id, ''))
                  closeMenu()
                }}
              />
              <MenuItem
                icon={<Terminal size={13} strokeWidth={1.5} />}
                label="Open in External Terminal"
                onClick={() => {
                  fireAndForget(window.orbital.openInTerminal(worktree.id, ''))
                  closeMenu()
                }}
              />
              <MenuItem
                icon={<RefreshCw size={13} strokeWidth={1.5} />}
                label="Sync env files from root"
                hint="overwrites"
                onClick={() => setSync({ kind: 'confirm' })}
              />
              <MenuItem
                icon={<FolderX size={13} strokeWidth={1.5} />}
                label="Close Worktree"
                hint="keep worktree"
                onClick={() => void remove(false)}
              />
              <div className="my-1 h-px bg-soft" />
              <MenuItem
                icon={<Trash2 size={13} strokeWidth={1.5} />}
                label="Delete worktree"
                danger
                onClick={() => setDel('confirm')}
              />
            </>
          )}

          {del === 'confirm' && (
            <MenuConfirm
              message="Remove this Worktree and delete it?"
              confirmLabel="Delete"
              danger={false}
              busy={removing !== null}
              busyLabel="Deleting…"
              onConfirm={() => void remove(true)}
              onCancel={closeMenu}
            />
          )}

          {del === 'force' && (
            <MenuConfirm
              message={error || 'The worktree has uncommitted changes.'}
              hint="Force-removing discards them."
              confirmLabel="Force remove"
              busy={removing !== null}
              busyLabel="Removing…"
              onConfirm={() => void remove(true, true)}
              onCancel={closeMenu}
            />
          )}
        </ContextMenu>
      )}
    </>
  )
}
