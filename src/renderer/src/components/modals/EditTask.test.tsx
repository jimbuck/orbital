import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useStore } from '@renderer/store'
import type { Project, Task } from '@shared/types'

import EditTask from './EditTask'

/**
 * The task window: a title and a rich markdown body in the main column,
 * status, repo, tags and provenance beside them, saved as one patch of only
 * what changed.
 */

const acme: Project = {
  id: 'acme',
  name: 'Acme',
  rootPath: 'C:/acme',
  homeRepoId: null,
  managedBlock: true,
  codeWorkspace: false,
  repoIds: ['api'],
  createdAt: 0
}
const base: Task = {
  id: 't1',
  seq: 7,
  projectId: 'acme',
  repoId: null,
  title: 'Fix the thing',
  // `*` bullets: the editor writes lists back with `-`, which must not count as an edit.
  description: '## Plan\n\n* one\n* two\n\n- [ ] check it',
  tags: ['ui'],
  status: 'todo',
  worktreeId: null,
  createdBy: 'agent',
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null
}

let updateTask: ReturnType<typeof vi.fn>
const closeModal = vi.fn()

function open(task: Task = base): void {
  useStore.setState({
    modalStack: [{ type: 'editTask', data: { task } }],
    modalData: { task },
    repos: [],
    projects: [acme],
    worktrees: [],
    tasks: [task, { ...base, id: 't2', seq: 8, tags: ['backend'], updatedAt: 5 }],
    closeModal
  } as unknown as Parameters<typeof useStore.setState>[0])
  render(<EditTask />)
}

async function save(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  updateTask = vi.fn(async () => null)
  closeModal.mockClear()
  vi.stubGlobal(
    'orbital',
    new Proxy({ updateTask }, { get: (t, k) => (k in t ? t[k as 'updateTask'] : vi.fn(async () => [])) })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('EditTask', () => {
  it('shows the description formatted, with no raw/preview toggle', () => {
    open()
    const doc = screen.getByRole('textbox', { name: 'Description' })
    expect(within(doc).getByRole('heading', { name: 'Plan' })).toBeTruthy()
    expect(within(doc).getAllByRole('listitem').length).toBeGreaterThanOrEqual(2)
    expect(within(doc).getByRole('checkbox')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /preview/i })).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeTruthy()
  })

  it('saves nothing when nothing changed, even though the markdown would be rewritten', async () => {
    open()
    await save()
    expect(updateTask).not.toHaveBeenCalled()
    expect(closeModal).toHaveBeenCalled()
  })

  it('saves only the fields that changed', async () => {
    open()
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Fix the other thing' } })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Status' })).getByRole('radio', { name: /Done/ }))
    await save()
    expect(updateTask).toHaveBeenCalledWith('t1', { title: 'Fix the other thing', status: 'done' })
  })

  it('adds a recent tag from another task', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'backend' }))
    await save()
    expect(updateTask).toHaveBeenCalledWith('t1', { tags: ['ui', 'backend'] })
  })

  it('saves on Ctrl+Enter', async () => {
    open()
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } })
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: 'Status' }), { key: 'Enter', ctrlKey: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(updateTask).toHaveBeenCalledWith('t1', { title: 'Renamed' })
  })

  it('copies the body as markdown, exactly as stored until it is edited', async () => {
    const writeClipboard = vi.fn()
    vi.stubGlobal('orbital', { updateTask, writeClipboard, listArchivedTasks: vi.fn(async () => []) })
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Copy as markdown' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(writeClipboard).toHaveBeenCalledWith(base.description)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('shows who filed the task', () => {
    open()
    expect(within(screen.getByTestId('task-provenance')).getByText('an agent')).toBeTruthy()
  })
})
