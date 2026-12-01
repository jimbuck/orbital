---
title: The orbital CLI
description: Complete reference for the CLI available inside every worktree terminal.
---

Every terminal Orbital spawns has `orbital` on its `PATH`, connected back to the
running app over a local pipe. It's how agents (and you) drive the cockpit from
inside a worktree. Outside an Orbital terminal the identity environment variables
are absent and most commands will refuse to run.

Add `--json` to any command to get the raw response payload instead of a
formatted table — use it whenever something is going to parse the output.
`orbital help` prints the usage.

If you're an agent, [Working inside Orbital](/orbital/agents/overview/) covers
which of these to use and when.

## Status

```sh
orbital status <idle|working|needs-attention|error|done>
```

Sets the calling terminal's status. `needs-attention` triggers the alert
pipeline (rail badge, title-bar banner, taskbar badge, optional chime).

```sh
orbital whoami
```

Everything the cockpit knows about the calling terminal — project, repo,
worktree, branch, path, current status, linked task, and registered dev servers:

```
project      orbital
repo         orbital
worktree     Login flow (linked)
branch       feature/login
path         C:\Projects\.orbital-worktrees\orbital\feature-login
status       working
task         #12 Add checkout flow (in_progress)
servers      http://localhost:5173/
```

## Projects

```sh
orbital project
```

The calling terminal's project, read live: its root folder, its home repo, and
each member repo with the branch of its root checkout, whether that checkout has
uncommitted changes, how many worktrees Orbital has for it, how many open tasks
are filed under it, and its path. The calling terminal's own repo is marked
`*`. A last line counts the open tasks filed under no repo.

```
project      platform
root         C:\Projects\platform
home         docs (C:\Projects\platform\docs)

   NAME         BRANCH  STATE  WORKTREES  TASKS  PATH
   docs (home)  main    clean  0          1      C:\Projects\platform\docs
*  api          main    dirty  2          4      C:\Projects\platform\api
   web          main    clean  1          0      C:\Projects\platform\web

Open tasks filed under no repo (the whole project): 2
```

`--json` adds each repo's remote, its worktrees (name, branch, path, linked
task), its open task count, and which of `AGENTS.md` / `CLAUDE.md` it has.

### Working across repos in a project

A project with more than one repo has a project session: its home repo's
checkout, or, with no home repo, a session in the project's root folder. Plan
work that spans repos there, then hand each repo its part:

```sh
orbital project                                                    # pick the repos
orbital worktree new --repo api --task 12 --worktree feat/health   # a worktree in api, linked to task #12
orbital tab new agent --repo api --worktree feat/health --prompt "Do task #12; run the tests"
orbital task add "Update the client for the new endpoint" --repo web
orbital task add "Agree the release order"                         # no --repo: for the whole project
```

The folder session has no repo of its own, so worktree commands there need
`--repo`. Task commands work there as anywhere in the project; a task added
without `--repo` is filed under no repo. Agents in the project session can read and edit every member repo
without a prompt (Claude and Codex get them through `--add-dir`); agents in a
member repo get the home repo the same way.

## Repos

```sh
orbital repos
```

Lists the repos in this instance's workspace: name, id, and repo path. The
calling terminal's own repo is marked `*`.

```
   NAME  ID                                    REPO PATH
*  web   3f1c2a9e-5b7d-4e0a-9c1b-8d2e6f4a7b10  C:\Projects\web
   api   b82d4e61-0a3c-4f9e-8b5d-1c7a2e9f6d34  C:\Projects\api
```

Worktree commands act on the calling terminal's repo, and task commands on its
project. Add `--repo <name|id>` to `worktrees`, `worktree new`, or any `task`
command to target a sibling repo in the same workspace instead. The name match ignores
case, and a unique id prefix works too. Passing the flag is the opt-in: without
it nothing reaches beyond your own repo, and with it reads and writes both go
through. Repos in other workspaces are never reachable, and neither the
flag nor a spoofed `ORBITAL_REPO_ID` gets past that check.

```sh
orbital task list --repo api
orbital task add "Bump the client to v2" --repo api
orbital worktree new --repo api --worktree feat/v2-client
```

## Worktrees

```sh
orbital worktrees [--repo <name|id>]
```

Lists the repo's worktrees: status, name, branch, id.

```sh
orbital worktree new [--worktree <branch>] [--existing-branch <branch>] [--base <ref>] [--task <number>] [--repo <name|id>] [name]
```

Creates a linked worktree. The branch is slugified; an existing branch of that
name is attached to, otherwise a new one is forked. Env files sync automatically.
Without `--worktree`, the branch is made from the name behind the workspace's
[worktree branch prefix](/orbital/reference/settings/#git): `orbital worktree
new "Checkout flow"` creates `feature/checkout-flow`. A branch given with
`--worktree` is used as given.

- `--existing-branch` checks out a branch that already exists instead of forking
  a new one. A remote-only pick (`origin/pr-42`) gets a local tracking branch.
- `--base` forks the new branch from a ref other than `HEAD`.
- `--task` links a task to the new worktree and moves it to *in progress*.

```sh
orbital worktree new --worktree feature/checkout "Checkout flow"
orbital worktree new --existing-branch origin/pr-42
orbital worktree new --worktree feature/x --base main
```

```sh
orbital worktree sync
```

Copies the root checkout's env files (the patterns in Settings ▸ Environment
file sync) into the calling worktree again, **overwriting** its copies. Env
files are copied once at creation and never kept in sync, so run this when the
root's copies have changed. Prints how many files it copied.

## Tabs

```sh
orbital tab new <terminal|browser|file|agent|search> [arg] [--repo <name|id>] [--worktree <name|branch>]
orbital tab new agent [profile] --prompt "<text>" [--repo <name|id>] [--worktree <name|branch>]
```

Opens a tab in the calling worktree. The argument is type-specific: a URL for
`browser`, a file path for `file` (`editor` still works as an alias), the name of a configured agent profile for
`agent`, a query for `search`.

- `--repo` opens the tab in that repo's root checkout instead.
- `--worktree` opens it in one of the repo's worktrees, by name, branch or id
  (this terminal's repo unless `--repo` names another).
- `--prompt` starts the agent with that prompt. It is sent on the tab's first
  launch only; when the tab comes back after a restart it resumes the
  conversation and does not send the prompt again. Claude and Codex take one;
  Cursor does not. On Windows, when the agent runs through a `.cmd` shim, line
  breaks in the prompt become spaces and double quotes become single quotes.

```sh
orbital tab new browser http://localhost:3000
orbital tab new file src/lib/cart.ts
orbital tab new agent "Claude (work)"
orbital tab new search "TODO("
orbital tab new terminal --repo api
orbital tab new agent --repo api --prompt "Add the /health endpoint, then run the tests"
```

## Tasks

```sh
orbital task add "<title>" [--description <text>] [--tags <a,b,c>] [--repo <name|id> | --no-repo]
orbital task list [--all | --archived] [--status <status>] [--tag <tag>] [--repo <name|id> | --no-repo | --all-repos]
orbital task show <number|id>
orbital task update <number|id> [--status <status>] [--title <text>] [--description <text>] [--tags <a,b,c>] [--repo <name|id> | --no-repo]
orbital task start <number|id> [--worktree <branch>] [--base <ref>] [--repo <name|id>] [name]
orbital task done <number|id>
orbital task archive <number|id>
orbital task unarchive <number|id>
```

A task belongs to a project and is filed under one of its repos, or under no
repo when the work spans the project. The commands work from any terminal in
the project, the project's folder session included, and reach every task in
it. Every `task` command also takes `--repo <name|id>` to work in a sibling
repo's project (see [Repos](#repos)).

- `task add` files the task where the terminal works, the same as the task
  panel's capture box: under the terminal's repo from a repo's worktree, under
  no repo from the project session (the folder session, or the home repo's
  root checkout). A project with one repo files everything under it.
  `--repo <name|id>` files it under that repo, `--no-repo` under none.
- `task list` prints open tasks by number (`--all` includes done and archived
  ones; an explicit `--status` also shows done ones; `--archived` shows only
  archived tasks). It lists the terminal's scope: its repo's tasks from a
  repo's worktree, the whole project's from the project session.
  `--all-repos` lists the whole project's from anywhere, `--repo` one repo's,
  and `--no-repo` only those filed under no repo. A REPO column appears when
  the list mixes repos:

  ```
  ID   STATUS       REPO       TITLE                 TAGS       WORKTREE
  #12  in_progress  web        Add checkout flow     ui,cart    linked
  #13  todo         (no repo)  Agree the release order
  ```

- `task update --repo <name|id>` refiles a task under that repo, and
  `--no-repo` under none. A task with a live worktree is pinned to the
  worktree's repo and refuses either. (`task done --repo <r>` and `task show
  --repo <r>` only use the flag to find the task.)

- `task show` prints every field, including who filed the task (`user` from
  the cockpit UI, `agent` from this CLI) and when it was created and last
  updated, plus when it was archived if it was; `--json` carries them as
  `createdBy`, `createdAt`, `updatedAt` and `archivedAt` (unix milliseconds;
  `archivedAt` is `null` for an active task).
- Tasks are never deleted. `task archive` hides one from the board, the side
  panel and `task list`, but keeps it with its number; `task unarchive` brings
  it back. `task delete` is an alias for `task archive`, kept so existing
  scripts work.
- Every command that takes a task accepts its **number** (`12` or `#12`) or a
  **unique id prefix** — `f907` works.
- Statuses: `draft`, `todo`, `in-progress`, `ready-for-review`, `done` (hyphens or
  underscores both accepted).
- `task start` is the scriptable form of the task board's play button: it creates
  a worktree named after the task in the task's repo (on a branch made from the
  title, behind the worktree branch prefix, unless `--worktree` names one),
  links the two, and moves the task to *in progress*. A task filed under no repo, in a project with more
  than one repo, needs `--repo <name|id>` to say where; starting it files it
  under that repo.

## Dev servers

```sh
orbital server add <url|port>
orbital server remove <url|port>
orbital server list
```

Registers/deregisters a live dev server for the calling worktree. `3000` expands
to `http://localhost:3000`; `remove` matches by exact URL or by port.
Registered servers appear in the title-bar pill and the add-tab menu. See
[Dev servers](/orbital/guides/dev-servers/).

## Folders

```sh
orbital folder list [--rail]
orbital folder add "<name>" [--in <folder>] [--rail]
orbital folder move <repo|folder> (--to <folder> | --top) [--before <repo|folder>] [--rail]
orbital folder rename <folder> "<name>" [--rail]
orbital folder remove <folder> [--rail]
```

Reads and arranges the folders of the left rail. Folders are for looking at:
no repo moves on disk and no project changes, so these commands are safe to run
against a project you are in the middle of working on.

Without `--rail` the commands work on the calling terminal's project: the
folders among its repos, drawn under the project's header. With `--rail` they
work on the rail's own folders, the ones that hold whole projects, and the rows
`folder move` takes are projects. A project of one repo has no list of repos to
arrange, so there `--rail` is the only form.

```
> orbital folder list
Project hq: folders among its repos
  orbital
  Games/
    Engines/
      ion
      volterra
    turbokeep
  Sites/
    jimbuck.io
  flywheel
```

- **`list`** prints the arrangement as a tree, in the order the rail draws it.
  The home repo is the project's header, so it is not a row here. With `--json`
  each folder carries its `id`, its `path` and its `items`.
- **`add`** makes a folder, last in the project's list, or last inside
  `--in <folder>`.
- **`move`** files a repo or a folder in `--to <folder>`, or takes it out to the
  top of the list with `--top`. It goes last unless `--before <row>` names the
  row to put it ahead of. A folder never goes inside itself.
- **`rename`** and **`remove`** take the folder. Removing deletes only the
  folder: what was in it stays, where the folder was.

A folder is named by its name, by its path of names (`Games/Engines`) when the
name alone is ambiguous, or by its id. A repo is named as everywhere else, by
name or id.

`orbital project` adds a `FOLDER` column once any of the project's repos is
filed in one, and each repo's `folder` is in its `--json` output.

## Environment

Orbital injects these into every worktree terminal:

| Variable | Meaning |
|---|---|
| `ORBITAL_TERMINAL_ID` | The calling terminal's tab id |
| `ORBITAL_WORKTREE_ID` | The worktree the terminal belongs to |
| `ORBITAL_REPO_ID` | The worktree's repo; empty in a project's folder session, which has no repo |
| `ORBITAL_PROJECT_ID` | The worktree's project |
| `ORBITAL_SOCKET` | The control pipe the CLI connects to |

`ORBITAL_WORKTREE_ID` is the reliable "am I inside Orbital?" check.

`orbital hook <event>` is used internally by the Claude Code hooks; it exits
silently outside Orbital sessions and never blocks Claude.

> `orbital flights` and `orbital flight new` still work as hidden aliases for the
> renamed `worktrees` / `worktree new` commands, so existing scripts keep running.
> Likewise, `orbital projects` and `--project <name|id>` are deprecated aliases for
> `orbital repos` and `--repo <name|id>`: `--project` still names a repo.
>
> Before projects existed, `ORBITAL_PROJECT_ID` carried the repo id. The CLI
> reads the repo from `ORBITAL_REPO_ID` whenever that variable is set, and falls
> back to `ORBITAL_PROJECT_ID` only in a terminal an older build opened.
