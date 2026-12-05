/**
 * Orbital — agent-facing `orbital` CLI (PRD §9).
 *
 * This binary is injected on the PATH of every worktree terminal so the coding
 * agent running inside it can talk back to the cockpit: report its status, list
 * sibling worktrees, spawn new worktrees / tabs, and file tasks. It speaks the
 * `ControlRequest`/`ControlResponse` protocol over the local control pipe.
 *
 * It is bundled to `resources/cli/orbital.js` by esbuild, so it may use ONLY
 * Node builtins plus the shared contract types — and it imports those types by
 * RELATIVE path (the `@shared` alias is not resolvable at bundle time).
 */

import { connect } from 'node:net'
import {
  ENV,
  controlPipePath,
  type ControlRequest,
  type ControlResponse,
  type ControlCommand
} from '../shared/types'
import { envIdentity } from './env'

/* ------------------------------------------------------------------ usage -- */

const USAGE = `orbital — control the running Orbital cockpit from inside a worktree terminal.

Usage:
  orbital status <idle|working|needs-attention|error|done>
  orbital whoami
  orbital project
  orbital repos
  orbital worktrees [--repo <name|id>]
  orbital worktree new [--worktree <branch>] [--existing-branch <branch>] [--base <ref>] [--task <number>] [--repo <name|id>] [name]
                       [--agent] [--profile <name>] [--prompt "<text>"]
  orbital worktree sync
  orbital worktree remove <name|branch|id> [--stop-agents] [--force] [--repo <name|id>]
  orbital tab new <terminal|browser|file|agent|search> [arg] [--repo <name|id>] [--worktree <name|branch>]
  orbital tab new agent [profile] --prompt "<text>" [--repo <name|id>] [--worktree <name|branch>]
  orbital task add "<title>" [--description <text>] [--tags <a,b,c>] [--repo <name|id> | --no-repo]
  orbital task list [--all | --archived] [--status <status>] [--tag <tag>] [--repo <name|id> | --no-repo | --all-repos]
  orbital task show <number|id> [--repo <name|id>]
  orbital task update <number|id> [--status <draft|todo|in-progress|ready-for-review|done>] [--title <text>] [--description <text>] [--tags <a,b,c>] [--repo <name|id> | --no-repo]
  orbital task start <number|id> [--worktree <branch>] [--base <ref>] [--repo <name|id>] [name]
                     [--agent] [--profile <name>] [--prompt "<text>"]
  orbital task done <number|id> [--repo <name|id>]
  orbital task archive <number|id> [--repo <name|id>]      (alias: task delete)
  orbital task unarchive <number|id> [--repo <name|id>]
  orbital server add <url|port>
  orbital server remove <url|port>
  orbital server list
  orbital folder list [--rail]
  orbital folder add "<name>" [--in <folder>] [--rail]
  orbital folder move <repo|folder> (--to <folder> | --top) [--before <repo|folder>] [--rail]
  orbital folder rename <folder> "<name>" [--rail]
  orbital folder remove <folder> [--rail]
  orbital agents [--all]
  orbital agent show <@n|n>
  orbital agent wait <@n|n>... [--any] [--timeout <dur>]
  orbital help

Options:
  --json       print the raw JSON response instead of a table — use this when parsing
  --repo       act on another repo in this workspace (name or id, see \`orbital project\`
               and \`orbital repos\`). Without it, worktree commands stay scoped to this
               terminal's repo and task commands to its project; passing it is the
               explicit opt-in, and writes are allowed. On \`tab new\` it opens the tab in
               that repo's root checkout. On \`task add\` / \`task update\` it files the
               task under that repo.
  --no-repo    on \`task add\` / \`task update\`: file the task under no repo (work for
               the whole project); on \`task list\`: list only those tasks.
  --all-repos  on \`task list\`: every task of the project, whatever its repo. Without
               it the list is this terminal's: its repo's tasks from a repo worktree,
               the whole project's from the project session.
  --worktree   on \`tab new\`: open the tab in that worktree (name, branch or id) instead.
  --prompt     on \`tab new agent\`: start the agent with this prompt (first launch only).
               On \`worktree new\` / \`task start\`: start an agent in the new worktree
               with this prompt.
  --agent      on \`worktree new\` / \`task start\`: start an agent in the new worktree,
               in one step. From a task it opens on the task (title, description,
               how to hand it back) unless --prompt says otherwise.
  --profile    on \`worktree new\` / \`task start\`: which configured agent to start
               (implies --agent). Without it the repo's default runs.
  --stop-agents  on \`worktree remove\`: remove it even while its agent is working.
  --force      on \`worktree remove\`: discard its uncommitted changes. Without the
               two flags, a working agent or uncommitted changes refuse.
  --all        on \`agents\`: every delegated agent of the project, finished ones too.
               Without it only the open ones (working, waiting, blocked, or orphaned).
  --any        on \`agent wait\`: return when any one of the agents settles, not all.
  --timeout    on \`agent wait\`: how long to wait, e.g. 90s, 5m, 1h (plain number:
               seconds). Default 10m, at most 1h.
  --rail       on \`folder\` commands: work with the rail's own folders, the ones that
               hold projects, instead of the folders among this project's repos. The
               rows \`folder move\` takes are then projects.

Agents:
  \`orbital agents\` and \`orbital agent show\` look at the agents that agents in this
  project started with the \`delegate\` tool (handles like @3). They only read:
  delegating, reporting and stopping happen through the chat agents' Orbital tools.
  \`orbital agent wait\` returns once each agent has an outcome (reported, blocked,
  failed, cancelled) or is waiting on a request, and exits 3 if the time runs out.

Folders:
  \`orbital folder\` arranges the cockpit's left rail and nothing else: no repo moves
  on disk and no project changes. A project's repos can be filed in folders under
  its header, folders nest, and a folder is named by its name, by its path of names
  (\`Games/Engines\`) when the name alone is ambiguous, or by its id. \`folder remove\`
  deletes only the folder: what was in it stays, where the folder was.

Examples:
  orbital status needs-attention
  orbital whoami --json
  orbital worktree new --worktree feature/login "Login flow"
  orbital worktree new --existing-branch origin/pr-42
  orbital worktree sync
  orbital worktree remove feature/login
  orbital tab new browser http://localhost:5173
  orbital tab new agent "Claude (work)"
  orbital project
  orbital tab new agent --repo api --prompt "Add the /health endpoint, then run the tests"
  orbital tab new terminal --repo api --worktree feat/health
  orbital tab new search "TODO("
  orbital task add "Write tests" --description "cover the parser" --tags test
  orbital task list --status todo
  orbital task add "Bump the API client" --repo api
  orbital task add "Agree the release plan" --no-repo
  orbital task list --all-repos
  orbital task start 12
  orbital task start 14 --repo api
  orbital task start 12 --agent
  orbital worktree new "Health check" --prompt "Add the /health endpoint, then run the tests"
  orbital worktree new --repo api --task 14 --profile "Claude (work)"
  orbital task done 12
  orbital task archive 12
  orbital server add 5173
  orbital server remove 5173
  orbital folder list
  orbital folder add "Games"
  orbital folder add "Engines" --in Games
  orbital folder move volterra --to Games/Engines
  orbital folder move Engines --top --before api
  orbital folder remove Games
  orbital agents --all
  orbital agent show @3
  orbital agent wait @3 @4 --any --timeout 15m
`

/** Print usage to a stream and exit with the given code. */
function printUsage(stream: NodeJS.WriteStream, code: number): never {
  stream.write(USAGE)
  process.exit(code)
}

/** Bad invocation: usage to stderr, exit 1. */
function usageError(): never {
  return printUsage(process.stderr, 1)
}

/** Hard failure with a CLI-prefixed message on stderr. */
function fail(message: string): never {
  process.stderr.write(`orbital: ${message}\n`)
  process.exit(1)
}

/* ------------------------------------------------------------- arg parsing -- */

interface ParsedArgs {
  positionals: string[]
  flags: Record<string, string>
}

/**
 * Flags that never take a value, so the token after one stays a positional:
 * `task add --no-repo "Title"` must not read "Title" as the flag's value.
 */
const BOOLEAN_FLAGS = new Set(['all', 'archived', 'no-repo', 'all-repos', 'rail', 'top', 'agent', 'any', 'force', 'stop-agents'])

/**
 * Split tokens into positionals and `--flag value` / `--flag=value` pairs.
 * A `--flag` with no following value (or followed by another flag) is recorded
 * as an empty string, as is every {@link BOOLEAN_FLAGS} flag.
 */
function parseArgs(tokens: string[]): ParsedArgs {
  const positionals: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1)
      } else {
        const name = token.slice(2)
        const next = tokens[i + 1]
        if (next !== undefined && !next.startsWith('--') && !BOOLEAN_FLAGS.has(name)) {
          flags[name] = next
          i++
        } else {
          flags[name] = ''
        }
      }
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

/** Build a request, stamping in the identity Orbital injected into the env. */
function request(cmd: ControlCommand, args: Record<string, unknown>): ControlRequest {
  return {
    cmd,
    terminalId: process.env[ENV.terminalId],
    worktreeId: process.env[ENV.worktreeId],
    ...envIdentity(process.env),
    args
  }
}

// `editor` is the old name of `file`, still accepted (main maps it).
const TAB_TYPES = ['terminal', 'browser', 'file', 'editor', 'agent', 'search'] as const

/**
 * `--json` swaps every printer for the raw response payload. It is stripped from
 * argv before parsing: parseArgs would otherwise treat the token after a bare
 * `--json` as its value and swallow a positional (`--json "Login flow"`).
 */
let jsonMode = false

/**
 * Copy `--repo <name|id>` into the request args; main resolves it within
 * the workspace. A bare `--repo` is a usage error rather than a silent
 * fall-back to the caller's own repo. `--project` is the hidden pre-rename
 * spelling of the same flag.
 */
function withRepo(args: Record<string, unknown>, flags: Record<string, string>): Record<string, unknown> {
  const key = 'repo' in flags ? 'repo' : 'project' in flags ? 'project' : null
  if (key) {
    if (!flags[key]) usageError()
    args.repo = flags[key]
  }
  return args
}

/**
 * {@link withRepo}, plus `--no-repo` for the task commands that file a task
 * (or list by where it is filed). The two together are a contradiction.
 */
function withRepoChoice(args: Record<string, unknown>, flags: Record<string, string>): Record<string, unknown> {
  if ('no-repo' in flags) {
    if ('repo' in flags || 'project' in flags) fail('pass --repo or --no-repo, not both')
    args.noRepo = true
  }
  return withRepo(args, flags)
}

/**
 * Shared by `worktree new` and `task start` — both land on `worktree-new`, which
 * creates the checkout and (given a task) links and starts that task.
 */
function worktreeNewRequest(tokens: string[], taskId?: string): ControlRequest {
  const { positionals, flags } = parseArgs(tokens)
  const args: Record<string, unknown> = {}
  if (flags.worktree) args.worktree = flags.worktree
  if (flags['existing-branch']) args.existingBranch = flags['existing-branch']
  if (flags.base) args.base = flags.base
  // `task start <id>` names its task positionally; a stray `--task` must not
  // quietly redirect the worktree to a different one.
  const task = taskId ?? flags.task
  if (task) args.task = task
  if (positionals[0]) args.name = positionals[0]
  // Start an agent in it: `--agent` alone, or implied by naming its profile
  // or its prompt. Each of those flags present without a value is a mistake.
  if ('agent' in flags) args.agent = true
  for (const name of ['profile', 'prompt'] as const) {
    if (!(name in flags)) continue
    if (!flags[name]) usageError()
    args[name] = flags[name]
  }
  withRepo(args, flags)
  return request('worktree-new', args)
}

/** Turn argv into a ControlRequest, or terminate the process on a usage error. */
function buildRequest(argv: string[]): ControlRequest {
  const [cmd, ...rest] = argv

  switch (cmd) {
    case 'status': {
      const token = rest[0]
      if (!token) usageError()
      // The raw token is forwarded; the main process normalizes it. firedAt lets
      // the cockpit order this against async hook events racing over the pipe.
      return request('status', { status: token, firedAt: Date.now() })
    }

    case 'whoami':
      return request('whoami', {})

    case 'project':
      return request('project', {})

    // `flights` is a hidden backward-compat alias for `worktrees`.
    case 'worktrees':
    case 'flights':
      return request('worktrees', withRepo({}, parseArgs(rest).flags))

    // `projects` is a hidden backward-compat alias for `repos`.
    case 'repos':
    case 'projects':
      return request('repos', {})

    // `flight` is a hidden backward-compat alias for `worktree`.
    case 'worktree':
    case 'flight': {
      // `sync` copies the root checkout's env files into THIS worktree again.
      if (rest[0] === 'sync') return request('worktree-sync', {})
      // `remove` deletes another worktree and its checkout; the branch stays.
      if (rest[0] === 'remove') {
        const { positionals, flags } = parseArgs(rest.slice(1))
        if (positionals.length !== 1) usageError()
        return request(
          'worktree-remove',
          withRepo(
            {
              worktree: positionals[0],
              ...('force' in flags ? { force: true } : {}),
              ...('stop-agents' in flags ? { stopAgents: true } : {})
            },
            flags
          )
        )
      }
      if (rest[0] !== 'new') usageError()
      return worktreeNewRequest(rest.slice(1))
    }

    case 'tab': {
      if (rest[0] !== 'new') usageError()
      const { positionals, flags } = parseArgs(rest.slice(1))
      const type = positionals[0]
      if (!type || !TAB_TYPES.includes(type as (typeof TAB_TYPES)[number])) usageError()
      const args: Record<string, unknown> = { type }
      if (positionals[1]) args.arg = positionals[1]
      if ('worktree' in flags) {
        if (!flags.worktree) usageError()
        args.worktree = flags.worktree
      }
      if ('prompt' in flags) {
        if (!flags.prompt) usageError()
        if (type !== 'agent') fail('--prompt only applies to `tab new agent`')
        args.prompt = flags.prompt
      }
      return request('tab-new', withRepo(args, flags))
    }

    case 'task': {
      const sub = rest[0]
      const { positionals, flags } = parseArgs(rest.slice(1))

      if (sub === 'add') {
        const title = positionals[0]
        if (!title) usageError()
        const args: Record<string, unknown> = { title }
        if (flags.description) args.description = flags.description
        if (flags.tags) args.tags = flags.tags
        return request('task-add', withRepoChoice(args, flags))
      }
      if (sub === 'list') {
        const args: Record<string, unknown> = { all: 'all' in flags, archived: 'archived' in flags }
        if ('all-repos' in flags) {
          if ('repo' in flags || 'project' in flags || 'no-repo' in flags) {
            fail('pass one of --repo, --no-repo and --all-repos')
          }
          args.allRepos = true
        }
        if (flags.status) args.status = flags.status
        if (flags.tag) args.tag = flags.tag
        return request('task-list', withRepoChoice(args, flags))
      }
      if (sub === 'start') {
        const id = positionals[0]
        if (!id) usageError()
        // Everything after the task id is worktree options (`--worktree`, `--base`,
        // an optional name) — the task itself supplies the default branch/name.
        return worktreeNewRequest(rest.slice(2), id)
      }
      if (sub === 'update') {
        const id = positionals[0]
        if (!id) usageError()
        const args: Record<string, unknown> = { id }
        if (flags.status !== undefined) args.status = flags.status
        if (flags.title !== undefined) args.title = flags.title
        if (flags.description !== undefined) args.description = flags.description
        if (flags.tags !== undefined) args.tags = flags.tags
        // Here `--repo` also files the task under that repo; elsewhere
        // (`task done`, `show`) it only says where to find it.
        if ('repo' in flags || 'project' in flags) args.retag = true
        return request('task-update', withRepoChoice(args, flags))
      }
      if (sub === 'show') {
        const id = positionals[0]
        if (!id) usageError()
        return request('task-show', withRepo({ id }, flags))
      }
      if (sub === 'done') {
        const id = positionals[0]
        if (!id) usageError()
        return request('task-update', withRepo({ id, status: 'done' }, flags))
      }
      // Tasks are archived, never deleted; `delete` stays as an alias so
      // existing agent scripts keep working.
      if (sub === 'archive' || sub === 'delete' || sub === 'unarchive') {
        const id = positionals[0]
        if (!id) usageError()
        return request(sub === 'unarchive' ? 'task-unarchive' : 'task-archive', withRepo({ id }, flags))
      }
      return usageError()
    }

    case 'server': {
      const sub = rest[0]
      const { positionals } = parseArgs(rest.slice(1))
      if (sub === 'add' || sub === 'remove') {
        const url = positionals[0]
        if (!url) usageError()
        return request(sub === 'add' ? 'server-add' : 'server-remove', { url })
      }
      if (sub === 'list') return request('server-list', {})
      return usageError()
    }

    case 'folder': {
      const sub = rest[0]
      const { positionals, flags } = parseArgs(rest.slice(1))
      // `--rail` picks the rail's own folders over this project's; `--repo`
      // picks the project of another repo.
      const args: Record<string, unknown> = withRepo('rail' in flags ? { rail: true } : {}, flags)
      /** A flag that names a row: present means a value is required. */
      const named = (name: string): string | undefined => {
        if (!(name in flags)) return undefined
        if (!flags[name]) usageError()
        return flags[name]
      }
      if (sub === 'list') return request('folder-list', args)
      if (sub === 'add') {
        if (!positionals[0]) usageError()
        const parent = named('in')
        return request('folder-add', { ...args, name: positionals[0], ...(parent ? { in: parent } : {}) })
      }
      if (sub === 'move') {
        if (!positionals[0]) usageError()
        const to = named('to')
        const before = named('before')
        if ('top' in flags === (to !== undefined)) fail('say where it goes: --to <folder>, or --top')
        return request('folder-move', {
          ...args,
          row: positionals[0],
          ...(to ? { to } : { top: true }),
          ...(before ? { before } : {})
        })
      }
      if (sub === 'rename') {
        if (!positionals[0] || !positionals[1]) usageError()
        return request('folder-rename', { ...args, folder: positionals[0], name: positionals[1] })
      }
      // `delete` is accepted for `remove`: either way only the folder goes.
      if (sub === 'remove' || sub === 'delete') {
        if (!positionals[0]) usageError()
        return request('folder-remove', { ...args, folder: positionals[0] })
      }
      return usageError()
    }

    case 'agents':
      return request('agents', 'all' in parseArgs(rest).flags ? { all: true } : {})

    case 'agent': {
      const parsed = parseArgs(rest.slice(1))
      if (rest[0] === 'wait') {
        if (!parsed.positionals.length) usageError()
        const timeout = parsed.flags.timeout
        const timeoutMs = timeout === undefined ? undefined : parseDuration(timeout)
        if (timeoutMs === null) fail(`--timeout takes a duration like 90s, 5m or 1h, not '${timeout}'`)
        return request('agent-wait', {
          handles: parsed.positionals,
          ...('any' in parsed.flags ? { any: true } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {})
        })
      }
      if (rest[0] !== 'show') usageError()
      const handle = parsed.positionals[0]
      if (!handle) usageError()
      return request('agent-show', { handle })
    }

    case 'help':
    case '--help':
    case '-h':
      printUsage(process.stdout, 0)
      break

    default:
      usageError()
  }

  // Unreachable: every branch above either returns or exits.
  return usageError()
}

/* --------------------------------------------------------------- output ---- */

/** Render rows as a small fixed-width table. */
function printTable(cols: { key: string; head: string }[], rows: Record<string, string>[]): void {
  const widths = cols.map((c) => Math.max(c.head.length, ...rows.map((r) => (r[c.key] ?? '').length)))
  const line = (values: string[]): string =>
    values.map((v, i) => v.padEnd(widths[i])).join('  ').replace(/\s+$/, '')
  process.stdout.write(line(cols.map((c) => c.head)) + '\n')
  for (const r of rows) {
    process.stdout.write(line(cols.map((c) => r[c.key] ?? '')) + '\n')
  }
}

function printWorktrees(data: unknown): void {
  const list = Array.isArray(data) ? data : []
  if (list.length === 0) {
    process.stdout.write('No worktrees.\n')
    return
  }
  printTable(
    [
      { key: 'status', head: 'STATUS' },
      { key: 'name', head: 'NAME' },
      { key: 'branch', head: 'BRANCH' },
      { key: 'id', head: 'ID' }
    ],
    list.map((worktree) => {
      const o = (worktree ?? {}) as Record<string, unknown>
      return {
        status: String(o.status ?? ''),
        name: String(o.name ?? ''),
        branch: String(o.branch ?? ''),
        id: String(o.id ?? '')
      }
    })
  )
}

/** `orbital project`: the project's header, then one row per member repo. */
function printProject(data: unknown): void {
  const o = (data ?? {}) as Record<string, unknown>
  const home = (o.home ?? null) as { name?: string; path?: string } | null
  const repos = Array.isArray(o.repos) ? (o.repos as Record<string, unknown>[]) : []
  printFields([
    ['project', String(o.name ?? '')],
    ['root', String(o.rootPath ?? '')],
    ['home', home ? `${String(home.name ?? '')} (${String(home.path ?? '')})` : '(none; the project session runs in the root folder)']
  ])
  process.stdout.write('\n')
  if (repos.length === 0) {
    process.stdout.write('No repos in this project yet.\n')
    return
  }
  // A FOLDER column only when the cockpit's rail files some of them in folders.
  const filed = repos.some((r) => typeof r.folder === 'string' && r.folder)
  printTable(
    [
      { key: 'current', head: '' },
      { key: 'name', head: 'NAME' },
      ...(filed ? [{ key: 'folder', head: 'FOLDER' }] : []),
      { key: 'branch', head: 'BRANCH' },
      { key: 'state', head: 'STATE' },
      { key: 'worktrees', head: 'WORKTREES' },
      { key: 'tasks', head: 'TASKS' },
      { key: 'path', head: 'PATH' }
    ],
    repos.map((r) => ({
      // Marks the calling terminal's own repo.
      current: r.current ? '*' : '',
      name: `${String(r.name ?? '')}${r.home ? ' (home)' : ''}`,
      folder: typeof r.folder === 'string' ? r.folder : '',
      branch: r.branch == null ? '?' : String(r.branch),
      state: r.dirty == null ? '?' : r.dirty ? 'dirty' : 'clean',
      worktrees: String(Array.isArray(r.worktrees) ? r.worktrees.length : 0),
      tasks: String(r.openTasks ?? 0),
      path: String(r.path ?? '')
    }))
  )
  if (typeof o.openTasks === 'number') {
    process.stdout.write(`\nOpen tasks filed under no repo (the whole project): ${o.openTasks}\n`)
  }
}

function printRepos(data: unknown): void {
  const list = Array.isArray(data) ? data : []
  if (list.length === 0) {
    process.stdout.write('No repos.\n')
    return
  }
  printTable(
    [
      { key: 'current', head: '' },
      { key: 'name', head: 'NAME' },
      { key: 'id', head: 'ID' },
      { key: 'repoPath', head: 'REPO PATH' }
    ],
    list.map((repo) => {
      const o = (repo ?? {}) as Record<string, unknown>
      return {
        // Marks the calling terminal's own repo — the default scope.
        current: o.current ? '*' : '',
        name: String(o.name ?? ''),
        id: String(o.id ?? ''),
        repoPath: String(o.repoPath ?? '')
      }
    })
  )
}

/** A task's repo as the CLI prints it: its name, or that it has none. */
const repoLabel = (repo: unknown): string => (typeof repo === 'string' && repo ? repo : '(no repo)')

function printTasks(data: unknown, archived: boolean): void {
  const list = Array.isArray(data) ? data : []
  if (list.length === 0) {
    process.stdout.write(
      archived ? 'No archived tasks.\n' : 'No open tasks. (`--all` includes done and archived tasks.)\n'
    )
    return
  }
  const rows = list.map((task) => (task ?? {}) as Record<string, unknown>)
  // A REPO column only when the list mixes where tasks are filed (the
  // project session's list, `--all-repos`): one repo's list need not repeat it.
  const mixed = new Set(rows.map((o) => repoLabel(o.repo))).size > 1
  printTable(
    [
      { key: 'id', head: 'ID' },
      { key: 'status', head: 'STATUS' },
      ...(mixed ? [{ key: 'repo', head: 'REPO' }] : []),
      { key: 'title', head: 'TITLE' },
      { key: 'tags', head: 'TAGS' },
      { key: 'worktree', head: 'WORKTREE' }
    ],
    rows.map((o) => ({
      // The task number addresses `orbital task update/done`; a uuid prefix
      // is the fallback for rows from an app build that predates numbers.
      id: o.seq != null ? `#${o.seq}` : String(o.id ?? '').slice(0, 8),
      status: String(o.status ?? ''),
      repo: repoLabel(o.repo),
      title: String(o.title ?? ''),
      tags: Array.isArray(o.tags) ? o.tags.join(',') : '',
      worktree: o.worktreeId ? 'linked' : ''
    }))
  )
}

/** Key/value block: the shape `task show` and `whoami` both print. */
function printFields(rows: [string, string][]): void {
  for (const [key, value] of rows) process.stdout.write(`${key.padEnd(12)} ${value}\n`)
}

/** Where am I, and what does the cockpit think I'm doing? */
function printWhoami(data: unknown): void {
  const o = (data ?? {}) as Record<string, unknown>
  const task = (o.task ?? null) as { seq?: number; title?: string; status?: string } | null
  const servers = Array.isArray(o.servers) ? o.servers : []
  printFields([
    ['project', String(o.project ?? '')],
    ['repo', String(o.repo ?? '') || '(none; project session)'],
    ['worktree', `${String(o.worktree ?? '')}${o.kind ? ` (${String(o.kind)})` : ''}`],
    ['branch', String(o.branch ?? '')],
    ['path', String(o.path ?? '')],
    ['status', String(o.status ?? '')],
    ['task', task ? `#${task.seq} ${task.title} (${task.status})` : '(none)'],
    ['servers', servers.length ? servers.map(String).join(', ') : '(none)']
  ])
}

/** Full detail block for `orbital task show`. */
function printTaskDetail(data: unknown): void {
  const o = (data ?? {}) as Record<string, unknown>
  printFields([
    ['number', o.seq != null ? `#${o.seq}` : '(none)'],
    ['id', String(o.id ?? '')],
    ...(o.project ? [['project', String(o.project)] as [string, string]] : []),
    ['repo', o.repo ? String(o.repo) : '(none; the whole project)'],
    ['status', String(o.status ?? '')],
    ['title', String(o.title ?? '')],
    ['description', String(o.description ?? '') || '(none)'],
    ['tags', Array.isArray(o.tags) && o.tags.length > 0 ? o.tags.join(', ') : '(none)'],
    ['worktree', o.worktreeId ? String(o.worktreeId) : '(not linked)'],
    ['created', `${formatWhen(o.createdAt)}${o.createdBy ? ` by ${String(o.createdBy)}` : ''}`],
    ['updated', formatWhen(o.updatedAt)],
    ...(o.archivedAt != null ? [['archived', formatWhen(o.archivedAt)] as [string, string]] : [])
  ])
}

/** A unix-ms timestamp as local date and time, or '(unknown)' when absent. */
function formatWhen(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toLocaleString() : '(unknown)'
}

/**
 * `orbital folder list`: the rail's arrangement as an indented tree, a folder
 * as `Name/` with its rows under it.
 */
function printFolders(data: unknown): void {
  const o = (data ?? {}) as Record<string, unknown>
  const items = Array.isArray(o.items) ? (o.items as Record<string, unknown>[]) : []
  const rail = o.scope === 'rail'
  process.stdout.write(rail ? 'The rail: folders of projects\n' : `Project ${String(o.project ?? '')}: folders among its repos\n`)
  const hasFolder = (rows: Record<string, unknown>[]): boolean => rows.some((r) => r.kind === 'folder')
  if (!hasFolder(items)) {
    process.stdout.write(`No folders yet. (\`orbital folder add "<name>"${rail ? ' --rail' : ''}\`)\n`)
  }
  const print = (rows: Record<string, unknown>[], depth: number): void => {
    for (const row of rows) {
      const pad = '  '.repeat(depth + 1)
      if (row.kind !== 'folder') {
        process.stdout.write(`${pad}${String(row.name ?? '')}\n`)
        continue
      }
      const inside = Array.isArray(row.items) ? (row.items as Record<string, unknown>[]) : []
      process.stdout.write(`${pad}${String(row.name ?? '')}/${inside.length === 0 ? '  (empty)' : ''}\n`)
      print(inside, depth + 1)
    }
  }
  print(items, 0)
}

function printServers(data: unknown): void {
  const list = Array.isArray(data) ? data : []
  if (list.length === 0) {
    process.stdout.write('No dev servers registered. (`orbital server add <url|port>`)\n')
    return
  }
  for (const url of list) process.stdout.write(`${String(url)}\n`)
}

/** `orbital agents`: one row per delegated agent. */
function printAgents(data: unknown, all: boolean): void {
  const list = Array.isArray(data) ? (data as Record<string, unknown>[]) : []
  if (list.length === 0) {
    process.stdout.write(
      all ? 'No delegated agents in this project.\n' : 'No open delegated agents. (`orbital agents --all` lists finished ones too.)\n'
    )
    return
  }
  printTable(
    [
      { key: 'handle', head: 'AGENT' },
      { key: 'parent', head: 'PARENT' },
      { key: 'worktree', head: 'WORKTREE' },
      { key: 'repo', head: 'REPO' },
      { key: 'status', head: 'STATUS' },
      { key: 'outcome', head: 'OUTCOME' },
      { key: 'report', head: 'LAST REPORT' }
    ],
    list.map((o) => {
      const last = (o.lastReport ?? null) as { kind?: string; text?: string } | null
      return {
        handle: String(o.handle ?? ''),
        parent: String(o.parent ?? '(closed)'),
        worktree: String(o.worktree ?? '(closed)'),
        repo: String(o.repo ?? ''),
        status: String(o.status ?? 'closed'),
        outcome: String(o.outcome ?? 'open'),
        report: last ? `${last.kind}: ${oneLine(String(last.text ?? ''), 60)}` : ''
      }
    })
  )
}

/** `orbital agent show`: the delegation, then its messages in order. */
function printAgentDetail(data: unknown): void {
  const o = (data ?? {}) as Record<string, unknown>
  printFields([
    ['agent', String(o.handle ?? '')],
    ['parent', String(o.parent ?? '(closed)')],
    ['depth', String(o.depth ?? '')],
    ['worktree', String(o.worktree ?? '(closed)')],
    ['repo', String(o.repo ?? '')],
    ['branch', String(o.branch ?? '')],
    ['path', String(o.path ?? '')],
    ['status', String(o.status ?? 'closed')],
    ['outcome', String(o.outcome ?? 'open')],
    ['started', formatWhen(o.createdAt)],
    ['active', formatWhen(o.lastActivity)],
    ['brief', String(o.brief ?? '')],
    ['result', o.result ? String(o.result) : '(none yet)']
  ])
  const messages = Array.isArray(o.messages) ? (o.messages as Record<string, unknown>[]) : []
  if (!messages.length) return
  process.stdout.write('\nmessages:\n')
  for (const m of messages) {
    const arrow = m.direction === 'down' ? 'to child' : 'to parent'
    const tags = [arrow, m.auto ? 'auto' : '', m.deliveredAt == null ? 'undelivered' : ''].filter(Boolean).join(', ')
    process.stdout.write(`  ${formatWhen(m.createdAt)}  ${String(m.kind)} (${tags}): ${String(m.text ?? '')}\n`)
  }
}

/** `90s`, `5m`, `1h`, `500ms`, or a plain number of seconds, in ms; null if it isn't one. */
function parseDuration(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(text.trim())
  if (!m) return null
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? 's') as 'ms' | 's' | 'm' | 'h']
  return Math.round(Number(m[1]) * unit)
}

/** `orbital agent wait`: the agents as they ended up; exit 3 when the time ran out first. */
function printAgentWait(data: unknown): void {
  const o = (data ?? {}) as { timedOut?: boolean; agents?: unknown }
  printAgents(o.agents, true)
  if (o.timedOut) {
    process.stderr.write('orbital: timed out before the agents settled\n')
    process.exit(3)
  }
}

/** First line of `text`, cut to `max` characters for a table cell. */
function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

/** A one-line confirmation for the non-`worktrees` commands. */
function confirmation(req: ControlRequest, data: unknown): string {
  const d = (data ?? {}) as Record<string, unknown>
  // With `--repo` the write may land in another repo: name it.
  const into = req.args.repo && d.repo ? ` ${String(d.repo)}` : ''
  const to = into && ` to${into}`
  const inn = into && ` in${into}`
  switch (req.cmd) {
    case 'status':
      return `terminal status set to ${String(req.args.status ?? '')}`
    case 'worktree-new': {
      const name = d.name ?? req.args.name
      const branch = d.branch ?? req.args.worktree
      const task = (d.task ?? null) as { seq?: number } | null
      const agent = (d.agent ?? null) as { prompted?: boolean } | null
      return (
        `worktree created${inn}${name ? `: ${String(name)}` : ''}${branch ? ` (${String(branch)})` : ''}` +
        (task ? ` — task #${task.seq} started here` : '') +
        (agent ? `, agent started${agent.prompted ? ' on its prompt' : ''}` : '')
      )
    }
    case 'worktree-remove':
      return `worktree removed${inn}: ${String(d.name ?? req.args.worktree ?? '')}${d.branch ? ` (branch ${String(d.branch)} kept)` : ''}`
    case 'worktree-sync': {
      const copied = Array.isArray(d.copied) ? d.copied : []
      if (copied.length === 0) return 'no env files matched the sync patterns — nothing copied'
      return `synced ${copied.length} env file${copied.length === 1 ? '' : 's'} from the root checkout:\n` +
        copied.map((f) => `  ${String(f)}`).join('\n')
    }
    case 'tab-new': {
      const where = d.repo || d.worktree ? ` in ${[d.repo, d.worktree].filter(Boolean).map(String).join(' / ')}` : ''
      return `opened ${String(req.args.type ?? '')} tab${where}${req.args.prompt ? ' with its prompt' : ''}`
    }
    case 'task-add': {
      // Always say where it was filed: the default depends on the terminal.
      const where = d.repo ? ` to ${String(d.repo)}` : d.project ? ` to project ${String(d.project)} (no repo)` : to
      return `task added${where}: ${d.seq != null ? `#${d.seq} ` : ''}${String(d.title ?? req.args.title ?? '')}`
    }
    case 'task-update': {
      const filed = d.retagged ? ` (now filed under ${d.repo ? String(d.repo) : 'no repo'})` : ''
      return `task updated${inn}: ${String(d.title ?? '')} → ${String(d.status ?? '')}${filed}`
    }
    case 'task-archive':
    case 'task-delete':
      return `task archived${inn}: ${d.seq != null ? `#${d.seq} ` : ''}${String(d.title ?? '')}`
    case 'task-unarchive':
      return `task unarchived${inn}: ${d.seq != null ? `#${d.seq} ` : ''}${String(d.title ?? '')}`
    case 'server-add': {
      const n = Array.isArray(d.servers) ? d.servers.length : 0
      return `dev server registered: ${String(d.url ?? '')} (${n} live)`
    }
    case 'server-remove': {
      const n = Array.isArray(d.servers) ? d.servers.length : 0
      return `dev server removed: ${String(d.url ?? '')} (${n} live)`
    }
    case 'folder-add':
      return `folder added${folderScope(d)}: ${String(d.path ?? d.name ?? '')}`
    case 'folder-move': {
      const what = d.kind === 'folder' ? 'folder' : String(d.kind ?? 'row')
      const dest = d.folder ? `into ${String(d.folder)}` : `to the top${folderScope(d)}`
      return `${what} ${String(d.name ?? '')} moved ${dest}`
    }
    case 'folder-rename':
      return `folder renamed: ${String(d.was ?? '')} → ${String(d.name ?? '')}`
    case 'folder-remove': {
      const n = typeof d.released === 'number' ? d.released : 0
      const kept = n === 0 ? 'it was empty' : `the ${n} row${n === 1 ? '' : 's'} in it stay${n === 1 ? 's' : ''} where it was`
      return `folder removed: ${String(d.name ?? '')} (${kept}; nothing on disk changed)`
    }
    default:
      return typeof data === 'string' ? data : 'ok'
  }
}

/** ` in the rail` / ` in project <name>`: which list a folder command worked on. */
function folderScope(d: Record<string, unknown>): string {
  return d.scope === 'rail' ? ' in the rail' : d.project ? ` in project ${String(d.project)}` : ''
}

/* --------------------------------------------------------------- transport - */

/** How long to wait for the pipe to accept the connection at all. */
const CONNECT_TIMEOUT_MS = 3000

/**
 * How long to wait for the app's answer once connected. Most commands are a
 * DB round-trip; the two that do real work (a `git worktree add` plus env
 * sync, a file copy) get budgets matching main's own git ceilings. One timer
 * for the whole exchange used to report "not connected" after 3 s while the
 * worktree was still being created — so the agent retried and made a second.
 */
const DEFAULT_RESPONSE_TIMEOUT_MS = 30_000
const RESPONSE_TIMEOUT_MS: Partial<Record<ControlCommand, number>> = {
  'worktree-new': 10 * 60_000,
  'worktree-sync': 5 * 60_000,
  // Killing its terminals and retrying a locked delete (Windows) takes seconds, not minutes.
  'worktree-remove': 2 * 60_000
}

/** How long a wait is held open by default (matches main's DEFAULT_WAIT_MS), and at most. */
const AGENT_WAIT_DEFAULT_MS = 10 * 60_000
const AGENT_WAIT_MAX_MS = 60 * 60_000

/**
 * The response budget for a request. `agent wait` is held open by the app on
 * purpose, for as long as it was asked to wait, so its budget is that plus
 * the usual slack: the CLI must not give up on an answer that is still due.
 */
function responseBudgetFor(req: Pick<ControlRequest, 'cmd' | 'args'>): number {
  if (req.cmd === 'agent-wait') {
    const asked = Number(req.args.timeoutMs)
    const wait = Number.isFinite(asked) && asked >= 0 ? Math.min(asked, AGENT_WAIT_MAX_MS) : AGENT_WAIT_DEFAULT_MS
    return wait + DEFAULT_RESPONSE_TIMEOUT_MS
  }
  return RESPONSE_TIMEOUT_MS[req.cmd] ?? DEFAULT_RESPONSE_TIMEOUT_MS
}

/** Connect to the control pipe, send the request, print the single response. */
function send(req: ControlRequest): void {
  // ORBITAL_SOCKET pins the exact pipe per terminal; fall back to the well-known path.
  const pipePath = process.env[ENV.socket] || controlPipePath()
  const socket = connect(pipePath)
  socket.setEncoding('utf8')

  let settled = false
  let buffer = ''
  let timer: NodeJS.Timeout | undefined

  const finish = (fn: () => void): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    socket.removeAllListeners()
    socket.destroy()
    fn()
  }

  const notConnected = (): never => {
    process.stderr.write('orbital: not connected to Orbital — is the app running?\n')
    process.exit(1)
  }

  const responseBudget = responseBudgetFor(req)
  const timedOut = (): never => {
    // Exit 2, distinct from a plain failure: the command was accepted and may
    // well have completed — a caller must look before retrying.
    process.stderr.write(
      `orbital: no answer from Orbital after ${Math.round(responseBudget / 1000)}s — \`${req.cmd}\` was sent and may still be running or already done; check the cockpit before retrying\n`
    )
    process.exit(2)
  }

  timer = setTimeout(() => finish(notConnected), CONNECT_TIMEOUT_MS)

  socket.on('connect', () => {
    clearTimeout(timer)
    timer = setTimeout(() => finish(timedOut), responseBudget)
    socket.write(JSON.stringify(req) + '\n')
  })

  socket.on('data', (chunk: string) => {
    buffer += chunk
    const nl = buffer.indexOf('\n')
    if (nl === -1) return
    const lineText = buffer.slice(0, nl)
    finish(() => handleResponse(req, lineText))
  })

  socket.on('error', (err: NodeJS.ErrnoException) => {
    finish(() => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') notConnected()
      fail(err.message)
    })
  })

  socket.on('close', () => {
    finish(() => fail('connection closed before a response was received'))
  })
}

/** Parse and act on the response line. */
function handleResponse(req: ControlRequest, lineText: string): void {
  let res: ControlResponse
  try {
    res = JSON.parse(lineText) as ControlResponse
  } catch {
    fail('received a malformed response from Orbital')
  }

  if (!res.ok) {
    // Keep --json honest on the failure path too: one parseable object on stderr,
    // still exit 1 so plain shell checks keep working.
    if (jsonMode) {
      process.stderr.write(JSON.stringify({ ok: false, error: res.error || 'command failed' }) + '\n')
      process.exit(1)
    }
    fail(res.error || 'command failed')
  }

  if (jsonMode) {
    // The payload verbatim, so callers parse the app's own shapes rather than
    // a table this CLI happened to format.
    process.stdout.write(JSON.stringify(res.data ?? null, null, 2) + '\n')
  } else if (req.cmd === 'whoami') {
    printWhoami(res.data)
  } else if (req.cmd === 'repos') {
    printRepos(res.data)
  } else if (req.cmd === 'project') {
    printProject(res.data)
  } else if (req.cmd === 'worktrees') {
    printWorktrees(res.data)
  } else if (req.cmd === 'task-list') {
    printTasks(res.data, req.args.archived === true)
  } else if (req.cmd === 'task-show') {
    printTaskDetail(res.data)
  } else if (req.cmd === 'server-list') {
    printServers(res.data)
  } else if (req.cmd === 'folder-list') {
    printFolders(res.data)
  } else if (req.cmd === 'agents') {
    printAgents(res.data, req.args.all === true)
  } else if (req.cmd === 'agent-show') {
    printAgentDetail(res.data)
  } else if (req.cmd === 'agent-wait') {
    printAgentWait(res.data)
  } else {
    process.stdout.write(confirmation(req, res.data) + '\n')
  }
  process.exit(0)
}

/* ------------------------------------------------------------------ hook --- */

/**
 * `orbital hook <event>` — invoked by Claude Code hooks from ~/.claude/settings.json.
 *
 * The guard lives HERE (not in the settings JSON): if ORBITAL_WORKTREE_ID is absent
 * the session is not an Orbital one, so we exit 0 immediately and Claude is wholly
 * unaffected. Otherwise we read the event JSON from stdin and fire it at the cockpit
 * as a best-effort, never printing anything and ALWAYS exiting 0 so Claude is never
 * blocked or shown a hook error.
 */
function runHook(args: string[]): void {
  if (!process.env[ENV.worktreeId]) process.exit(0)
  const event = args.find((a) => !a.startsWith('--')) ?? ''

  // Stamp the fire time NOW, before the stdin wait. Hooks run async, each in its
  // own short-lived process, so pipe DELIVERY order is not fire order — the
  // cockpit uses this stamp to drop events that arrive after a later-fired one.
  const firedAt = Date.now()

  let input = ''
  let done = false
  const finish = (): void => {
    if (done) return
    done = true
    deliverHook(event, input, firedAt)
  }

  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (input += chunk))
  process.stdin.on('end', finish)
  process.stdin.on('error', finish)
  // stdin may not be piped in every Claude build; cap the wait so we never hang.
  setTimeout(finish, 400)
}

/** Send the hook event over the control pipe, then exit 0 regardless of outcome. */
function deliverHook(event: string, input: string, firedAt: number): void {
  let payload: Record<string, unknown> = {}
  try {
    payload = input.trim() ? (JSON.parse(input) as Record<string, unknown>) : {}
  } catch {
    payload = {}
  }

  const req = request('hook', { event, firedAt, payload })
  const pipePath = process.env[ENV.socket] || controlPipePath()
  const bail = setTimeout(() => process.exit(0), 1200)
  const socket = connect(pipePath)
  socket.on('connect', () => {
    socket.write(JSON.stringify(req) + '\n', () => socket.end())
  })
  socket.on('close', () => {
    clearTimeout(bail)
    process.exit(0)
  })
  socket.on('error', () => {
    clearTimeout(bail)
    process.exit(0)
  })
}

/* ----------------------------------------------------------------- main ---- */

const rawArgv = process.argv.slice(2)
jsonMode = rawArgv.includes('--json')
const argv = jsonMode ? rawArgv.filter((a) => a !== '--json') : rawArgv
if (argv[0] === 'hook') {
  // Hooks are observational only and must never disturb Claude — handled apart
  // from the normal request/response path (no stdout, always exit 0).
  runHook(argv.slice(1))
} else {
  send(buildRequest(argv))
}
