import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CreateWorktreeOptions, Repo } from '@shared/types'
import { useStore } from '@renderer/store'

import NewWorktree from './NewWorktree'

/**
 * The branch-source choice is the modal's one real branch point: everything
 * below it, and what gets sent to createWorktree, hangs off it. This PR swapped
 * the hand-rolled `aria-pressed` toggles that used to drive it for the shared
 * SegmentedControl, so the wiring is new even though the behaviour should not
 * be — hence a test that the choice still selects, still swaps the form, and
 * still reaches the bridge as the right field.
 *
 * SegmentedControl.test.tsx owns the ARIA and key handling in the abstract;
 * this file owns "and this parent is wired to it correctly".
 */

const createWorktree = vi.fn(async (repoId: string, opts: CreateWorktreeOptions) => ({
  id: 'wt-1',
  repoId,
  name: opts.name,
  branch: 'x'
}))
const listBranches = vi.fn(async () => ({
  branches: ['main', 'feat/existing'],
  remotes: ['origin/feat/remote'],
  head: 'main'
}))

const repo: Repo = {
  id: 'p1',
  name: 'orbital',
  repoPath: 'C:/repo',
  defaultAgentId: 'claude',
  addedAt: 0
}

function seed(worktreeBranchPrefix?: string): void {
  useStore.setState({
    repos: [repo],
    worktrees: [],
    tasks: [],
    // Absent, a setting reads as its default; the prefix's is `feature/`.
    settings: worktreeBranchPrefix === undefined ? null : { worktreeBranchPrefix },
    activeRepoId: repo.id,
    activeWorktreeId: null,
    modalData: { repo }
  } as unknown as Parameters<typeof useStore.setState>[0])
}

/** The branch-source group's two options, in rendered order. */
function sourceRadios(): HTMLElement[] {
  return within(screen.getByRole('radiogroup', { name: 'Branch source' })).getAllByRole('radio')
}

/**
 * The existing-branch <select>, matched on its caption's trailing hint: its
 * label is just "Branch", which also prefixes the "Branch source" group and the
 * "Branch name" field.
 */
function existingBranchPicker(): HTMLElement {
  return screen.getByLabelText(/remote picks get a local tracking branch/)
}

/**
 * Render and wait for the branch list to land. The modal loads branches in an
 * effect, so asserting before that resolves would fight an act() warning rather
 * than test anything.
 */
async function open(): Promise<void> {
  seed()
  render(<NewWorktree />)
  await waitFor(() => expect(listBranches).toHaveBeenCalled())
}

beforeEach(() => {
  createWorktree.mockClear()
  listBranches.mockClear()
  vi.stubGlobal('orbital', { createWorktree, listBranches })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('NewWorktree — branch source', () => {
  it('offers both sources and starts on "create new"', async () => {
    await open()

    expect(sourceRadios().map((r) => r.textContent)).toEqual([
      'Create new branch',
      'Open existing branch'
    ])
    expect(sourceRadios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false'])
  })

  it('swaps the form when the other source is picked', async () => {
    await open()
    // The new-branch fields are what a fresh modal shows.
    expect(screen.getByLabelText(/Branch name/)).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: 'Open existing branch' }))

    expect(sourceRadios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    // Branch name / base ref are gone; the existing-branch picker replaced them.
    expect(screen.queryByLabelText(/Branch name/)).toBeNull()
    expect(existingBranchPicker()).toBeTruthy()
  })

  it('sends a NEW branch when "create new" is the selection', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Worktree name'), { target: { value: 'Login flow' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))

    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    const opts = createWorktree.mock.calls[0][1]
    // `branch` creates; `existingBranch` checks one out. Sending the wrong one
    // would silently do the opposite of what the user selected.
    expect(opts.branch).toBe('feature/login-flow')
    expect(opts.existingBranch).toBeUndefined()
  })
})

describe('NewWorktree — the branch prefix', () => {
  const branchField = (): HTMLInputElement => screen.getByLabelText(/Branch name/) as HTMLInputElement
  const type = (name: string): void => {
    fireEvent.change(screen.getByLabelText('Worktree name'), { target: { value: name } })
  }

  it('suggests the name behind the workspace prefix, and says which prefix', async () => {
    seed('jb-')
    render(<NewWorktree />)
    await waitFor(() => expect(listBranches).toHaveBeenCalled())
    expect(screen.getByText(/generated from the name, prefixed with jb-/)).toBeTruthy()
    expect(branchField().placeholder).toBe('jb-cli-flags')

    type('Login flow')
    expect(branchField().value).toBe('jb-login-flow')
    // No name is no branch: the prefix alone is not one.
    type('')
    expect(branchField().value).toBe('')
  })

  it('does not double a prefix the name was typed with', async () => {
    await open()
    type('feature/login')
    expect(branchField().value).toBe('feature/login')
  })

  it('suggests the bare slug when the prefix is empty', async () => {
    seed('')
    render(<NewWorktree />)
    await waitFor(() => expect(listBranches).toHaveBeenCalled())
    expect(screen.queryByText(/prefixed with/)).toBeNull()
    type('Login flow')
    expect(branchField().value).toBe('login-flow')
  })

  it('leaves a branch the user typed alone, prefix or no', async () => {
    await open()
    fireEvent.change(branchField(), { target: { value: 'hotfix/crash' } })
    type('Login flow')
    expect(branchField().value).toBe('hotfix/crash')
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))
    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    expect(createWorktree.mock.calls[0][1].branch).toBe('hotfix/crash')
  })

  it('sends an EXISTING branch when the other source is selected', async () => {
    await open()
    fireEvent.click(screen.getByRole('radio', { name: 'Open existing branch' }))
    fireEvent.change(existingBranchPicker(), { target: { value: 'feat/existing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))

    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    const opts = createWorktree.mock.calls[0][1]
    expect(opts.existingBranch).toBe('feat/existing')
    expect(opts.branch).toBeUndefined()
    // A branch pick with no typed name defaults the name off the branch.
    expect(opts.name).toBe('existing')
  })

  it('keeps the selection through an arrow key, including its submit gating', async () => {
    await open()
    // Selection follows focus in this control, so arrowing is a real pick — the
    // submit button must gate on the newly selected source, not the old one.
    fireEvent.keyDown(sourceRadios()[0], { key: 'ArrowRight' })

    expect(sourceRadios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    // 'existing' with nothing picked yet: submit stays disabled even though a
    // branch name was never required for this source.
    expect(screen.getByRole('button', { name: 'Create Worktree' })).toHaveProperty('disabled', true)

    fireEvent.change(existingBranchPicker(), { target: { value: 'feat/existing' } })
    expect(screen.getByRole('button', { name: 'Create Worktree' })).toHaveProperty('disabled', false)
  })
})

describe('NewWorktree — a task with no repo', () => {
  const api: Repo = { ...repo, id: 'api', name: 'api', repoPath: 'C:/acme/api', projectId: 'acme' }
  const web: Repo = { ...repo, id: 'web', name: 'web', repoPath: 'C:/acme/web', projectId: 'acme' }
  const untagged = {
    id: 't1',
    seq: 397,
    projectId: 'acme',
    repoId: null,
    title: 'One lint config',
    description: '',
    tags: [],
    status: 'todo',
    worktreeId: null,
    createdBy: 'user',
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null
  }

  function seedProject(): void {
    useStore.setState({
      repos: [api, web],
      projects: [{ id: 'acme', name: 'Acme', rootPath: 'C:/acme', homeRepoId: null, repoIds: ['api', 'web'] }],
      worktrees: [],
      tasks: [untagged],
      activeProjectId: 'acme',
      activeRepoId: null,
      activeWorktreeId: null,
      modalData: { task: untagged }
    } as unknown as Parameters<typeof useStore.setState>[0])
  }

  it('asks for a repo first, holding the rest of the form until one is picked', async () => {
    seedProject()
    render(<NewWorktree />)
    const picker = screen.getByLabelText(/#397 has no repo, so pick where the work happens/)
    expect(screen.getByText('Starting it files #397 under that repo.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create Worktree' })).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('Worktree name').matches(':disabled')).toBe(true)
    expect(listBranches).not.toHaveBeenCalled()

    fireEvent.change(picker, { target: { value: 'repo:web' } })
    await waitFor(() => expect(listBranches).toHaveBeenCalledWith('web'))
    expect(screen.getByText('Creates a git worktree · Acme · web')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))
    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    expect(createWorktree.mock.calls[0][0]).toBe('web')
    expect(createWorktree.mock.calls[0][1].taskId).toBe('t1')
  })

  it("starts the repo's agent on the task by default, with the prompt editable", async () => {
    seedProject()
    useStore.setState({ modalData: { task: { ...untagged, repoId: 'api' } } } as unknown as Parameters<
      typeof useStore.setState
    >[0])
    render(<NewWorktree />)
    await waitFor(() => expect(listBranches).toHaveBeenCalledWith('api'))
    expect((screen.getByRole('checkbox', { name: /Start an agent/ }) as HTMLInputElement).checked).toBe(true)
    const prompt = screen.getByLabelText('Agent prompt') as HTMLTextAreaElement
    expect(prompt.value).toMatch(/^Work on task #397: One lint config/)

    fireEvent.change(prompt, { target: { value: 'Just the eslint part' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))
    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    expect(createWorktree.mock.calls[0][1].agent).toEqual({ prompt: 'Just the eslint part' })
  })

  it('sends no agent when the box is unticked', async () => {
    seedProject()
    useStore.setState({ modalData: { task: { ...untagged, repoId: 'api' } } } as unknown as Parameters<
      typeof useStore.setState
    >[0])
    render(<NewWorktree />)
    await waitFor(() => expect(listBranches).toHaveBeenCalledWith('api'))
    fireEvent.click(screen.getByRole('checkbox', { name: /Start an agent/ }))
    expect(screen.queryByLabelText('Agent prompt')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create Worktree' }))
    await waitFor(() => expect(createWorktree).toHaveBeenCalledTimes(1))
    expect(createWorktree.mock.calls[0][1].agent).toBeUndefined()
  })

  it("goes straight to the task's repo when it has one", async () => {
    seedProject()
    useStore.setState({ modalData: { task: { ...untagged, repoId: 'api' } } } as unknown as Parameters<
      typeof useStore.setState
    >[0])
    render(<NewWorktree />)
    await waitFor(() => expect(listBranches).toHaveBeenCalledWith('api'))
    expect(screen.queryByLabelText(/has no repo/)).toBeNull()
  })
})
