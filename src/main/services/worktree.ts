import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { git } from './git'
import { syncEnvFiles } from './env-sync'
import { beginWorktreeCreate, endWorktreeCreate, normPath } from './worktree-scan'
import { worktrees as worktreeRepo } from '../db/repositories'
import { getSettings } from './settings'
import type { Repo, Worktree } from '@shared/types'
import { branchSlug } from '@shared/worktree-branch'

/** Turn a branch/title into a filesystem- and git-safe slug. Never empty: a name with nothing usable in it is `worktree`. */
export function slugify(input: string): string {
  return branchSlug(input) || 'worktree'
}

/**
 * Worktrees live in a sibling directory so they never pollute the repo's own
 * working tree: <repoParent>/.orbital-worktrees/<repoName>/<slug>.
 */
export function worktreeBaseDir(repo: Repo): string {
  return join(dirname(repo.repoPath), '.orbital-worktrees', basename(repo.repoPath))
}

function uniqueWorktreePath(repo: Repo, slug: string): string {
  const base = worktreeBaseDir(repo)
  let candidate = join(base, slug.replace(/\//g, '-'))
  let n = 2
  while (existsSync(candidate)) {
    candidate = join(base, `${slug.replace(/\//g, '-')}-${n}`)
    n++
  }
  return candidate
}

export interface CreateLinkedWorktreeInput {
  repo: Repo
  /** Branch to check out or create. */
  branch: string
  /** Check out this existing branch (local, or `origin/x` remote) instead of creating one. */
  existingBranch?: string
  name?: string
  baseRef?: string
  taskId?: string | null
}

/**
 * Create a git worktree on `branch`, register a linked Worktree for it, and
 * sync the repo's env files into the new checkout (PRD §5, §8).
 */
export async function createLinkedWorktree(input: CreateLinkedWorktreeInput): Promise<Worktree> {
  const { repo } = input
  const repoPath = repo.repoPath

  // Every path this call claims against worktree auto-discovery, released once
  // the row exists (or the attempt fails). `git worktree add` announces itself in
  // `.git/worktrees` as it starts, so without this the discovery watcher adopts
  // the checkout mid-build and we end up with two rows for it.
  const claimed: string[] = []
  const addWorktree = async (opts: Parameters<typeof git.worktreeAdd>[1]): Promise<void> => {
    beginWorktreeCreate(opts.worktreePath)
    claimed.push(opts.worktreePath)
    await git.worktreeAdd(repoPath, opts)
  }

  try {
    return await buildWorktree(input, addWorktree)
  } finally {
    for (const path of claimed) endWorktreeCreate(path)
  }
}

/** The create itself; {@link createLinkedWorktree} owns the adoption guard around it. */
async function buildWorktree(
  input: CreateLinkedWorktreeInput,
  addWorktree: (opts: Parameters<typeof git.worktreeAdd>[1]) => Promise<void>
): Promise<Worktree> {
  const { repo } = input
  const repoPath = repo.repoPath

  let branch: string
  let worktreePath: string

  if (input.existingBranch) {
    // "Open existing branch": check the picked branch out into the new worktree
    // instead of forking a fresh one. A remote-only pick ("origin/pr-42") gets a
    // local tracking branch named after it.
    const picked = input.existingBranch.trim()
    const isLocal = await git.branchExists(repoPath, picked)
    branch = isLocal ? picked : picked.replace(/^[^/]+\//, '')
    worktreePath = uniqueWorktreePath(repo, slugify(branch))
    if (isLocal || (await git.branchExists(repoPath, branch))) {
      try {
        await addWorktree({ branch, worktreePath, newBranch: false })
      } catch (err) {
        // git refuses to check a branch out into two worktrees — say so plainly
        // instead of surfacing the raw fatal.
        const msg = err instanceof Error ? err.message : String(err)
        if (/already (checked out|used by)/i.test(msg)) {
          throw new Error(`Branch "${branch}" is already checked out in another worktree.`)
        }
        throw err
      }
    } else {
      await addWorktree({ branch, worktreePath, baseRef: picked, newBranch: true, track: true })
    }
  } else {
    // Slugify so a multi-word Worktree name (e.g. "Login flow") becomes a valid git
    // ref ("login-flow"); an explicit ref like "feat/login" passes through.
    const baseSlug = slugify(input.branch.trim())

    branch = baseSlug
    worktreePath = uniqueWorktreePath(repo, baseSlug)
    let attached = false

    if (await git.branchExists(repoPath, baseSlug)) {
      // The branch already exists: attach a worktree to it (only possible when it
      // is not already checked out in another worktree).
      try {
        await addWorktree({ branch: baseSlug, worktreePath, newBranch: false })
        attached = true
      } catch {
        // Already checked out elsewhere — fall through and fork a fresh branch.
      }
    }

    if (!attached) {
      // Create a NEW branch, suffixing the slug until the ref is free, and reuse
      // that unique slug for the worktree directory (PRD §8 collision suffixing).
      branch = baseSlug
      let n = 2
      while (await git.branchExists(repoPath, branch)) {
        branch = `${baseSlug}-${n}`
        n++
      }
      worktreePath = uniqueWorktreePath(repo, branch)
      await addWorktree({ branch, worktreePath, baseRef: input.baseRef, newBranch: true })
    }
  }

  const name = input.name?.trim() || branch
  // Belt and braces on the adoption race: if a row for this checkout already
  // exists — auto-discovery beat the guard, the guard was lost to a restart, or
  // the directory was reused — take that row over instead of adding a second one
  // for the same path (the duplicate the rail used to show).
  const key = normPath(worktreePath)
  const existing = worktreeRepo.list().find((w) => w.repoId === repo.id && normPath(w.path) === key)
  let worktree: Worktree
  if (existing) {
    // The adopted row is named after the directory; the caller's name wins.
    if (existing.name !== name) worktreeRepo.rename(existing.id, name)
    if (input.taskId) worktreeRepo.linkTask(existing.id, input.taskId)
    worktree = worktreeRepo.get(existing.id) ?? existing
  } else {
    worktree = worktreeRepo.create({
      repoId: repo.id,
      kind: 'linked',
      name,
      path: worktreePath,
      branch,
      taskId: input.taskId ?? null
    })
  }

  // Small, fast files (env files + agent config dirs) sync BEFORE we return, so
  // they're present the moment the Flight opens. Best-effort: a worktree should
  // still come up if a file fails. The heavy node_modules copy is kicked off
  // separately by the caller (in the background), so it never blocks flight
  // creation — see ipc.ts / runtime.markSettingUp.
  try {
    await syncEnvFiles(repo.repoPath, worktreePath, getSettings().envSyncPatterns)
  } catch {
    /* env sync is non-fatal */
  }

  return worktree
}

/**
 * Remove the git worktree backing a Worktree. The caller has already decided the
 * removal should proceed (the dirty guard passed, or force was given), so this
 * tears the worktree down as reliably as it can rather than giving up on the
 * first refusal.
 */
export async function removeWorktree(repoPath: string, worktreePath: string, force = false): Promise<void> {
  // Idempotent: if the directory is already gone (a prior attempt deleted it, or
  // it was removed out-of-band) git's admin entry may still dangle — prune it and
  // treat that as success rather than throwing on the "not a working tree" error.
  if (!existsSync(worktreePath)) {
    await git.worktreePrune(repoPath).catch(() => {})
    return
  }

  // A half-finished removal: on Windows git can unregister the worktree and
  // then fail to delete its folder (a process still had it as its cwd). Every
  // `git worktree remove` after that fails with "is not a working tree", so
  // treat it as already removed and clear away what is left.
  if (!(await isRegisteredWorktree(repoPath, worktreePath))) {
    return removeLeftoverFolder(repoPath, worktreePath)
  }

  // On Windows the directory can stay locked for a beat after the Worktree's PTYs
  // are killed: conpty releases the shell's cwd handle asynchronously (kill() is
  // fire-and-forget), and a directory watcher may not have fully torn down yet.
  // While any handle lingers `git worktree remove` fails with a delete/permission
  // error, so retry with backoff over a few seconds to let the handles drain.
  const delays = [0, 250, 500, 1000, 1000, 1000]
  let lastErr: unknown
  for (const ms of delays) {
    if (ms) await new Promise((r) => setTimeout(r, ms))
    // A previous attempt may have partially deleted the tree before failing;
    // once the directory is gone, retrying the same command just fails with a
    // different error ("is not a working tree"), so prune and finish instead.
    if (!existsSync(worktreePath)) {
      await git.worktreePrune(repoPath).catch(() => {})
      return
    }
    try {
      await git.worktreeRemove(repoPath, worktreePath, force)
      return
    } catch (err) {
      // git unregistered the worktree on an earlier attempt but couldn't delete
      // its folder: nothing is left for git to remove, only the folder itself.
      if (isNotAWorkingTreeError(err)) return removeLeftoverFolder(repoPath, worktreePath)
      lastErr = err
    }
  }

  // git never managed it. Only fall back to deleting the directory ourselves when
  // the caller asked to force — a non-force refusal is git's unpushed-work guard
  // (the worktree may have gone dirty after ipc.ts took its clean snapshot, e.g. a
  // still-dying agent PTY flushed a file), and blindly fs.rm'ing would destroy that
  // uncommitted work. Surface the git error instead so the UI can offer a force step.
  if (!force) throw lastErr
  // Forced: the handle is still held, or git partially deleted the tree and now
  // refuses the leftover. Delete the directory ourselves — fs.rm's own retry loop
  // rides out the last of the Windows lock.
  try {
    await rm(worktreePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (err) {
    // Couldn't delete the folder either — surface the original git error, which
    // is more informative than fs.rm's bare EBUSY/EPERM on the locked file.
    throw lastErr ?? err
  }
  // Directory is gone; make git drop the now-dangling worktree admin entry.
  await git.worktreePrune(repoPath).catch(() => {})
}

/** git's refusal for a path it no longer lists as a worktree. */
function isNotAWorkingTreeError(err: unknown): boolean {
  return err instanceof Error && /is not a working tree/i.test(err.message)
}

/**
 * Whether git still lists `worktreePath` as a live worktree of `repoPath`. An
 * entry git flags as prunable (its checkout is broken) does not count, and a
 * folder git still works in does. When git can't be asked, assume it is: the
 * caller then takes the normal path.
 */
export async function isRegisteredWorktree(repoPath: string, worktreePath: string): Promise<boolean> {
  try {
    const entries = await git.worktreeList(repoPath)
    const want = normPath(worktreePath)
    if (entries.some((e) => !e.prunable && normPath(e.path) === want)) return true
  } catch {
    return true
  }
  // Not in git's list by name. A symlink, junction or 8.3 short name can make
  // the same folder look different, and the caller is about to delete it
  // without asking about uncommitted work: if git still sees a working tree
  // there, it is not a leftover.
  return git.isRepo(worktreePath).catch(() => true)
}

/**
 * Finish a removal git already did its half of: drop any dangling admin entry,
 * then delete the folder it left behind. fs.rm retries while Windows releases
 * the last handles; if the folder is still locked after that, say why.
 */
async function removeLeftoverFolder(repoPath: string, worktreePath: string): Promise<void> {
  await git.worktreePrune(repoPath).catch(() => {})
  try {
    await rm(worktreePath, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    throw new Error(
      `git no longer tracks ${worktreePath}, but its folder could not be deleted` +
        `${code ? ` (${code})` : ''}. Something still has it open, such as a terminal or ` +
        'editor whose current directory is inside it. Close that, then remove the worktree again.'
    )
  }
  await git.worktreePrune(repoPath).catch(() => {})
}
