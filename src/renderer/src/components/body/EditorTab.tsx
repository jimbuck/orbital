import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Folder, FolderOpen, RefreshCw, X } from 'lucide-react'
import { fileIcon } from '@renderer/lib/fileIcons'
import type { Tab, FileNode, GitFileState } from '@shared/types'
import { findNode, useFileTree } from '@renderer/lib/fileTree'
import { imageMime } from '@renderer/lib/markdownAssets'
import { clampMenuPos, type MenuPos } from '../rail/menu'
import FileContextMenu, { FILE_MENU_WIDTH, type FileMutation } from './FileContextMenu'
import { fireAndForget } from '@renderer/lib/bridge'
import { useStore } from '@renderer/store'
import { cleanIpcError } from '@renderer/lib/ipcError'
import DiffView from './DiffView'
import PanelResizeHandle from '../PanelResizeHandle'
import { usePanelWidth } from '@renderer/lib/usePanelWidth'
import { clampTreeWidth, treeMaxWidth, TREE_DEFAULT_WIDTH, TREE_MIN_WIDTH } from '@renderer/lib/editorTreeWidth'
import FolderView, { clearThumbnailCache } from './FolderView'
import CodeEditor from './CodeEditor'
import { ImageView, Preview, previewKind } from './FilePreview'
import UnsavedPrompt from './UnsavedPrompt'
import {
  NOTHING_OPEN,
  cancelClose,
  close,
  edit,
  fileAt,
  followGit,
  isDirty,
  keep,
  loadFailed,
  loadNeeds,
  loadSettled,
  loadStarted,
  loaded,
  movedPath,
  remove,
  rename,
  request,
  requestClose,
  saveFailed,
  saved,
  select,
  setMode,
  show,
  showFolder,
  type OpenFile,
  type OpenFiles,
  type ViewMode
} from '@renderer/lib/openFiles'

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

/* ---- Open files ---------------------------------------------------------- */

/**
 * The open requests (store.editorOpen) an editor tab has already acted on.
 *
 * The store keeps the last request for good, so a tab has to know which ones
 * it has dealt with — and that memory has to outlive the component: a tab that
 * is remounted (moved to another pane) must not replay a request it answered
 * before, while a tab mounting for the FIRST time must answer the one waiting
 * for it. A search hit with no editor to land in creates the tab and asks for
 * its line straight away, before the new tab has rendered. Kept by request
 * object, so nothing has to be cleared: a request is dropped with the store's
 * reference to it.
 */
const answeredRequests = new WeakSet<object>()

const baseName = (path: string): string => path.split('/').pop() || path

/**
 * One open file in the strip: icon, name, and a close control that doubles as
 * the unsaved marker — a dot while the file has edits, which becomes the X as
 * soon as the pointer is over the pill (VS Code's convention, so the dot never
 * has to be aimed at). Middle-click closes, like a browser tab. The whole pill
 * is the tab; the X inside it is its own button, so the two never fight.
 */
function FilePill({
  file,
  active,
  onSelect,
  onKeep,
  onClose
}: {
  file: OpenFile
  active: boolean
  onSelect: () => void
  /** Double-click: turn the preview into a file that stays open. */
  onKeep: () => void
  onClose: () => void
}): JSX.Element {
  const dirty = isDirty(file)
  const name = baseName(file.path)
  const { Icon, className: iconColor } = fileIcon(file.path)
  const ref = useRef<HTMLDivElement>(null)
  // A strip that overflows scrolls the newly active pill into view, so opening
  // a sixth file never lands on a pill you can't see. (jsdom has no scrollIntoView.)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div
      ref={ref}
      role="tab"
      aria-selected={active}
      aria-label={file.path}
      title={file.path}
      tabIndex={0}
      data-dirty={dirty || undefined}
      data-preview={file.preview || undefined}
      onClick={onSelect}
      onDoubleClick={onKeep}
      onMouseDown={(e) => {
        // Middle button: no autoscroll cursor while we close the pill.
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button === 1) onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        } else if (e.key === 'Delete') {
          e.preventDefault()
          onClose()
        }
      }}
      className={`group flex h-[26px] flex-none cursor-pointer select-none items-center gap-1.5 rounded-chip pl-2 pr-1 text-[11.5px] ${
        active ? 'bg-accent/12 text-text' : 'text-muted hover:bg-hover hover:text-text-2'
      } ${FOCUS}`}
    >
      {/* The type colour stays on the inactive pills too, just quieter: the
          strip is scanned for "where did the yaml one go", and a column of
          grey marks answers that no faster than reading every name. */}
      <Icon size={12} strokeWidth={1.5} className={`flex-none ${iconColor} ${active ? '' : 'opacity-70'}`} />
      <span className={`max-w-[180px] truncate font-mono ${file.preview ? 'italic' : ''}`}>{name}</span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={dirty ? `Close ${name} (unsaved changes)` : `Close ${name}`}
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
        className={`grid size-4 flex-none place-items-center rounded-[4px] hover:bg-line-strong hover:text-text ${FOCUS}`}
      >
        {dirty && <span aria-hidden className="size-[7px] rounded-full bg-current group-hover:hidden" />}
        <X
          size={12}
          strokeWidth={1.5}
          className={
            dirty
              ? 'hidden group-hover:block'
              : active
                ? ''
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }
        />
      </button>
    </div>
  )
}


/**
 * The editor tab: a recursive file tree on the left (git-state badges on files,
 * change dots on directories) and, on the right, the open files as a strip of
 * pills over the active one's content, with a File / Diff / Preview mode
 * toggle — Diff when the file has changes, Preview for markdown and HTML.
 * Ctrl+S saves the active file; closing a file with unsaved edits asks first.
 */
export default function EditorTab({ tab, active }: { tab: Tab; active: boolean }): JSX.Element {
  // The tab's OWN worktree, never the globally active one. Every read this
  // component makes — the file tree, file contents, diffs, and the preview's
  // inlined images — has to be against the repo whose file the tab is showing.
  // Reading `activeWorktree(store)` instead coupled all of that to a value the
  // cockpit's worktree switcher changes underneath a still-mounted tab: the load
  // effects re-ran against the *other* repo while the buffers still held this
  // repo's text, spending IPC on files nobody asked for and seeding the
  // markdown asset cache with the wrong worktree's bytes. A tab belongs to
  // exactly one worktree for its whole life (tabs only ever move between panes
  // of their own worktree — see moveTab/moveTabToEdge in main/ipc), so
  // `tab.worktreeId` is both correct and stable.
  const worktreeId = tab.worktreeId
  // Shared, per-worktree file tree: dedupes fetches across editor tabs and only
  // refetches on state changes while this tab is active (see lib/fileTree).
  const { tree, refresh: refetchTree } = useFileTree(worktreeId, active)
  // Contents of expanded ignored directories, fetched on demand (the shared
  // tree collapses fully-ignored dirs to a single childless node).
  const [lazyChildren, setLazyChildren] = useState<Record<string, FileNode[]>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // Resizable file-tree pane: width persisted like the side panels, capped at a
  // fraction of the tab's own width (tracked with a ResizeObserver).
  const rootRef = useRef<HTMLDivElement>(null)
  const [rootWidth, setRootWidth] = useState(0)
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setRootWidth(el.clientWidth))
    ro.observe(el)
    setRootWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  const treePane = usePanelWidth({
    storageKey: 'orbital.editorTreeWidth',
    defaultWidth: TREE_DEFAULT_WIDTH,
    min: TREE_MIN_WIDTH,
    max: treeMaxWidth(rootWidth),
    handleEdge: 'right'
  })
  const treeWidth = clampTreeWidth(treePane.width, rootWidth)
  // The open files and everything keyed to them — see lib/openFiles. Each
  // handler below is one of its transitions; this component adds the I/O.
  const [open, setOpen] = useState<OpenFiles>(NOTHING_OPEN)
  const { files, activePath, folder, closing, reveal } = open
  const [closeBusy, setCloseBusy] = useState(false)
  const [menu, setMenu] = useState<{ node: FileNode; pos: MenuPos } | null>(null)
  // Names each fetch, so its results reach only a buffer still waiting on it.
  const loadIdRef = useRef(0)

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

  /**
   * Show a file: as the single replaceable preview (a click), or as a file
   * that stays open (a double-click, or anything that asked for it by name).
   * An already-open file just comes to the front — promoted if kept.
   */
  const showNode = useCallback((node: FileNode, preview: boolean, staged = false): void => {
    setOpen((s) => show(s, node, { preview, staged }))
  }, [])
  const openFile = useCallback((node: FileNode, staged = false): void => showNode(node, false, staged), [showNode])
  const previewFile = useCallback((node: FileNode): void => showNode(node, true), [showNode])
  const keepFile = useCallback((path: string): void => setOpen((s) => keep(s, path)), [])
  const enterFolder = useCallback((path: string): void => setOpen((s) => showFolder(s, path)), [])

  /**
   * Something outside this editor asked it to show a file (store.editorOpen):
   * the git panel's change list, the command palette's file search, a
   * content-search hit. What the request means is `request`'s business; the
   * tree is consulted for what git says about the file, when it knows.
   */
  const editorOpen = useStore((s) => s.editorOpen)
  // Ctrl+F presses, counted. The editor opens its find bar when this moves; a
  // second press with the bar already open re-selects the query.
  const [findSeq, setFindSeq] = useState(0)
  // Ctrl+H presses: the same bar, opened with its replace row.
  const [replaceSeq, setReplaceSeq] = useState(0)
  useEffect(() => {
    if (!editorOpen || editorOpen.tabId !== tab.id || answeredRequests.has(editorOpen)) return
    answeredRequests.add(editorOpen)
    const ask = editorOpen
    const ref = findNode(tree, ask.path) ?? { path: ask.path }
    setOpen((s) => request(s, ask, ref))
  }, [editorOpen, tab.id, tree])

  const openMenu = useCallback((e: React.MouseEvent, node: FileNode): void => {
    e.preventDefault()
    e.stopPropagation()
    // The height passed to the clamp is the tallest variant (a changed file,
    // which adds the git block); over-estimating only biases the menu upward,
    // whereas under-estimating would let the bottom items fall off-screen.
    setMenu({ node, pos: clampMenuPos(e, FILE_MENU_WIDTH, 340) })
  }, [])

  /**
   * A file operation from the tree's context menu landed. Refetch immediately
   * rather than waiting on the filesystem watcher — its broadcast is debounced,
   * and a tree that lags a click the user just made reads as a failure.
   * The open files then have to be kept pointed at things that still exist.
   */
  const onFileMutated = (m: FileMutation): void => {
    setLazyChildren({})
    refetchTree()
    if (m.kind === 'created') {
      // Reveal what was just made: expand the directory it landed in, and
      // open a new file straight away (that's why you made it).
      const slash = m.path.lastIndexOf('/')
      if (slash !== -1) setExpanded((e) => ({ ...e, [m.path.slice(0, slash)]: true }))
      if (m.type === 'file') {
        openFile({ name: m.path.slice(slash + 1), path: m.path, type: 'file' })
      }
    } else if (m.kind === 'renamed') {
      // The open files follow it — including when what was renamed is a
      // directory above them.
      setOpen((s) => rename(s, m.from, m.to))
      // Expansion is keyed by path, so a renamed directory (or one under it)
      // has to carry its open/closed state across to the new key — otherwise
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
      setOpen((s) => remove(s, m.path))
    }
  }

  const activeFile = fileAt(open, activePath)

  // Fetch whatever the active file's mode needs and doesn't have yet. The
  // effect keys on the fields that decide that, not on the buffer object:
  // patching `loading` or an error onto it must not start a second fetch (or,
  // after a failure, loop forever).
  const aPath = activeFile?.path ?? null
  const aStaged = !!activeFile?.staged
  const needs = activeFile ? loadNeeds(activeFile) : null
  const needDiff = !!needs?.diff
  const needImage = !!needs?.image
  const needContent = !!needs?.content
  useEffect(() => {
    if (!aPath || (!needDiff && !needImage && !needContent)) return
    const path = aPath
    const id = ++loadIdRef.current
    setOpen((s) => loadStarted(s, path, id))
    void (async () => {
      try {
        if (needDiff) {
          const d = await window.orbital.gitDiff(worktreeId, path, aStaged)
          setOpen((s) => loaded(s, id, { diff: d }))
        }
        if (needImage) {
          const b64 = await window.orbital.readFileBase64(worktreeId, path)
          setOpen((s) => loaded(s, id, { imageData: `data:${imageMime(path)};base64,${b64}` }))
        }
        if (needContent) {
          const c = await window.orbital.readFile(worktreeId, path)
          setOpen((s) => loaded(s, id, { content: c }))
        }
      } catch (err) {
        // Unreadable (deleted since the tree was fetched, over the size cap,
        // ...) — the body shows the reason; content stays null and this effect
        // doesn't re-run.
        const reason = cleanIpcError(err)
        setOpen((s) => loadFailed(s, id, reason))
      } finally {
        setOpen((s) => loadSettled(s, id))
      }
    })()
  }, [worktreeId, aPath, aStaged, needDiff, needImage, needContent])

  // A tree refresh can change what git says about an open file.
  useEffect(() => {
    setOpen((s) => followGit(s, (path) => findNode(tree, path)?.gitState))
  }, [tree])

  // Auto-open the tab's configured file once the tree is available.
  const autoOpenedRef = useRef(false)
  useEffect(() => {
    const fp = tab.config.filePath
    if (!fp || autoOpenedRef.current || tree.length === 0) return
    autoOpenedRef.current = true
    openFile(findNode(tree, fp) ?? { name: baseName(fp), path: fp, type: 'file' }, !!tab.config.diffStaged)
  }, [tab.config.filePath, tab.config.diffStaged, tree, openFile])

  /** Write a buffer's draft to disk. Resolves false (and records why) if the write failed. */
  const save = async (f: OpenFile): Promise<boolean> => {
    if (!isDirty(f)) return true
    const written = f.draft
    try {
      await window.orbital.writeFile(worktreeId, f.path, written)
      const c = await window.orbital.readFile(worktreeId, f.path)
      setOpen((s) => saved(s, f.path, written, c))
      return true
    } catch (err) {
      const reason = cleanIpcError(err)
      setOpen((s) => saveFailed(s, f.path, reason))
      return false
    }
  }

  const closingFile = fileAt(open, closing)
  const closeFile = (path: string): void => setOpen((s) => close(s, (p) => p === path))
  const saveAndClose = async (): Promise<void> => {
    if (!closingFile) return
    setCloseBusy(true)
    const ok = await save(closingFile)
    setCloseBusy(false)
    if (ok) closeFile(closingFile.path)
  }

  // Ctrl+S / Cmd+S saves the active file from anywhere in the tab — the
  // textarea, the pills, the tree. Nothing else in the window claims it (there
  // is no application menu), so this is the whole binding.
  //
  // Ctrl+F opens the code view's find bar (Ctrl+H the same bar with its
  // replace row showing), caught here rather than in the
  // editor so it works with focus in the tree or on a file pill as well. It
  // only means anything in File mode; a preview or an image has nothing to
  // search, and Chromium's own find has never been reachable in this window.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
    const key = e.key.toLowerCase()
    if (key === 's') {
      e.preventDefault()
      if (activeFile && folder === null) {
        // Saving commits to the file, even a clean one — it stops being a preview.
        keepFile(activeFile.path)
        void save(activeFile)
      }
    } else if (key === 'f') {
      e.preventDefault()
      setFindSeq((n) => n + 1)
    } else if (key === 'h') {
      e.preventDefault()
      setReplaceSeq((n) => n + 1)
    }
  }

  // Link clicks in the markdown preview: Ctrl/Cmd → OS external browser; a plain
  // click → a new internal browser tab in this pane (per the link-handling spec).
  const onPreviewLink = useCallback(
    (href: string, external: boolean): void => {
      if (external) fireAndForget(window.orbital.openExternal(href))
      else fireAndForget(window.orbital.createTab(worktreeId, tab.paneId, 'browser', { url: href }))
    },
    [worktreeId, tab.paneId]
  )

  // The folder view's tiles: the tree's own children where it has them, else
  // (an ignored folder, or one inside one) a listing fetched on demand.
  const folderEntries: FileNode[] | null =
    folder === null
      ? null
      : folder === ''
        ? tree
        : (findNode(tree, folder)?.children ?? lazyChildren[folder] ?? null)
  const needFolderLoad = folder !== null && folderEntries === null
  useEffect(() => {
    if (needFolderLoad && folder !== null) loadDir(folder)
  }, [needFolderLoad, folder, loadDir])

  const kind = activeFile ? previewKind(activeFile.path) : null
  const isImage = !!activeFile && !!imageMime(activeFile.path)
  const canDiff = !!activeFile && (!!activeFile.gitState || activeFile.staged)
  const modes: { id: ViewMode; label: string }[] = [
    { id: 'file', label: 'File' },
    ...(canDiff ? [{ id: 'diff' as const, label: 'Diff' }] : []),
    ...(kind ? [{ id: 'preview' as const, label: 'Preview' }] : [])
  ]
  const crumbs = folder !== null ? folder.split('/') : activeFile ? activeFile.path.split('/') : []

  return (
    <div ref={rootRef} className="flex h-full w-full bg-pane" onKeyDown={onKeyDown}>
      {/* File tree */}
      <div
        data-testid="file-tree"
        style={{ width: treeWidth }}
        className="relative flex flex-none flex-col border-r border-line bg-rail/40 py-1.5"
      >
        <div className="flex flex-none items-center justify-between pb-1 pl-3 pr-2">
          <span className="text-[10.5px] font-bold uppercase tracking-[0.5px] text-faint">Files</span>
          <button
            type="button"
            title="Refresh file tree"
            aria-label="Refresh file tree"
            onClick={() => {
              // Drop lazily loaded ignored-dir contents too; expanded ones refetch.
              setLazyChildren({})
              clearThumbnailCache()
              refetchTree()
            }}
            className={`flex-none rounded p-0.5 text-faint hover:text-text-2 ${FOCUS}`}
          >
            <RefreshCw size={12} strokeWidth={1.5} />
          </button>
        </div>
        {/* Right-clicking the empty space under the rows opens the same menu
            on the checkout root (a row's own menu stops propagation first). */}
        <div
          data-testid="file-tree-body"
          className="min-h-0 flex-1 overflow-y-auto"
          onContextMenu={(e) => openMenu(e, ROOT_NODE)}
        >
          {tree.length === 0 ? (
            <div className="px-3 py-2 text-xs text-faint">No files</div>
          ) : (
            tree.map((node) => (
              <TreeNode
                key={node.path}
                node={node}
                depth={0}
                expanded={expanded}
                toggle={(p) => setExpanded((e) => ({ ...e, [p]: !e[p] }))}
                onSelect={previewFile}
                onKeep={openFile}
                onShowFolder={enterFolder}
                selectedPath={folder ?? activePath}
                changedDirs={changedDirs}
                lazyChildren={lazyChildren}
                loadDir={loadDir}
                onContextMenu={openMenu}
              />
            ))
          )}
        </div>
        <PanelResizeHandle
          edge="right"
          dragging={treePane.dragging}
          onMouseDown={treePane.startResize}
          onDoubleClick={treePane.resetWidth}
          onNudge={treePane.nudgeWidth}
          value={treeWidth}
        />
      </div>

      {menu && (
        <FileContextMenu
          worktreeId={worktreeId}
          node={menu.node}
          pos={menu.pos}
          unsavedPaths={files.filter(isDirty).map((f) => f.path)}
          onClose={() => setMenu(null)}
          onMutated={onFileMutated}
        />
      )}

      {/* Content */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {!activeFile && folder === null ? (
          <div className="flex flex-1 items-center justify-center text-sm text-faint">
            Select a file
          </div>
        ) : (
          <>
            {/* Open-file strip: pills on the left (scrolls sideways when it
                overflows, the wheel doing the scrolling), the active file's
                controls pinned on the right. */}
            <div className="flex h-9 flex-none items-center gap-3 border-b border-line bg-bar pr-3">
              <div
                role="tablist"
                aria-label="Open files"
                onWheel={(e) => {
                  if (e.deltaY !== 0 && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY
                }}
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {files.map((f) => (
                  <FilePill
                    key={f.path}
                    file={f}
                    active={f.path === activePath && folder === null}
                    onSelect={() => setOpen((s) => select(s, f.path))}
                    onKeep={() => keepFile(f.path)}
                    onClose={() => setOpen((s) => requestClose(s, f.path))}
                  />
                ))}
              </div>

              {activeFile && folder === null && (
              <div className="flex flex-none items-center gap-2">
                {activeFile.mode === 'diff' && activeFile.diff && (
                  <span className="flex items-center gap-2 font-mono text-[10px]">
                    <span className="text-diff-add">+{activeFile.diff.additions}</span>
                    <span className="text-diff-del">−{activeFile.diff.deletions}</span>
                  </span>
                )}

                {modes.length > 1 && (
                  <div className="flex items-center rounded-[7px] border border-line-2 bg-bg p-[2px]">
                    {modes.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setOpen((s) => setMode(s, activeFile.path, m.id))}
                        className={`rounded-[5px] px-2 py-[3px] text-[10.5px] font-semibold ${
                          activeFile.mode === m.id ? 'bg-accent/15 text-blue' : 'text-muted hover:text-text-2'
                        } ${FOCUS}`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )}
            </div>

            {/* Breadcrumb: where the active file lives, since the pill only has its name. */}
            <div className="flex h-[22px] flex-none items-center gap-3 border-b border-line px-3 text-[11px]">
              <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden whitespace-nowrap font-mono text-dim">
                {crumbs.map((seg, i) => (
                  <span key={i} className="flex items-center gap-0.5">
                    {i > 0 && <ChevronRight size={11} strokeWidth={1.5} className="flex-none text-faint" />}
                    {i === crumbs.length - 1 ? (
                      <span className="text-text-3">{seg}</span>
                    ) : (
                      // Every folder on the way is a way into its tiles.
                      <button
                        type="button"
                        onClick={() => enterFolder(crumbs.slice(0, i + 1).join('/'))}
                        className={`rounded-[3px] hover:text-text-2 hover:underline ${FOCUS}`}
                      >
                        {seg}
                      </button>
                    )}
                  </span>
                ))}
              </div>
              {activeFile && folder === null && activeFile.saveError && (
                <span className="allow-select truncate text-red-2" title={activeFile.saveError}>
                  Save failed: {activeFile.saveError}
                </span>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
              {folder !== null ? (
                <FolderView
                  worktreeId={worktreeId}
                  entries={folderEntries}
                  selectedPath={activePath}
                  onOpenFile={(node, keep) => showNode(node, !keep)}
                  onEnterDir={(p) => {
                    enterFolder(p)
                    // Reveal it in the tree: open it and every folder above it.
                    setExpanded((e) => {
                      const next = { ...e }
                      p.split('/').forEach((_, i, segs) => (next[segs.slice(0, i + 1).join('/')] = true))
                      return next
                    })
                  }}
                  onContextMenu={openMenu}
                />
              ) : !activeFile ? null : activeFile.loading ? (
                <div className="px-4 py-3 font-mono text-[11px] text-faint">Loading…</div>
              ) : activeFile.loadError ? (
                <div className="allow-select px-4 py-3 font-mono text-[11px] leading-relaxed text-faint">
                  {isImage ? 'Image' : activeFile.mode === 'diff' ? 'Diff' : 'File'} could not be read
                  {activeFile.gitState === 'deleted' ? ' (deleted)' : ''}.
                  <div className="mt-1 break-words text-red-2">{activeFile.loadError}</div>
                </div>
              ) : activeFile.mode === 'diff' ? (
                activeFile.diff && <DiffView diff={activeFile.diff} path={activeFile.path} />
              ) : isImage ? (
                activeFile.imageData ? (
                  <ImageView src={activeFile.imageData} alt={activeFile.path} />
                ) : (
                  <div className="px-4 py-3 font-mono text-[11px] text-faint">
                    Image could not be read{activeFile.gitState === 'deleted' ? ' (deleted)' : ''}.
                  </div>
                )
              ) : activeFile.content === null ? (
                <div className="px-4 py-3 font-mono text-[11px] text-faint">
                  File could not be read{activeFile.gitState === 'deleted' ? ' (deleted)' : ''}.
                </div>
              ) : activeFile.mode === 'preview' && kind ? (
                // Preview renders the draft, so unsaved edits show up live.
                <Preview
                  kind={kind}
                  source={activeFile.draft}
                  path={activeFile.path}
                  worktreeId={worktreeId}
                  onLink={onPreviewLink}
                />
              ) : (
                <CodeEditor
                  path={activeFile.path}
                  value={activeFile.draft}
                  onChange={(next) => setOpen((s) => edit(s, activeFile.path, next))}
                  // Only once the text is here — see `reveal` above.
                  reveal={
                    reveal && reveal.path === activeFile.path && activeFile.content !== null
                      ? { line: reveal.line, seq: reveal.seq }
                      : undefined
                  }
                  findSeq={findSeq}
                  replaceSeq={replaceSeq}
                />
              )}
            </div>
          </>
        )}

        {closingFile && (
          <UnsavedPrompt
            name={baseName(closingFile.path)}
            busy={closeBusy}
            error={closingFile.saveError}
            onSave={() => void saveAndClose()}
            onDiscard={() => closeFile(closingFile.path)}
            onCancel={() => setOpen(cancelClose)}
          />
        )}
      </div>
    </div>
  )
}

/** The checkout root, as the file menu sees it when the tree's background is right-clicked. */
const ROOT_NODE: FileNode = { name: '', path: '', type: 'dir' }

/* ---- File tree node ----------------------------------------------------- */

function TreeNode({
  node,
  depth,
  expanded,
  toggle,
  onSelect,
  onKeep,
  onShowFolder,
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
  /** Click on a file: show it as the preview. */
  onSelect: (node: FileNode) => void
  /** Double-click on a file: open it to stay. */
  onKeep: (node: FileNode) => void
  /** Click on a folder: show its tiles (as well as expanding or collapsing it). */
  onShowFolder: (path: string) => void
  /** The active file, or the folder whose tiles are showing. */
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
          onClick={() => {
            toggle(node.path)
            onShowFolder(node.path)
          }}
          onContextMenu={(e) => onContextMenu(e, node)}
          style={pad}
          className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[12px] hover:bg-hover ${
            node.path === selectedPath ? 'bg-accent/10 text-text' : 'text-text-3'
          } ${dim} ${FOCUS}`}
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
        {open && children?.map((child) => (
          <TreeNode
            key={child.path}
            node={child}
            depth={depth + 1}
            expanded={expanded}
            toggle={toggle}
            onSelect={onSelect}
            onKeep={onKeep}
            onShowFolder={onShowFolder}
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

  const isSelected = node.path === selectedPath
  const badge = node.gitState ? gitBadge(node.gitState) : null
  const { Icon: NodeIcon, className: iconColor } = fileIcon(node.path)
  return (
    <button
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
