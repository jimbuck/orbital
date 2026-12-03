/**
 * One file tab's buffer: what has been fetched and typed for the file it
 * shows, which view it is in, and every way that changes.
 *
 * Like lib/openFiles (the editor tab's many-file version, on its way out), the
 * state is one value and each event — the tab pointed at a new file, a request
 * from the git panel or a search hit, a load or a save finishing — is a
 * function from that value to the next. FileTab owns the I/O and renders the
 * result. Whether the tab is a preview lives in the tab's config, not here:
 * it is a fact about the tab (it shows in the tab strip), not about the buffer.
 *
 * Every transition returns the SAME value when nothing changed, so a React
 * state setter that uses one bails out of the re-render.
 */
import type { FileDiff, GitFileState } from '@shared/types'
import { imageMime } from './markdownAssets'
import { samePath } from './filePaths'

/** `file` is the raw text; `edit` is markdown in the rich editor. */
export type ViewMode = 'file' | 'edit' | 'diff' | 'preview'

/** The file's identity plus everything fetched or typed for it. */
export interface FileBuffer {
  path: string
  gitState?: GitFileState
  /** Viewing the staged (index) side of the diff. */
  staged: boolean
  mode: ViewMode
  diff: FileDiff | null
  content: string | null
  imageData: string | null
  draft: string
  loading: boolean
  /** The fetch whose results this buffer is waiting for (see `loadStarted`). */
  loadId: number | null
  /** Why the last content/diff/image fetch failed (main's message, e.g. the size cap), if it did. */
  loadError: string | null
  /** Why the last save failed, if it did. The draft is kept; the message sits by the path. */
  saveError: string | null
}

export interface FileTabState {
  readonly file: FileBuffer
  /**
   * A line someone asked to be taken to. Held here, not acted on at once: the
   * file may still be loading, and scrolling to line 400 of an empty buffer
   * just pins it at the top.
   */
  readonly reveal: { line: number; seq: number } | null
}

/** What an outside caller asked for (store.fileOpen, minus who it is addressed to). */
export interface FileRequest {
  path: string
  staged: boolean
  gitState?: GitFileState
  line?: number
  seq: number
}

/* ---- Reading it ---------------------------------------------------------- */

/** Edits not yet written to disk. */
export const isDirty = (f: FileBuffer): boolean => f.content !== null && f.draft !== f.content

/** What a buffer still has to fetch before its current mode can be shown. */
export function loadNeeds(f: FileBuffer): { diff: boolean; image: boolean; content: boolean } {
  const image = !!imageMime(f.path)
  return {
    diff: f.mode === 'diff' && f.diff === null,
    image: f.mode !== 'diff' && image && f.imageData === null,
    content: f.mode !== 'diff' && !image && f.content === null
  }
}

/** Whether the Diff view has anything to show: the file has changes, or the staged side was asked for. */
export const canDiff = (f: FileBuffer): boolean => !!f.gitState || f.staged

/* ---- Opening ---------------------------------------------------------------- */

/**
 * A buffer for `path`, nothing fetched yet. A changed file opens on its diff
 * (that is what a changed file is opened for); images open on the rendered
 * image, since their "diff" is only a binary notice.
 */
export function freshBuffer(path: string, opts: { staged?: boolean; gitState?: GitFileState } = {}): FileBuffer {
  const staged = opts.staged ?? false
  return {
    path,
    gitState: opts.gitState,
    staged,
    mode: !imageMime(path) && (staged || opts.gitState) ? 'diff' : 'file',
    diff: null,
    content: null,
    imageData: null,
    draft: '',
    loading: false,
    loadId: null,
    loadError: null,
    saveError: null
  }
}

/** A tab opened on `path`. */
export function opened(path: string, opts: { staged?: boolean; gitState?: GitFileState } = {}): FileTabState {
  return { file: freshBuffer(path, opts), reveal: null }
}

/**
 * The tab was pointed at another file (its config's filePath changed — a
 * preview tab reused for the next file clicked). Same path and side: nothing
 * to do; otherwise everything starts over.
 */
export function retarget(
  s: FileTabState,
  path: string,
  opts: { staged?: boolean; gitState?: GitFileState } = {}
): FileTabState {
  if (samePath(s.file.path, path) && s.file.staged === (opts.staged ?? false)) return s
  return opened(path, opts)
}

/**
 * The file itself was renamed (or moved with a directory above it) to `path`:
 * the same file under a new name, so everything held for it — the text, any
 * unsaved edits, the view — carries over. What git says and any cached diff
 * were about the old path; the next tree refresh says what is true now.
 */
export function renamed(s: FileTabState, path: string): FileTabState {
  const f = s.file
  if (f.path === path) return s
  return withFile(s, { ...f, path, gitState: undefined, diff: null, mode: f.mode === 'diff' ? 'file' : f.mode })
}

/**
 * Something outside the tab asked it to show its file a particular way: the
 * git panel's change list, the command palette, a content-search hit.
 *
 * What the request carries says which. The git panel names a side (`staged`)
 * and the file's git state, because it is asking for a DIFF — and that
 * travels with the request so the file opens straight onto its diff even
 * before the tab's own view of git has caught up. The palette sends neither,
 * because it is asking for the file. A search hit sends a line, which is a
 * working-tree line: a diff renumbers everything around its hunks, so a
 * request with a line always means the file view.
 *
 * A request for another path retargets the buffer first.
 */
export function request(s: FileTabState, ask: FileRequest): FileTabState {
  const { path, staged, gitState, line } = ask
  const wantsDiff = line === undefined && (staged || gitState !== undefined)
  // Same file however the path is spelled (slashes, case where the OS folds
  // it): the buffer, and the tab's own spelling of its path, are kept.
  const base = samePath(s.file.path, path) ? s.file : freshBuffer(path, { staged, gitState })
  const file: FileBuffer = {
    ...base,
    staged,
    gitState: base.gitState ?? gitState,
    // Drop a cached diff only when one was asked for (or the side changed):
    // the panel's row is fresher than anything cached here.
    diff: wantsDiff || base.staged !== staged ? null : base.diff,
    mode: wantsDiff && !imageMime(base.path) ? 'diff' : line !== undefined ? 'file' : base.mode
  }
  return { file, reveal: line === undefined ? null : { line, seq: ask.seq } }
}

/**
 * What git says about the file changed. The Diff toggle appears or disappears
 * with it and a cached diff is dropped as stale. The text (possibly mid-edit)
 * is left alone.
 */
export function followGit(s: FileTabState, gitState: GitFileState | undefined): FileTabState {
  const f = s.file
  if (gitState === f.gitState) return s
  return {
    ...s,
    file: { ...f, gitState, diff: null, mode: !gitState && !f.staged && f.mode === 'diff' ? 'file' : f.mode }
  }
}

/* ---- Editing, loading, saving ---------------------------------------------- */

const withFile = (s: FileTabState, file: FileBuffer): FileTabState => (file === s.file ? s : { ...s, file })

/** The draft changed. */
export function edit(s: FileTabState, draft: string): FileTabState {
  return s.file.draft === draft ? s : withFile(s, { ...s.file, draft })
}

/** Switch between File, Diff and Preview. The draft survives: peeking at a diff discards nothing. */
export function setMode(s: FileTabState, mode: ViewMode): FileTabState {
  return s.file.mode === mode ? s : withFile(s, { ...s.file, mode })
}

/**
 * A fetch has started. `loadId` names it — any number not used for a load
 * before — and what it brings back is addressed to that id, so a slow response
 * for a buffer that has since been retargeted, or given a newer fetch, finds
 * nobody waiting and is dropped.
 */
export function loadStarted(s: FileTabState, loadId: number): FileTabState {
  return withFile(s, { ...s.file, loadId, loading: true, loadError: null })
}

const awaiting = (s: FileTabState, loadId: number): boolean => s.file.loadId === loadId

/** Part of what a fetch was for has arrived. Loaded content is also the draft's starting point. */
export function loaded(
  s: FileTabState,
  loadId: number,
  part: { diff: FileDiff } | { imageData: string } | { content: string }
): FileTabState {
  if (!awaiting(s, loadId)) return s
  const f = s.file
  return withFile(s, 'content' in part ? { ...f, content: part.content, draft: part.content } : { ...f, ...part })
}

/**
 * A fetch failed: unreadable, deleted, over the size cap. The buffer keeps
 * whatever it had and shows the reason.
 */
export function loadFailed(s: FileTabState, loadId: number, error: string): FileTabState {
  return awaiting(s, loadId) ? withFile(s, { ...s.file, loadError: error }) : s
}

/** A fetch is over, however it went. */
export function loadSettled(s: FileTabState, loadId: number): FileTabState {
  return awaiting(s, loadId) ? withFile(s, { ...s.file, loading: false, loadId: null }) : s
}

/**
 * `written` reached the disk at `path` and reads back as `content`. Keystrokes
 * that landed during the write stay ahead of what was saved, and any cached
 * diff is now out of date. A save for a path the tab has since left is dropped.
 */
export function saved(s: FileTabState, path: string, written: string, content: string): FileTabState {
  const f = s.file
  if (f.path !== path) return s
  return withFile(s, { ...f, content, draft: f.draft === written ? content : f.draft, diff: null, saveError: null })
}

/** The write failed. The draft is kept. */
export function saveFailed(s: FileTabState, path: string, error: string): FileTabState {
  return s.file.path === path ? withFile(s, { ...s.file, saveError: error }) : s
}
