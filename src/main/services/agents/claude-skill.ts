/**
 * Opt-in `orbital` Agent Skill.
 *
 * Agent tabs get the `orbital` CLI explained to them in their per-launch briefing
 * (see briefing.ts), but that only covers sessions ORBITAL booted, and only for
 * providers that accept a system-prompt file. A `claude` the user runs by hand in
 * a terminal tab — the other documented way to run an agent — learns nothing.
 *
 * This installs a personal Agent Skill into the directory of the Claude profile
 * it is handed (Settings → agents), so any Claude session Orbital launches with
 * that profile can pick it up. Skills load lazily (only the one-line description sits in the
 * listing until Claude decides it is relevant), so this costs nothing until used.
 *
 * Every file Orbital writes carries SKILL_MARKER in its frontmatter metadata:
 * uninstall only ever deletes a file that carries it, so a hand-written skill of
 * the same name is left alone rather than clobbered.
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, rmdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { app } from 'electron'
import type { AgentConfig, ClaudeSkillPlan, ClaudeSkillStatus } from '@shared/types'
import { agentProfileDir } from './profiles'
import { LOOP_STOP_PREFIX } from './chat/loops'

/** Directory name under `<claude-config>/skills/`; also the `/orbital` command name. */
const SKILL_DIR_NAME = 'orbital'

/** Frontmatter line stamped on every file Orbital writes — the basis for a safe uninstall. */
const SKILL_MARKER = 'managed-by: orbital'

/** `<claude-config>/skills/orbital/SKILL.md` for a given Claude profile. */
export function skillPath(agent: AgentConfig): string {
  return join(agentProfileDir(agent), 'skills', SKILL_DIR_NAME, 'SKILL.md')
}

/** App version stamped into the skill, so a stale copy is identifiable on disk. */
function version(): string {
  try {
    return app.getVersion()
  } catch {
    return 'dev'
  }
}

/**
 * The SKILL.md Orbital writes.
 *
 * Frontmatter uses only fields Claude Code accepts; `allowed-tools` pre-approves
 * the read-only and reporting commands (so an agent can say what it is doing
 * without a permission prompt) but deliberately NOT the commands that create
 * worktrees/tabs, archive tasks or rearrange the rail's folders — those should
 * still ask.
 */
export function skillMarkdown(): string {
  return `---
name: orbital
description: Report status, file and progress tasks, list sibling worktrees and the project's repos, open tabs (files anywhere on disk) and agents, read and arrange the rail's folders, and register dev servers in the Orbital cockpit via the \`orbital\` CLI; plus how Orbital's chat view shows artifacts, wizards and /loop schedules. Use when working inside an Orbital worktree (ORBITAL_WORKTREE_ID is set) and you need to tell the human something, show them a file or a walkthrough, capture follow-up work, spin up a worktree, or hand work to another repo in the project.
allowed-tools:
  - Bash(orbital status *)
  - Bash(orbital whoami *)
  - Bash(orbital project *)
  - Bash(orbital repos *)
  - Bash(orbital worktrees *)
  - Bash(orbital task list *)
  - Bash(orbital task show *)
  - Bash(orbital task add *)
  - Bash(orbital task update *)
  - Bash(orbital task done *)
  - Bash(orbital server *)
  - Bash(orbital folder list *)
  - Bash(orbital help *)
metadata:
  ${SKILL_MARKER}
  orbital-version: ${version()}
---

# The \`orbital\` CLI

[Orbital](https://github.com/jimbuck/orbital) is a cockpit that runs several
coding-agent sessions side by side, each in its own git worktree. \`orbital\` is on
your PATH inside every terminal it spawns, and talks to the running app over a
local pipe.

**This skill only applies inside an Orbital terminal.** \`ORBITAL_WORKTREE_ID\` is
set there; if it is absent, you are in an ordinary terminal and every command
below will fail with \`not connected to Orbital\`. Check once rather than guessing:

\`\`\`sh
orbital whoami          # project, repo, worktree, branch, path, status, dev servers
\`\`\`

Add \`--json\` to any command to get machine-readable output instead of a table —
prefer it when you intend to parse the result.

## Telling the human what is going on

\`\`\`sh
orbital status working           # actively working
orbital status needs-attention   # blocked, waiting on a human (chimes + badges the rail)
orbital status idle              # waiting for the next instruction
orbital status error             # something broke
orbital status done              # the current task is complete
\`\`\`

\`needs-attention\` is the load-bearing one: it is what makes the human look at
this worktree. Use it when you are genuinely blocked, not for progress updates.

If the Orbital Claude status hooks are installed (Settings → Claude status
hooks), these transitions are already reported for you from Claude's own
lifecycle events and you do not need to call \`orbital status\` at all.

## Tasks

A tracker per project that the human watches. File follow-up work you notice
instead of expanding the scope of what you were asked to do.

\`\`\`sh
orbital task add "Write tests" --description "cover the parser" --tags test,parser
orbital task list [--all] [--status <status>] [--tag <tag>]   # open tasks (see below)
orbital task list --all-repos                                 # every repo's, and the project's own
orbital task list --archived                                  # only archived tasks
orbital task show 12                                          # full detail for one task
orbital task update 12 --status in-progress                   # progress it as you work
orbital task done 12
orbital task archive 12                                       # hide it from the board
orbital task unarchive 12                                     # bring it back
\`\`\`

Tasks are addressed by their number (\`12\` or \`#12\`, as shown in \`task list\`) or by
a unique id prefix. Statuses: \`draft\`, \`todo\`, \`in-progress\`, \`ready-for-review\`,
\`done\`. \`task list\` hides done tasks unless you pass \`--all\` or name a status
yourself, so \`--status done\` works on its own.
Tasks are never deleted: \`task archive\` (alias \`task delete\`) hides one from
the board and the default list but keeps it, number and all. \`--all\` includes
archived tasks, and \`task show\` / \`update\` / \`unarchive\` still reach them.

A task belongs to the project and is filed under one of its repos, or under
none when the work spans the project. \`task add\` files it where this terminal
works: under this repo from a repo's worktree, under no repo from the project
session. \`--repo <name>\` or \`--no-repo\` says otherwise. \`task list\` shows
the same scope (this repo's tasks, or the whole project's) and adds a REPO
column when the list mixes repos. \`task show\` / \`update\` / \`done\` reach any
task in the project. \`task update 12 --repo web\` (or \`--no-repo\`) refiles one,
except while it has a worktree: its repo follows the worktree.

**Move the task as you work it.** The board is how the human sees what is
underway, and a task sitting in \`todo\` while you work on it tells them nobody
picked it up — which is how two people end up doing the same thing.

\`\`\`sh
orbital task update 12 --status in-progress   # the moment you start on it
orbital task update 12 --status ready-for-review
orbital task done 12
\`\`\`

Do this whether the task came from the human or from your own \`task add\`. The
one case you can skip it is a worktree opened with \`orbital task start\`, which
has already moved the task for you.

## Worktrees

\`\`\`sh
orbital worktrees                                   # sibling worktrees: status, name, branch, id
orbital worktree new --worktree feat/login "Login flow"
orbital worktree new --existing-branch origin/pr-42 # check an existing branch out into a worktree
orbital worktree new --worktree feat/x --base main  # fork the new branch from a ref other than HEAD
orbital task start 12                               # worktree from task #12, branch named after it, task linked
orbital task start 14 --repo api                    # a task filed under no repo needs --repo
orbital task start 12 --agent                       # ...and start an agent in it, opening on the task
orbital worktree new "Health check" --prompt "Add /health, then run the tests"   # new worktree + agent, one step
orbital worktree sync                               # copy the root checkout's env files into this worktree again
orbital worktree remove feat/login                  # remove another worktree and its checkout; the branch is kept
\`\`\`

A new worktree gets the repo's env files (\`.env\`, agent config dirs) copied in
when it is created — once. They are not kept in sync afterwards, so if the root
checkout's copies have changed, \`orbital worktree sync\` copies them again
(overwriting this worktree's). \`worktree remove\` is the cockpit's delete, and
no more: it refuses the root checkout, this terminal's own worktree, uncommitted
changes, and a worktree whose agent is working. \`--stop-agents\` removes it
with its agent running; \`--force\` discards the uncommitted changes. \`task start\` is the scriptable form of the
cockpit's play button: it creates the worktree in the task's repo, links the
task to it, and moves the task to \`in-progress\`. A task filed under no repo
needs \`--repo\` to say where; starting it files it under that repo.

\`--agent\`, \`--profile <name>\` or \`--prompt "<text>"\` on \`worktree new\` or
\`task start\` also starts an agent in the new worktree, so handing off a piece of
work is one command. From a task with no \`--prompt\`, the agent opens on the task
(title, description, and how to hand it back). Without \`--profile\` the repo's
default agent runs.

## Other repos

\`\`\`sh
orbital project                                  # this project: root, home repo, its repos (branch, changes, worktrees)
orbital repos                                    # every repo in the workspace: name, id, repo path (* = yours)
orbital task list --repo api                     # a sibling repo's open tasks
orbital task add "Bump the client" --repo api    # file work against it
orbital worktree new --repo api --worktree feat/x
\`\`\`

Worktree commands are scoped to this terminal's repo, and task commands to its
project. \`--repo <name|id>\`
(on \`task list/show/add/update/start/done/delete\`, \`worktrees\`, \`worktree new\`,
\`worktree remove\` and \`tab new\`) points one at a sibling repo in the same workspace instead. Passing
it is the opt-in, so writes go through. Reach across only when the work calls for it,
such as filing a bug that belongs to another repo, and tell the human which repo you touched.

## Working across repos in a project

A project groups repos that belong together, often with a home repo that holds
the shared docs. Its project session (the home repo's checkout, or the project's
root folder when it has no home) is where to plan work that spans them. From there:

\`\`\`sh
orbital project                                                    # pick the repos the work touches
orbital worktree new --repo api --task 12 --agent                  # api's part: its own worktree, linked to task #12, an agent on it
orbital tab new agent --repo api --worktree feat/health --prompt "Do task #12, then run the tests"   # an agent in a worktree that exists
orbital task add "Use the new endpoint" --repo web                 # file what is not started yet
orbital task add "Agree the API shape"                             # no --repo: work for the whole project
\`\`\`

Plan in the project session, then hand each repo its part: one worktree per
change, one agent per worktree, a prompt that says what done looks like. The
root folder session has no repo of its own, so worktree commands there need
\`--repo\`; tasks filed there go under no repo unless you pass one. In a member
repo, stay in that repo unless the task needs more.

## Folders in the rail

The cockpit's left rail can file a project's repos in folders, and nest them.
Folders are for the human's eye only: nothing moves on disk, and no repo or
project changes. Read them to learn how the human groups the repos, and
rearrange them only when asked to.

\`\`\`sh
orbital folder list                              # this project's folders and repos, as a tree
orbital folder add "Games"                       # a new folder among this project's repos
orbital folder add "Engines" --in Games          # nested in another
orbital folder move volterra --to Games/Engines  # file a repo (or a folder) in one
orbital folder move volterra --top               # back out to the top of the project's list
orbital folder move Engines --top --before api   # a place in a list: just before that row
orbital folder rename Games "Game dev"
orbital folder remove Games                      # only the folder goes; what was in it stays
\`\`\`

A folder is named by its name, by its path (\`Games/Engines\`) when two share a
name, or by its id. \`orbital project\` adds a FOLDER column once any repo is
filed in one. \`--rail\` works with the rail's own folders instead, the ones that
hold whole projects; the rows \`folder move\` takes are then projects.

## Tabs and dev servers

\`\`\`sh
orbital tab new terminal
orbital tab new browser http://localhost:5173   # in-app browser tab
orbital tab new file src/lib/cart.ts            # open a file in its own tab (reuses it if open)
orbital tab new file C:/Users/me/notes/plan.md  # any file on disk, by absolute path
orbital tab new agent claude                   # boot another agent (by its configured name) here
orbital tab new search "TODO("                  # content search across this checkout
orbital tab new terminal --repo api             # in another repo's root checkout
orbital tab new agent --repo api --worktree feat/x --prompt "<what to do>"
\`\`\`

\`--worktree <name|branch>\` picks one of the repo's worktrees instead of its root
checkout. \`--prompt\` starts the agent with that prompt on its first launch only.

A file tab can show a file outside every checkout: pass its absolute path. A
markdown file opens with a preview, and its relative images and links work
wherever it lives (images under its repo, or its own folder outside any repo).

When you start or stop a long-running dev server, tell the cockpit — the human
gets a one-click way to open it, and the tab menu lists it:

\`\`\`sh
orbital server add 5173        # a bare port expands to http://localhost:5173
orbital server remove 5173
orbital server list
\`\`\`

## In Orbital's chat view

A session in an agent tab's chat view (rather than its terminal) also has
Orbital's own MCP tools, named \`mcp__orbital__*\`. Without them you are in a
terminal: use the CLI above, and skip this section.

- **Show, don't paste.** \`show_artifact\` puts a visual, diagram, chart or rich
  report in front of the human, and they can open it in a full tab. \`open_file\`
  opens a file for them, in the workspace or anywhere else on disk.
- **Wizards, for steps only the human can do.** When the work needs them to act
  outside the code (sign up for a service, copy keys from a dashboard, set CI
  secrets, run a one-off migration), use \`open_wizard\` instead of a wall of
  instructions in the chat. It opens a tab that walks them through it, keeps
  their progress across restarts, and writes what they enter to the env file
  and GitHub secrets or variables. Secret values never come back to you, only
  whether they were set. Check \`wizard_status\` before asking about a step
  again; pass a wizard's id to \`open_wizard\` to reopen or revise it. The
  wizard tab has its own chat (a copy of the conversation that opened it) and
  its own terminal, with a Run button on each command, so write commands the
  human can run as they stand.
- **Loops are visible.** The chat shows every \`/loop\` and scheduled job
  (\`CronCreate\`, \`ScheduleWakeup\`) with its schedule, a countdown to its next
  run, its recent runs, and a Stop button. Don't restate the schedule at length:
  the human can see it. A self-paced loop's \`reason\` and \`noop\` show beside
  each run, so make the reason a plain sentence. A message starting
  \`${LOOP_STOP_PREFIX}\` comes from that button: cancel exactly
  the job it names, with the tool it names, and reply in one sentence. Jobs live
  in this session's process unless made durable, so they stop when the chat's
  session ends; make one durable only when the human asks for that.
- **Messages from Orbital.** A message starting \`[Orbital]\` is the cockpit
  talking (agent updates, a Stop), not the human typing. After about an hour
  idle, Orbital may compact a long conversation before its prompt cache
  expires; carry on from the summary as usual.

## Conventions worth following

- Move the task you are working on to \`in-progress\` when you pick it up, and off
  it when you are done.
- Register dev servers you start, and deregister them when you stop them.
- File follow-ups with \`orbital task add\` rather than growing the current change.
- Set \`needs-attention\` before asking a question the human must answer, so the
  cockpit surfaces you instead of waiting silently.
`
}

/** What Orbital would write, shown to the user before anything touches disk. */
export function plan(agent: AgentConfig): ClaudeSkillPlan {
  return { skillPath: skillPath(agent), markdown: skillMarkdown() }
}

/** Whether the file at `file` is one Orbital wrote (carries the marker). */
function isOrbitalSkill(file: string): boolean {
  try {
    return readFileSync(file, 'utf8').includes(SKILL_MARKER)
  } catch {
    return false
  }
}

/**
 * Write the skill. Refuses to touch a SKILL.md that exists but is NOT ours —
 * the user (or another tool) owns that file, and a personal skill overrides a
 * repo one, so silently replacing it could change how their sessions behave.
 */
export function install(agent: AgentConfig): ClaudeSkillStatus {
  const file = skillPath(agent)
  if (existsSync(file) && !isOrbitalSkill(file)) {
    throw new Error(
      `${file} already exists and was not written by Orbital. Move or delete it first — ` +
        'Orbital will not overwrite a skill it does not own.'
    )
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, skillMarkdown(), 'utf8')
  return status(agent)
}

/** Delete the skill — but only the SKILL.md that is ours, never a whole tree. */
export function remove(agent: AgentConfig): ClaudeSkillStatus {
  const file = skillPath(agent)
  if (existsSync(file) && isOrbitalSkill(file)) {
    rmSync(file, { force: true })
    // Claude Code treats the directory as the skill, so an empty one left behind
    // is a broken entry — but a skill dir can also hold supporting files someone
    // added (scripts, references). Take the directory only if nothing is in it.
    try {
      rmdirSync(dirname(file))
    } catch {
      /* not empty (or already gone) — leave whatever else lives there */
    }
  }
  return status(agent)
}

/** Read-only source-of-truth check; never throws. */
export function status(agent: AgentConfig): ClaudeSkillStatus {
  const file = skillPath(agent)
  let content: string | null = null
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    content = null
  }
  const ours = content !== null && content.includes(SKILL_MARKER)
  return {
    installed: ours,
    skillPath: file,
    foreign: content !== null && !ours,
    // Byte-for-byte, not a version compare. The version stamp moves with every
    // release whether the skill changed or not, and the skill can change within
    // one — what matters is whether the file on disk is the text this build
    // would write.
    outdated: ours && content !== skillMarkdown()
  }
}
