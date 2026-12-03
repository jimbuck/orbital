import { useMemo, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'
import { Archive, Plus, X } from 'lucide-react'
import { useStore } from '@renderer/store'
import { TASK_STATUSES, taskStatusLabel, taskColumnDot, taskColumnHeadClass } from '@renderer/lib/status'
import { formatTaskTime, taskCreatorLabel } from '@renderer/components/panel/TaskMeta'
import { useArchivedTasks } from '@renderer/lib/useArchivedTasks'
import { isSingleProject, projectRepos, repoLock, taskLaneKey, PROJECT_LANE } from '@renderer/lib/taskScope'
import { MarkdownEditor } from '@renderer/components/MarkdownEditor'
import type { Task, TaskStatus, TaskPatch } from '@shared/types'
import { ModalShell, primaryBtn, ghostBtn, sectionLabel } from './ModalRoot'
import { Select } from './Select'

/** modalData payload for the Edit Task modal. */
interface EditTaskData {
  task?: Task
}

/** True when two tag lists differ in order or membership. */
function tagsChanged(a: string[], b: string[]): boolean {
  return a.length !== b.length || a.some((t, i) => t !== b[i])
}

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * Edit every field of a task in one place — opened by clicking a card's title.
 *
 * The title and the description (a rich markdown editor) fill the main column;
 * status, repo, tags and when the task was filed sit in a side column. Fields
 * are edited into local state and committed together on Save (a single
 * updateTask patch of only what changed); Archive hides the task from the
 * board (reversible from the archived-tasks list, so no confirm).
 */
export default function EditTask(): JSX.Element {
  const closeModal = useStore((s) => s.closeModal)
  const data = useStore((s) => s.modalData) as EditTaskData | null
  const allTasks = useStore((s) => s.tasks)
  const archivedTasks = useArchivedTasks()
  const task = data?.task
  // The task's own project, not the active one: the palette can open any project's task.
  const project = useStore((s) => (task ? s.projects.find((p) => p.id === task.projectId) : undefined))
  const repos = useStore((s) => s.repos)
  const worktrees = useStore((s) => s.worktrees)
  // The lane value (a stale tag shows as none, and is only written if changed).
  const shownRepoId = task && project ? taskLaneKey(task, project) : PROJECT_LANE
  const initialRepoId = shownRepoId === PROJECT_LANE ? null : shownRepoId
  const [repoId, setRepoId] = useState<string | null>(initialRepoId)
  const locked = !!task && repoLock(task, worktrees) !== null
  const showRepo = !!project && !isSingleProject(project)

  const [title, setTitle] = useState(task?.title ?? '')
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'todo')
  // The editor reads the stored markdown once and reports edits back. Its
  // markdown can differ from the stored text in ways that don't matter (a `*`
  // list written back as `-`), so the description is only saved once edited.
  const [description, setDescription] = useState(task?.description ?? '')
  const [descEdited, setDescEdited] = useState(false)
  const [tags, setTags] = useState<string[]>(task?.tags ?? [])
  const [tagDraft, setTagDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Recently-used tags to suggest, so users reuse existing tags instead of
  // retyping and creating near-duplicates. Drawn from other tasks in the same
  // project, archived ones included (archiving a task must not make its tags
  // vanish from here), ordered by how recently a task carrying the tag was touched.
  // Declared before the `if (!task)` early return to keep hook order stable.
  const tagSuggestions = useMemo<string[]>(() => {
    if (!task) return []
    const selected = new Set(tags)
    const draft = tagDraft.trim().toLowerCase()
    const recency = new Map<string, number>()
    for (const t of [...allTasks, ...archivedTasks]) {
      if (t.projectId !== task.projectId) continue
      for (const tag of t.tags) {
        if (selected.has(tag)) continue
        if (draft && !tag.toLowerCase().includes(draft)) continue
        const prev = recency.get(tag)
        if (prev === undefined || t.updatedAt > prev) recency.set(tag, t.updatedAt)
      }
    }
    return [...recency.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tag]) => tag)
  }, [allTasks, archivedTasks, tags, tagDraft, task])

  // The card that opened us passed a task snapshot; if it's gone, say so.
  if (!task) {
    return (
      <ModalShell
        title="Edit task"
        width={520}
        onClose={closeModal}
        footer={
          <button type="button" className={ghostBtn} onClick={closeModal}>
            Close
          </button>
        }
      >
        <p className="text-[12.5px] text-text-3">This task is no longer available.</p>
      </ModalShell>
    )
  }

  // Fold the pending tag-input text into a fresh tag set (comma-split, deduped).
  const withPendingTags = (): string[] => {
    const fresh = tagDraft
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t && !tags.includes(t))
    return fresh.length ? [...tags, ...fresh] : tags
  }

  const addTags = (): void => {
    setTags(withPendingTags())
    setTagDraft('')
  }

  const addSuggestion = (tag: string): void => {
    if (!tags.includes(tag)) setTags([...tags, tag])
    setTagDraft('')
  }

  const onTagKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      addTags()
    } else if (e.key === 'Backspace' && !tagDraft && tags.length) {
      setTags(tags.slice(0, -1))
    }
  }

  const save = async (): Promise<void> => {
    const trimmed = title.trim()
    if (!trimmed) {
      setError('Title is required.')
      return
    }
    const nextTags = withPendingTags()
    const nextDesc = description.trim()
    const patch: TaskPatch = {}
    if (trimmed !== task.title) patch.title = trimmed
    if (status !== task.status) patch.status = status
    if (descEdited && nextDesc !== task.description.trim()) patch.description = nextDesc
    if (tagsChanged(nextTags, task.tags)) patch.tags = nextTags
    if (showRepo && !locked && repoId !== initialRepoId) patch.repoId = repoId

    setBusy(true)
    setError(null)
    try {
      if (Object.keys(patch).length) await window.orbital.updateTask(task.id, patch)
      closeModal()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save the task.')
      setBusy(false)
    }
  }

  const archive = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.orbital.archiveTask(task.id)
      closeModal()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to archive the task.')
      setBusy(false)
    }
  }

  // Ctrl/Cmd+Enter or +S saves from anywhere in the window. The editor claims
  // the press itself (so it doesn't also insert a line break) and marks it
  // handled, which this skips.
  const onDialogKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey)) return
    if (e.key === 'Enter' || e.key.toLowerCase() === 's') {
      e.preventDefault()
      void save()
    }
  }

  const onTitleKey = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void save()
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="et-heading"
      onKeyDown={onDialogKey}
      style={{ width: 1120, height: 'min(820px, 88vh)', maxWidth: '94vw', animation: 'panelIn .16s ease-out' }}
      className="flex flex-col overflow-hidden rounded-modal border border-line-strong bg-panel elev-modal"
    >
      <header className="flex flex-none items-center gap-2.5 border-b border-soft py-3 pl-[18px] pr-3">
        <h2 id="et-heading" className="sr-only">
          Edit task #{task.seq}
        </h2>
        <span className="rounded-chip border border-line-2 bg-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-text-3">
          #{task.seq}
        </span>
        {project && <span className="truncate text-[12px] font-semibold text-dim">{project.name}</span>}
        <button
          type="button"
          aria-label="Close"
          onClick={closeModal}
          className={`ml-auto grid size-7 flex-none place-items-center rounded-[7px] text-muted transition-colors hover:bg-hover hover:text-text ${FOCUS}`}
        >
          <X size={14} strokeWidth={1.5} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Main column: what the task is. */}
        <div className="flex min-w-0 flex-1 flex-col px-6 pb-5 pt-5">
          <input
            id="et-title"
            aria-label="Title"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={onTitleKey}
            placeholder="Task title"
            aria-invalid={Boolean(error && !title.trim())}
            className="w-full rounded-btn border border-transparent bg-transparent px-2 py-1.5 -mx-2 text-[20px] font-bold leading-tight tracking-[-0.01em] text-text outline-none transition-colors placeholder:text-faint hover:border-line-2 focus:border-accent/40 focus:bg-bg"
          />
          <MarkdownEditor
            label="Description"
            value={description}
            onChange={(md) => {
              setDescription(md)
              setDescEdited(true)
            }}
            onSubmit={() => void save()}
            placeholder="Add a description… Markdown shortcuts work as you type."
            className="mt-4 flex-1 overflow-hidden rounded-card border border-line-2 bg-bg transition-colors focus-within:border-accent/40"
          />
        </div>

        {/* Side column: where the task stands. */}
        <aside className="flex w-[290px] flex-none flex-col gap-6 overflow-y-auto border-l border-soft bg-bg/40 px-5 py-5">
          <Field label="Status">
            <div role="radiogroup" aria-label="Status" className="flex flex-col gap-0.5">
              {TASK_STATUSES.map((s) => {
                const dot = taskColumnDot(s)
                const active = s === status
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setStatus(s)}
                    className={`flex items-center gap-2.5 rounded-btn border px-2.5 py-[7px] text-left text-[12px] font-semibold transition-colors ${FOCUS} ${
                      active ? 'border-accent/40 bg-accent/[0.09]' : 'border-transparent hover:bg-hover'
                    }`}
                  >
                    <span className={`size-[8px] flex-none rounded-full ${dot.className}`} style={dot.style} />
                    <span className={active ? taskColumnHeadClass(s) : 'text-text-3'}>{taskStatusLabel(s)}</span>
                  </button>
                )
              })}
            </div>
          </Field>

          {showRepo && project && (
            <Field label="Repo" hint={locked ? 'follows its worktree' : undefined} htmlFor="et-repo">
              <Select id="et-repo" value={repoId ?? ''} onChange={(v) => setRepoId(v || null)} disabled={locked}>
                <option value="">No repo — whole project</option>
                {projectRepos(project, repos).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.id === project.homeRepoId ? ' (home)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <Field label="Tags" htmlFor="et-tags">
            <div className="flex flex-wrap items-center gap-1.5 rounded-btn border border-line-2 bg-bg px-2 py-[7px] focus-within:border-accent/40">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-chip border border-line-2 bg-panel-2 py-0.5 pl-2 pr-1 text-[11px] font-semibold text-text-3"
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove tag ${tag}`}
                    onClick={() => setTags(tags.filter((t) => t !== tag))}
                    className={`rounded text-faint hover:text-red-2 ${FOCUS}`}
                  >
                    <X size={11} strokeWidth={2} />
                  </button>
                </span>
              ))}
              <input
                id="et-tags"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={onTagKey}
                onBlur={addTags}
                placeholder={tags.length ? 'Add…' : 'Add a tag'}
                className="min-w-[70px] flex-1 bg-transparent text-[12px] text-text outline-none placeholder:text-faint"
              />
            </div>
            {/* Recently-used tags from sibling tasks: click to add, so tags get
                reused instead of retyped. Dashed to read as add-affordances. */}
            {tagSuggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {tagSuggestions.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    // Keep focus in the tag input, so its onBlur doesn't commit a
                    // half-typed draft before this click registers.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => addSuggestion(tag)}
                    className={`inline-flex items-center gap-0.5 rounded-chip border border-dashed border-line-2 px-2 py-0.5 text-[11px] font-semibold text-faint transition-colors hover:border-line-strong hover:text-text-2 ${FOCUS}`}
                  >
                    <Plus size={10} strokeWidth={2} />
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </Field>

          {/* Provenance: captured by the create/update paths, never edited. */}
          <Field label="Details">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px]" data-testid="task-provenance">
              <dt className="text-faint">Filed by</dt>
              <dd className="text-text-3">{taskCreatorLabel(task.createdBy)}</dd>
              <dt className="text-faint">Created</dt>
              <dd className="text-text-3">{formatTaskTime(task.createdAt)}</dd>
              <dt className="text-faint">Updated</dt>
              <dd className="text-text-3">{formatTaskTime(task.updatedAt)}</dd>
            </dl>
          </Field>
        </aside>
      </div>

      <footer className="flex flex-none items-center gap-[9px] border-t border-soft px-[18px] py-3">
        <button type="button" className={`${ghostBtn} hover:text-red-2`} onClick={() => void archive()} disabled={busy}>
          <Archive size={13} strokeWidth={1.75} />
          Archive
        </button>
        {error ? (
          <span role="alert" className="ml-2 text-[11.5px] text-red-2">
            {error}
          </span>
        ) : (
          <span className="ml-2 text-[11px] text-faint">Ctrl+Enter to save</span>
        )}
        <span className="flex-1" />
        <button type="button" className={ghostBtn} onClick={closeModal}>
          Cancel
        </button>
        <button type="button" className={primaryBtn} onClick={() => void save()} disabled={busy || !title.trim()}>
          Save
        </button>
      </footer>
    </div>
  )
}

function Field({
  label,
  hint,
  htmlFor,
  children
}: {
  label: string
  hint?: string
  htmlFor?: string
  children: ReactNode
}): JSX.Element {
  const Label = htmlFor ? 'label' : 'div'
  return (
    <div>
      <Label htmlFor={htmlFor} className={`mb-2 block ${sectionLabel}`}>
        {label}
        {hint && <span className="ml-1.5 font-semibold normal-case tracking-normal text-faint">· {hint}</span>}
      </Label>
      {children}
    </div>
  )
}
