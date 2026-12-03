import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { ChevronRight, Folder, FolderOpen, RefreshCw } from 'lucide-react'
import type { FileNode, GitFileState } from '@shared/types'
import { fileIcon } from '@renderer/lib/fileIcons'
import { useFileTree } from '@renderer/lib/fileTree'
import { useStore, activeWorktree, activePaneId } from '@renderer/store'
import { fileTabsOf, followRename, isWithin, movedPath, openFile, samePath } from '@renderer/lib/openTab'
import { paneIds } from '@renderer/lib/paneTarget'
import { fireAndForget } from '@renderer/lib/bridge'
import { clampMenuPos, type MenuPos } from '../rail/menu'
import FileContextMenu, { FILE_MENU_WIDTH, type FileMutation } from '../body/FileContextMenu'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/** Single-letter git badge + tint for a changed file. */
function gitBadge(state: GitFileState): { letter: string; cls: string } {
  switch (state) {
    case 'added':
      return { letter: 'A', cls: 'bg-green/15 text-green-2' }
    case 'deleted':
      return { letter: 'D', cls: 'bg-red/15 text-red-2' }
    case 'renamed':
      return { letter: 'R', cls: 'bg-accent/15 text-blue' }
    case 'copied':
      return { letter: 'C', cls: 'bg-accent/15 text-blue' }
    case 'conflicted':
      return { letter: 'U', cls: 'bg-red/15 text-red-2' }
    case 'untracked':
      return { letter: '?', cls: 'bg-line-2 text-muted' }
    default:
      return { letter: 'M', cls: 'bg-amber/15 text-amber-2' }
  }
}

/** The checkout root, as the file menu sees it when the tree's background is right-clicked. */
const ROOT_NODE: FileNode = { name: '', path: '', type: 'dir' }

/**
 * Which folders were open, per Worktree. The tree remounts when the active
 * Worktree changes; this lets switching back find the folders as they were.
 */
const expandedByWorktree = new Map<string, Record<string, boolean>>()

/** Forget every Worktree's open folders (tests). */
export function __resetFilesPanel(): void {
  expandedByWorktree.clear()
}

/**
 * The side panel's file explorer: the active Worktree's files as a tree, with
 * git-state badges on changed files and a dot on folders holding changes.
 *
 * A click opens a file as the preview tab (the italic one the next click
 * replaces); a double-click opens it to stay. A folder click only expands or
 * collapses it. The file of the active pane's active tab is highlighted.
 * Right-click offers the file operations menu.
 *
 * `active` is true while the panel is the one showing in its group (and the
 * side panel is expanded); a hidden panel stays mounted, and its tree stops
 * refetching while `active` is false.
 */
export default function FilesPanel({ active }: { active: boolean }): JSX.Element {
  const worktree = useStore(activeWorktree)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {worktree ? (
        <FilesTree key={worktree.id} worktreeId={worktree.id} active={active} />
      ) : (
        <>
          <Header />
          <div className="px-[15px] text-[11.5px] text-faint">No worktree selected</div>
        </>
      )}
    </div>
  )
}

function Header({ onRefresh }: { onRefresh?: () => void }): JSX.Element {
  return (
    <div className="flex flex-none items-center justify-between px-[15px] pt-[13px] pb-[11px]">
      <span className="text-[11px] font-bold uppercase tracking-[0.9px] text-muted">Files</span>
      {onRefresh && (
        <button
          type="button"
          title="Refresh file tree"
          aria-label="Refresh file tree"
          onClick={onRefresh}
          className={`flex-none rounded p-0.5 text-faint hover:text-text-2 ${FOCUS}`}
        >
          <RefreshCw size={12} strokeWidth={1.5} />
        </button>
      )}
    </div>
  )
}

function FilesTree({ worktreeId, active }: { worktreeId: string; active: boolean }): JSX.Element {
  // Shared, per-worktree file tree: dedupes fetches with the file tabs and only
  // refetches on state changes while one of its consumers is showing.
  const { tree, refresh: refetchTree } = useFileTree(worktreeId, active)
  // Contents of expanded ignored directories, fetched on demand (the shared
  // tree collapses fully-ignored dirs to a single childless node).
  const [lazyChildren, setLazyChildren] = useState<Record<string, FileNode[]>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => expandedByWorktree.get(worktreeId) ?? {})
  useEffect(() => {
    expandedByWorktree.set(worktreeId, expanded)
  }, [worktreeId, expanded])
  const [menu, setMenu] = useState<{ node: FileNode; pos: MenuPos; shift: boolean } | null>(null)

  // The file of the active pane's active tab — what the tree highlights.
  const selectedPath = useStore((s) => {
    const w = s.worktrees.find((x) => x.id === worktreeId)
    if (!w) return null
    const paneId = activePaneId(s, worktreeId) ?? paneIds(w.layout)[0] ?? w.panes[0]?.id
    const pane = w.panes.find((p) => p.id === paneId)
    const tab = pane?.tabs.find((t) => t.id === pane.activeTabId)
    return tab?.type === 'file' ? (tab.config.filePath ?? null) : null
  })

  // Files with unsaved edits in this Worktree — the file menu warns before
  // deleting or renaming one of them.
  const unsavedKey = useStore((s) => {
    const w = s.worktrees.find((x) => x.id === worktreeId)
    if (!w) return ''
    return w.panes
      .flatMap((p) => p.tabs)
      .filter((t) => t.type === 'file' && s.dirtyTabs[t.id] && t.config.filePath)
      .map((t) => t.config.filePath!.replace(/\\/g, '/'))
      .join('\n')
  })
  const unsavedPaths = useMemo(() => (unsavedKey ? unsavedKey.split('\n') : []), [unsavedKey])

  // Directories containing at least one changed file get a dot in the tree.
  const changedDirs = useMemo(() => {
    const set = new Set<string>()
    const walk = (nodes: FileNode[]): boolean => {
      let any = false
      for (const n of nodes) {
        if (n.type === 'dir') {
          if (walk(n.children ?? [])) {
            set.add(n.path)
            any = true
          }
        } else if (n.gitState) {
          any = true
        }
      }
      return any
    }
    walk(tree)
    return set
  }, [tree])

  const loadDir = useCallback(
    (path: string): void => {
      void window.orbital
        .listDir(worktreeId, path)
        .then((kids) => setLazyChildren((m) => ({ ...m, [path]: kids })))
        .catch(() => {
          // Unreadable (e.g. removed since the tree was fetched) — stays empty.
          setLazyChildren((m) => ({ ...m, [path]: [] }))
        })
    },
    [worktreeId]
  )

  const previewFile = useCallback(
    (node: FileNode): void => void openFile(worktreeId, node.path, { preview: true }),
    [worktreeId]
  )
  const keepFile = useCallback(
    (node: FileNode): void => void openFile(worktreeId, node.path, { preview: false }),
    [worktreeId]
  )
  const toggle = useCallback((p: string): void => setExpanded((e) => ({ ...e, [p]: !e[p] })), [])

  const openMenu = useCallback((e: React.MouseEvent, node: FileNode): void => {
    e.preventDefault()
    e.stopPropagation()
    // The height passed to the clamp is the tallest variant (a changed file,
    // which adds the git block); over-estimating only biases the menu upward,
    // whereas under-estimating would let the bottom items fall off-screen.
    setMenu({ node, pos: clampMenuPos(e, FILE_MENU_WIDTH, 340), shift: e.shiftKey })
  }, [])

  /**
   * A file operation from the context menu landed. Refetch immediately rather
   * than waiting on the filesystem watcher — its broadcast is debounced, and a
   * tree that lags a click the user just made reads as a failure. The open
   * file tabs then have to be kept pointed at things that still exist.
   */
  const onFileMutated = (m: FileMutation): void => {
    setLazyChildren({})
    refetchTree()
    if (m.kind === 'created') {
      // Reveal what was just made: expand the directory it landed in, and
      // open a new file straight away (that's why you made it).
      const slash = m.path.lastIndexOf('/')
      if (slash !== -1) setExpanded((e) => ({ ...e, [m.path.slice(0, slash)]: true }))
      if (m.type === 'file') void openFile(worktreeId, m.path, { preview: false })
    } else if (m.kind === 'renamed') {
      // The file tabs follow it — including when what was renamed is a
      // directory above them — keeping what they hold, unsaved edits too.
      for (const t of fileTabsOf(worktreeId)) {
        const next = t.config.filePath ? movedPath(t.config.filePath, m.from, m.to) : null
        if (next !== null) fireAndForget(followRename(t, next))
      }
      // Expansion is keyed by path, so a renamed directory (or one under it)
      // carries its open/closed state across to the new key — otherwise
      // renaming an expanded folder snaps it shut in the user's face.
      setExpanded((e) => {
        let changed = false
        const out: Record<string, boolean> = {}
        for (const [key, isOpen] of Object.entries(e)) {
          const next = movedPath(key, m.from, m.to)
          if (next !== null) changed = true
          out[next ?? key] = isOpen
        }
        return changed ? out : e
      })
    } else {
      // Deleted: its tabs (everything under it, for a directory) close.
      for (const t of fileTabsOf(worktreeId)) {
        if (t.config.filePath && isWithin(t.config.filePath, m.path)) fireAndForget(window.orbital.closeTab(t.id))
      }
    }
  }

  return (
    <>
      <Header
        onRefresh={() => {
          // Drop lazily loaded ignored-dir contents too; expanded ones refetch.
          setLazyChildren({})
          refetchTree()
        }}
      />
      {/* Right-clicking the empty space under the rows opens the same menu
          on the checkout root (a row's own menu stops propagation first). */}
      <div
        data-testid="file-tree-body"
        className="min-h-0 flex-1 overflow-y-auto pb-1.5"
        onContextMenu={(e) => openMenu(e, ROOT_NODE)}
      >
        {tree.length === 0 ? (
          <div className="px-[15px] py-1 text-xs text-faint">No files</div>
        ) : (
          tree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              depth={0}
              expanded={expanded}
              toggle={toggle}
              onSelect={previewFile}
              onKeep={keepFile}
              selectedPath={selectedPath}
              changedDirs={changedDirs}
              lazyChildren={lazyChildren}
              loadDir={loadDir}
              onContextMenu={openMenu}
            />
          ))
        )}
      </div>

      {menu && (
        <FileContextMenu
          worktreeId={worktreeId}
          node={menu.node}
          pos={menu.pos}
          shiftAtOpen={menu.shift}
          unsavedPaths={unsavedPaths}
          onClose={() => setMenu(null)}
          onMutated={onFileMutated}
        />
      )}
    </>
  )
}

/* ---- File tree node ----------------------------------------------------- */

function TreeNode({
  node,
  depth,
  expanded,
  toggle,
  onSelect,
  onKeep,
  selectedPath,
  changedDirs,
  lazyChildren,
  loadDir,
  onContextMenu
}: {
  node: FileNode
  depth: number
  expanded: Record<string, boolean>
  toggle: (path: string) => void
  /** Click on a file: open it as the preview tab. */
  onSelect: (node: FileNode) => void
  /** Double-click on a file: open it to stay. */
  onKeep: (node: FileNode) => void
  /** The file of the active tab, highlighted. */
  selectedPath: string | null
  changedDirs: Set<string>
  lazyChildren: Record<string, FileNode[]>
  loadDir: (path: string) => void
  /** Right-click on this row — opens the file operations menu for its node. */
  onContextMenu: (e: React.MouseEvent, node: FileNode) => void
}): JSX.Element {
  const pad = { paddingLeft: depth * 12 + 8 }
  const open = node.type === 'dir' && !!expanded[node.path]
  // Ignored dirs arrive without children — fetch their contents when expanded
  // (and again after a manual refresh clears the lazy cache).
  const needsLoad = open && !!node.ignored && !node.children && !lazyChildren[node.path]
  useEffect(() => {
    if (needsLoad) loadDir(node.path)
  }, [needsLoad, node.path, loadDir])
  const dim = node.ignored ? 'opacity-60' : ''

  if (node.type === 'dir') {
    const dirty = changedDirs.has(node.path)
    const children = node.children ?? lazyChildren[node.path]
    return (
      <>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => toggle(node.path)}
          onContextMenu={(e) => onContextMenu(e, node)}
          style={pad}
          className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[12px] text-text-3 hover:bg-hover ${dim} ${FOCUS}`}
        >
          <ChevronRight
            size={13}
            strokeWidth={1.5}
            className={`flex-none text-faint transition-transform ${open ? 'rotate-90' : ''}`}
          />
          {open ? (
            <FolderOpen size={14} strokeWidth={1.5} className="flex-none text-muted" />
          ) : (
            <Folder size={14} strokeWidth={1.5} className="flex-none text-muted" />
          )}
          <span className="truncate">{node.name}</span>
          {dirty && !open && <span className="ml-auto mr-0.5 size-[5px] flex-none rounded-full bg-amber/70" />}
        </button>
        {open &&
          children?.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              toggle={toggle}
              onSelect={onSelect}
              onKeep={onKeep}
              selectedPath={selectedPath}
              changedDirs={changedDirs}
              lazyChildren={lazyChildren}
              loadDir={loadDir}
              onContextMenu={onContextMenu}
            />
          ))}
      </>
    )
  }

  const isSelected = selectedPath !== null && samePath(node.path, selectedPath)
  const badge = node.gitState ? gitBadge(node.gitState) : null
  const { Icon: NodeIcon, className: iconColor } = fileIcon(node.path)
  return (
    <button
      type="button"
      aria-current={isSelected || undefined}
      onClick={() => onSelect(node)}
      onDoubleClick={() => onKeep(node)}
      onContextMenu={(e) => onContextMenu(e, node)}
      style={pad}
      className={`flex w-full items-center gap-2 py-1 pr-2 text-left text-[12px] hover:bg-hover ${
        isSelected ? 'bg-accent/10 text-text' : 'text-text-3'
      } ${dim} ${FOCUS}`}
    >
      {badge ? (
        <span
          className={`flex size-3.5 flex-none items-center justify-center rounded-[3px] font-mono text-[9px] font-bold ${badge.cls}`}
        >
          {badge.letter}
        </span>
      ) : (
        <NodeIcon size={13} strokeWidth={1.5} className={`flex-none ${iconColor}`} />
      )}
      <span className="truncate font-mono text-[11.5px]">{node.name}</span>
    </button>
  )
}
