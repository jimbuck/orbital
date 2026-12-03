import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronRight } from 'lucide-react'
import type { GitFileState, Tab } from '@shared/types'
import { toSlashes } from '@shared/filePath'
import { useStore } from '@renderer/store'
import { findNode, useFileTree } from '@renderer/lib/fileTree'
import { imageMime } from '@renderer/lib/markdownAssets'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { fireAndForget } from '@renderer/lib/bridge'
import {
  ensureBuffer,
  getBuffer,
  mountBuffer,
  saveFileTab,
  subscribeBuffer,
  updateBuffer
} from '@renderer/lib/fileTabBuffers'
import {
  canDiff,
  edit,
  followGit,
  loadFailed,
  loadNeeds,
  loadSettled,
  loadStarted,
  loaded,
  opened,
  request,
  retarget,
  setMode,
  type FileTabState,
  type ViewMode
} from '@renderer/lib/fileBuffer'
import { MarkdownEditor } from '@renderer/components/MarkdownEditor'
import CodeEditor from './CodeEditor'
import DiffView from './DiffView'
import { ImageView, Preview, previewKind } from './FilePreview'

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * The open requests (store.fileOpen) a file tab has already acted on.
 *
 * The store keeps the last request for good, so a tab has to know which ones
 * it has dealt with — and that memory has to outlive the component: a tab that
 * is remounted (moved to another pane) must not replay a request it answered
 * before, while a tab mounting for the FIRST time must answer the one waiting
 * for it (a file opened on a line creates the tab and asks for the line
 * straight away, before the tab has rendered). Kept by request object, so
 * nothing has to be cleared.
 */
const answeredRequests = new WeakSet<object>()

/**
 * Names each fetch, so its results reach only a buffer still waiting on it.
 * Module-wide rather than per component: the buffer outlives the component,
 * and a remounted tab must not reuse the id of a fetch still in flight.
 */
let lastLoadId = 0

/**
 * One file, in a tab of its own: `tab.config.filePath` (its staged side when
 * `diffStaged`) shown as editable text, its diff, or a rendered preview, with a
 * File / Diff / Preview toggle — Diff when the file has changes, Preview for
 * markdown, HTML and SVG. Markdown gets Raw / Edit / Preview instead: Raw is
 * the text, Edit the rich editor the task window uses. Images show as the image.
 *
 * Ctrl+S saves; Ctrl+F / Ctrl+H open the find bar. The first edit of a preview
 * tab (`config.preview`) makes it permanent. The buffer, unsaved edits and
 * all, is held in lib/fileTabBuffers for the life of the TAB, which also
 * reports unsaved edits in `store.dirtyTabs` and saves a tab from outside (the
 * unsaved-close prompt).
 */
export default function FileTab({ tab, active }: { tab: Tab; active: boolean }): JSX.Element {
  // The tab's own worktree, never the globally active one: every read here is
  // against the repo whose file the tab shows. The worktree switcher changes the active one underneath a mounted tab.
  const worktreeId = tab.worktreeId
  // Forward slashes, like the file tree's paths (a tab saved before paths
  // were normalized may still carry backslashes).
  const filePath = toSlashes(tab.config.filePath ?? '')
  const diffStaged = !!tab.config.diffStaged
  // What git says about the file comes from the worktree's shared file tree,
  // which only refetches while one of its consumers is showing.
  const { tree } = useFileTree(worktreeId, active)
  const gitStateOf = (path: string): GitFileState | undefined => findNode(tree, path)?.gitState
  // The buffer lives in lib/fileTabBuffers for as long as the tab does, so a
  // remount (pane split, drag to another pane, worktree switch) keeps it.
  const tabId = tab.id
  const [seeded] = useState<FileTabState>(() =>
    ensureBuffer(tabId, worktreeId, () => opened(filePath, { staged: diffStaged, gitState: gitStateOf(filePath) }))
  )
  const subscribe = useCallback((onChange: () => void) => subscribeBuffer(tabId, onChange), [tabId])
  const state = useSyncExternalStore(subscribe, () => getBuffer(tabId) ?? seeded)
  const setState = useCallback((fn: (s: FileTabState) => FileTabState) => updateBuffer(tabId, fn), [tabId])
  const { file, reveal } = state
  const stateRef = useRef(state)
  stateRef.current = state
  useEffect(() => mountBuffer(tabId, worktreeId, () => stateRef.current), [tabId, worktreeId])
  const [findSeq, setFindSeq] = useState(0)
  const [replaceSeq, setReplaceSeq] = useState(0)

  // A preview tab reused for another file: start over on it.
  useEffect(() => {
    setState((s) => retarget(s, filePath, { staged: diffStaged, gitState: gitStateOf(filePath) }))
    // The tree is read for the new file's git state only; a tree refresh is followGit's business.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, diffStaged])

  // A tree refresh can change what git says about the file. Not on mount: the
  // buffer was seeded from this same tree, and a request that arrived with a
  // fresher git state (the git panel's row) must not be undone by a stale one.
  const seenTreeRef = useRef(tree)
  useEffect(() => {
    if (seenTreeRef.current === tree) return
    seenTreeRef.current = tree
    setState((s) => followGit(s, findNode(tree, s.file.path)?.gitState))
  }, [tree, setState])

  // Something outside the tab asked it to show its file a particular way:
  // the git panel (a diff), the palette (the file), a search hit (a line).
  const fileOpen = useStore((s) => s.fileOpen)
  useEffect(() => {
    if (!fileOpen || fileOpen.tabId !== tabId || answeredRequests.has(fileOpen)) return
    answeredRequests.add(fileOpen)
    const ask = fileOpen
    setState((s) => request(s, ask))
  }, [fileOpen, tabId, setState])

  // Fetch whatever the current mode needs and doesn't have yet. Keyed on the
  // fields that decide that, not on the buffer object: patching `loading` or
  // an error onto it must not start a second fetch (or loop after a failure).
  const needs = loadNeeds(file)
  const path = file.path
  const staged = file.staged
  useEffect(() => {
    if (!path || (!needs.diff && !needs.image && !needs.content)) return
    const id = ++lastLoadId
    const { diff: needDiff, image: needImage, content: needContent } = needs
    setState((s) => loadStarted(s, id))
    void (async () => {
      try {
        if (needDiff) {
          const d = await window.orbital.gitDiff(worktreeId, path, staged)
          setState((s) => loaded(s, id, { diff: d }))
        }
        if (needImage) {
          const b64 = await window.orbital.readFileBase64(worktreeId, path)
          setState((s) => loaded(s, id, { imageData: `data:${imageMime(path)};base64,${b64}` }))
        }
        if (needContent) {
          const c = await window.orbital.readFile(worktreeId, path)
          setState((s) => loaded(s, id, { content: c }))
        }
      } catch (err) {
        // Unreadable (deleted, over the size cap, ...): the body shows why;
        // content stays null and this effect doesn't re-run.
        const reason = cleanIpcError(err)
        setState((s) => loadFailed(s, id, reason))
      } finally {
        setState((s) => loadSettled(s, id))
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worktreeId, path, staged, needs.diff, needs.image, needs.content])

  /** Make a preview tab permanent — once per file it is showing. */
  const pinnedRef = useRef<string | null>(null)
  const keepTab = useCallback((): void => {
    if (!tab.config.preview || pinnedRef.current === filePath) return
    pinnedRef.current = filePath
    fireAndForget(window.orbital.updateTabConfig(tab.id, { preview: false }))
  }, [tab.id, tab.config.preview, filePath])

  // Ctrl+S saves (and, like an edit, keeps a preview tab). Ctrl+F / Ctrl+H
  // open the code view's find bar, caught here so they work with focus on the
  // toggle or the breadcrumb too.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
    const key = e.key.toLowerCase()
    if (key === 's') {
      e.preventDefault()
      keepTab()
      void saveFileTab(tabId)
    } else if (key === 'f') {
      e.preventDefault()
      setFindSeq((n) => n + 1)
    } else if (key === 'h') {
      e.preventDefault()
      setReplaceSeq((n) => n + 1)
    }
  }

  // Link clicks in the preview: Ctrl/Cmd → the OS browser; a plain click → a
  // browser tab in this pane.
  const onPreviewLink = useCallback(
    (href: string, external: boolean): void => {
      if (external) fireAndForget(window.orbital.openExternal(href))
      else fireAndForget(window.orbital.createTab(worktreeId, tab.paneId, 'browser', { url: href }))
    },
    [worktreeId, tab.paneId]
  )

  const kind = previewKind(path)
  const isImage = !!imageMime(path)
  const markdown = kind === 'markdown'
  const modes: { id: ViewMode; label: string }[] = [
    { id: 'file', label: markdown ? 'Raw' : 'File' },
    ...(markdown ? [{ id: 'edit' as const, label: 'Edit' }] : []),
    ...(canDiff(file) ? [{ id: 'diff' as const, label: 'Diff' }] : []),
    ...(kind ? [{ id: 'preview' as const, label: 'Preview' }] : [])
  ]
  // A tab reused for a file without the mode it was in shows that file raw.
  const mode: ViewMode = modes.some((m) => m.id === file.mode) ? file.mode : 'file'
  const crumbs = path ? path.split('/') : []

  if (!path) {
    return <div className="flex h-full w-full items-center justify-center bg-pane text-sm text-faint">No file</div>
  }

  return (
    <div data-testid="file-tab" className="relative flex h-full w-full flex-col bg-pane" onKeyDown={onKeyDown}>
      {/* Where the file lives (the chip only has its name), and its view controls. */}
      <div className="flex h-[30px] flex-none items-center gap-3 border-b border-line px-3 text-[11px]">
        <div
          title={path}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden whitespace-nowrap font-mono text-dim"
        >
          {crumbs.map((seg, i) => (
            <span key={i} className="flex items-center gap-0.5">
              {i > 0 && <ChevronRight size={11} strokeWidth={1.5} className="flex-none text-faint" />}
              <span className={i === crumbs.length - 1 ? 'text-text-3' : ''}>{seg}</span>
            </span>
          ))}
        </div>
        {file.saveError && (
          <span className="allow-select truncate text-red-2" title={file.saveError}>
            Save failed: {file.saveError}
          </span>
        )}
        {file.mode === 'diff' && file.diff && (
          <span className="flex flex-none items-center gap-2 font-mono text-[10px]">
            <span className="text-diff-add">+{file.diff.additions}</span>
            <span className="text-diff-del">−{file.diff.deletions}</span>
          </span>
        )}
        {modes.length > 1 && (
          <div className="flex flex-none items-center rounded-[7px] border border-line-2 bg-bg p-[2px]">
            {modes.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                onClick={() => setState((s) => setMode(s, m.id))}
                className={`rounded-[5px] px-2 py-[3px] text-[10.5px] font-semibold ${
                  mode === m.id ? 'bg-accent/15 text-blue' : 'text-muted hover:text-text-2'
                } ${FOCUS}`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {file.loading ? (
          <div className="px-4 py-3 font-mono text-[11px] text-faint">Loading…</div>
        ) : file.loadError ? (
          <div className="allow-select px-4 py-3 font-mono text-[11px] leading-relaxed text-faint">
            {isImage ? 'Image' : file.mode === 'diff' ? 'Diff' : 'File'} could not be read
            {file.gitState === 'deleted' ? ' (deleted)' : ''}.
            <div className="mt-1 break-words text-red-2">{file.loadError}</div>
          </div>
        ) : file.mode === 'diff' ? (
          file.diff && <DiffView diff={file.diff} path={path} />
        ) : isImage ? (
          file.imageData ? (
            <ImageView src={file.imageData} alt={path} />
          ) : (
            <div className="px-4 py-3 font-mono text-[11px] text-faint">
              Image could not be read{file.gitState === 'deleted' ? ' (deleted)' : ''}.
            </div>
          )
        ) : file.content === null ? (
          <div className="px-4 py-3 font-mono text-[11px] text-faint">
            File could not be read{file.gitState === 'deleted' ? ' (deleted)' : ''}.
          </div>
        ) : mode === 'preview' && kind ? (
          // Preview renders the draft, so unsaved edits show up live.
          <Preview kind={kind} source={file.draft} path={path} worktreeId={worktreeId} onLink={onPreviewLink} />
        ) : mode === 'edit' ? (
          // Seeded from the draft when shown (switching modes remounts it), so
          // edits in Raw carry over. Only a real edit reports back: opening a
          // file here doesn't rewrite it in the editor's own markdown style.
          <MarkdownEditor
            key={path}
            label={`Edit ${path}`}
            value={file.draft}
            onChange={(next) => {
              setState((s) => edit(s, next))
              keepTab()
            }}
            placeholder="Write something…"
            className="h-full"
            docClassName="mx-auto max-w-[860px] !px-8 !pt-6"
          />
        ) : (
          <CodeEditor
            path={path}
            value={file.draft}
            onChange={(next) => {
              setState((s) => edit(s, next))
              keepTab()
            }}
            // Only once the text is here — see FileTabState.reveal.
            reveal={reveal && file.content !== null ? reveal : undefined}
            findSeq={findSeq}
            replaceSeq={replaceSeq}
          />
        )}
      </div>
    </div>
  )
}
