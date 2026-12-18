/**
 * The Orbital MCP server: a local HTTP MCP endpoint injected into every chat
 * session (T3 Code's pattern, PROPOSAL.md "Artifacts inline or to the side"),
 * giving the agent `show_artifact` and `open_file`, and the delegation tools
 * (`delegate`, `list_agents`, `agent_status`, `message_agent`, `report`,
 * `stop_agent`, `remove_worktree`) when the tab is given them. This file is transport only:
 * what the tools do is injected per tab (see main/delegation), bound to the
 * tab the token names.
 *
 * One server per app, bound to 127.0.0.1 on a random port and started on first
 * use. Each attached tab gets its own path segment (`/mcp/<random>`) and its own
 * bearer token, passed to the session as an MCP header, so one session can't
 * reach another tab's handlers and nothing else on the machine can call in.
 *
 * The transport is stateless: every POST gets a fresh McpServer + transport bound
 * to that tab, and the reply is plain JSON. The tools are quick and need no
 * server-to-client messages, so sessions would only add state to clean up.
 *
 * The MCP SDK ships CommonJS too, but it is loaded with a lazy `import()` like
 * the Agent SDK (claude-sdk.ts) so app startup never pays for it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer as McpServerLike } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ChatMcpServer } from './driver'
import { logger } from '../../logger'
import { buildArtifact, prunePersistedArtifacts, type ArtifactItem } from './artifacts'

export { ARTIFACT_GUIDANCE, publishInstruction } from './artifacts'

export interface ArtifactHandlers {
  onArtifact(item: ArtifactItem): void
  /** `path` is absolute (resolved against the tab's cwd) and names an existing file, inside the cwd or not. */
  onOpenFile(path: string, line?: number): void
  /** The wizard tools, already bound to this tab. Absent: they aren't offered. */
  wizards?: WizardTools
  /** The delegation tools, already bound to this tab. Absent: they aren't offered. */
  delegation?: DelegationTools
}

/** What open_wizard and wizard_status do, for one tab (main/wizard-tabs). Each returns the reply text or throws. */
export interface WizardTools {
  open(args: Record<string, unknown> & { id?: string }): Promise<string>
  status(args: { id?: string }): string | Promise<string>
  /** Read the wizard's terminal. Only a wizard's own chat has it. */
  terminal?(args: { lines?: number }): string
  /** Change one step of the chat's wizard. Only a wizard's own chat has it. */
  editStep?(args: Record<string, unknown> & { stepId: string }): string
}

/**
 * What the delegation tools do, for one tab. Each returns the reply text or
 * throws an Error whose message the agent gets back as a tool error.
 */
export interface DelegationTools {
  /** Offer `report`: only a delegated child has a parent to report to. */
  canReport: boolean
  delegate(args: {
    brief: string
    repo?: string
    worktree?: string
    name?: string
    branch?: string
    base?: string
    agent?: string
  }): Promise<string>
  listAgents(args: { all?: boolean }): string | Promise<string>
  agentStatus(args: { handle: string; items?: number }): Promise<string>
  report(args: { kind: 'done' | 'blocked' | 'progress'; text: string }): string | Promise<string>
  stopAgent(args: { handle: string }): Promise<string>
  messageAgent(args: { handle: string; text: string; approve?: boolean }): Promise<string>
  removeWorktree(args: { handle: string; force?: boolean }): Promise<string>
}

export interface OrbitalMcp {
  /** Register a tab. Calling it again for the same tab replaces its URL and token. */
  attach(tabId: string, cwd: string, handlers: ArtifactHandlers): ChatMcpServer
  detach(tabId: string): void
  close(): Promise<void>
}

export interface OrbitalMcpOptions {
  /** Where inline html/markdown artifacts are saved, so "Publish" always has a file. */
  persistDir?: string
}

interface TabEntry {
  tabId: string
  cwd: string
  token: Buffer
  handlers: ArtifactHandlers
}

/** Inline html is capped at 2 MB, and JSON escaping can roughly double it. */
const MAX_BODY_BYTES = 6 * 1024 * 1024

function text(msg: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: msg }], ...(isError ? { isError: true } : {}) }
}

/** Run a delegation handler, turning a throw into a tool error the agent can act on. */
async function call(tabId: string, tool: string, fn: () => string | Promise<string>): Promise<CallToolResult> {
  try {
    return text(await fn())
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.info(`orbital-mcp: ${tool} refused`, { tab: tabId, error: message })
    return text(message, true)
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent) return
  res.writeHead(status, { 'content-type': 'application/json', ...extra })
  res.end(JSON.stringify(body))
}

function rpcError(res: ServerResponse, status: number, message: string, extra?: Record<string, string>): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code: -32000, message }, id: null }, extra)
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) over = true
      else chunks.push(c)
    })
    req.on('end', () => resolveBody(over ? null : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function tokenMatches(header: string | undefined, token: Buffer): boolean {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  if (!m) return false
  const given = Buffer.from(m[1])
  return given.length === token.length && timingSafeEqual(given, token)
}

export async function createOrbitalMcp(opts: OrbitalMcpOptions = {}): Promise<OrbitalMcp> {
  const [{ McpServer }, { StreamableHTTPServerTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js')
  ])
  if (opts.persistDir) prunePersistedArtifacts(opts.persistDir)

  const bySlug = new Map<string, TabEntry>()
  const slugByTab = new Map<string, string>()

  function buildServer(entry: TabEntry): InstanceType<typeof McpServer> {
    const server = new McpServer({ name: 'orbital', version: '1.0.0' })

    server.registerTool(
      'show_artifact',
      {
        title: 'Show artifact',
        description:
          'Show the user an artifact in the chat: a self-contained HTML page, a workspace file (.html, .htm, .md, .svg), an http(s) URL, or markdown. Pass exactly one source. Max 2 MB.',
        inputSchema: {
          title: z.string().optional().describe('Short title shown on the artifact.'),
          html: z.string().optional().describe('A complete, self-contained HTML document.'),
          file: z.string().optional().describe('A workspace file path, relative to the working directory or absolute.'),
          url: z.string().optional().describe('An http(s) URL.'),
          markdown: z.string().optional()
        },
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => {
        const built = buildArtifact(args, {
          cwd: entry.cwd,
          persistDir: opts.persistDir,
          warn: (msg) => logger.warn('orbital-mcp: ' + msg, { tab: entry.tabId })
        })
        if (!built.ok) return text(built.error, true)
        try {
          entry.handlers.onArtifact(built.value)
        } catch (err) {
          logger.warn('orbital-mcp: onArtifact threw', { tab: entry.tabId, error: String(err) })
          return text('Could not show the artifact.', true)
        }
        return text(`Shown to the user as an artifact: ${built.value.title}`)
      }
    )

    server.registerTool(
      'open_file',
      {
        title: 'Open file',
        description:
          'Open a file in front of the user, in a file tab: a workspace file or any other file on disk. It opens at the top: Orbital cannot jump to a line yet.',
        inputSchema: {
          path: z.string().describe('Relative to the working directory, or absolute (anywhere on disk).'),
          line: z.number().int().positive().optional().describe('Not used yet: the file opens at the top.')
        },
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ path, line }) => {
        const full = resolve(entry.cwd, path)
        let isFile = false
        try {
          isFile = existsSync(full) && statSync(full).isFile()
        } catch {}
        if (!isFile) return text(`Not found: ${path}`, true)
        try {
          entry.handlers.onOpenFile(full, line)
        } catch (err) {
          logger.warn('orbital-mcp: onOpenFile threw', { tab: entry.tabId, error: String(err) })
          return text('Could not open the file.', true)
        }
        return text(`Opened ${path} for the user${line ? ` at the top of the file (Orbital can't jump to line ${line} yet)` : ''}.`)
      }
    )

    const wizardTools = entry.handlers.wizards
    if (wizardTools) registerWizardTools(server, entry.tabId, wizardTools)
    const tools = entry.handlers.delegation
    if (tools) registerDelegationTools(server, entry.tabId, tools)

    return server
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const m = /^\/mcp\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)
    const entry = m ? bySlug.get(m[1]) : undefined
    if (!entry) return rpcError(res, 404, 'Not found')
    if (!tokenMatches(req.headers.authorization, entry.token)) {
      return rpcError(res, 401, 'Unauthorized', { 'www-authenticate': 'Bearer' })
    }
    // Stateless: no standalone SSE stream (GET) and no session to end (DELETE).
    if (req.method !== 'POST') return rpcError(res, 405, 'Method not allowed', { allow: 'POST' })

    const raw = await readBody(req, MAX_BODY_BYTES)
    if (!raw) return rpcError(res, 413, 'Request too large')
    let body: unknown
    try {
      body = JSON.parse(raw.toString('utf8'))
    } catch {
      return sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })
    }

    const server = buildServer(entry)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  const http: Server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      logger.warn('orbital-mcp: request failed', { error: String(err) })
      rpcError(res, 500, 'Internal error')
    })
  })
  await new Promise<void>((resolveListen, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', () => {
      http.off('error', reject)
      resolveListen()
    })
  })
  const { port } = http.address() as AddressInfo

  return {
    attach(tabId, cwd, handlers) {
      const old = slugByTab.get(tabId)
      if (old) bySlug.delete(old)
      const slug = randomBytes(12).toString('base64url')
      const token = randomBytes(32).toString('base64url')
      bySlug.set(slug, { tabId, cwd, token: Buffer.from(token), handlers })
      slugByTab.set(tabId, slug)
      return {
        name: 'orbital',
        type: 'http',
        url: `http://127.0.0.1:${port}/mcp/${slug}`,
        headers: { Authorization: `Bearer ${token}` }
      }
    },
    detach(tabId) {
      const slug = slugByTab.get(tabId)
      if (slug) bySlug.delete(slug)
      slugByTab.delete(tabId)
    },
    async close() {
      bySlug.clear()
      slugByTab.clear()
      await new Promise<void>((r) => {
        http.close(() => r())
        http.closeAllConnections()
      })
    }
  }
}

let singleton: Promise<OrbitalMcp> | null = null

/** The app's Orbital MCP server, started on first call. Inline artifacts persist under userData/chat-artifacts. */
export function getOrbitalMcp(): Promise<OrbitalMcp> {
  singleton ??= (async () => {
    const { app } = await import('electron')
    const mcp = await createOrbitalMcp({ persistDir: join(app.getPath('userData'), 'chat-artifacts') })
    const close = mcp.close
    mcp.close = async () => {
      singleton = null
      await close()
    }
    return mcp
  })().catch((err) => {
    singleton = null
    throw err
  })
  return singleton
}

const WIZARD_FIELD = z.object({
  name: z.string().describe('Variable name, e.g. STRIPE_SECRET_KEY: the .env key and GitHub secret/variable name.'),
  label: z.string().describe('The prompt, e.g. "Paste the secret key".'),
  help: z.string().optional(),
  placeholder: z.string().optional(),
  secret: z.boolean().optional().describe('Hidden entry. Orbital writes it where it goes and never stores it.'),
  optional: z.boolean().optional(),
  pattern: z.string().optional().describe('A regex the value must match, e.g. "^sk_test_".'),
  env: z.boolean().optional().describe("Upsert it into the wizard's env file."),
  githubSecret: z.boolean().optional().describe('Set it as a GitHub Actions secret (only what CI needs).'),
  githubVariable: z.boolean().optional().describe('Set it as a GitHub Actions variable (non-secret).')
})

const WIZARD_STEP = z.object({
  id: z.string().describe('Stable id, e.g. "stripe-keys". Progress is kept by it when the wizard is revised.'),
  title: z.string(),
  body: z.string().optional().describe('Markdown: exactly what to do, e.g. "Dashboard → Developers → API keys → Reveal test key".'),
  links: z.array(z.object({ label: z.string(), url: z.string() })).optional().describe('Pages to open, before asking for what they show.'),
  commands: z.array(z.object({ label: z.string().optional(), command: z.string() })).optional().describe('Commands the user runs, with a copy button.'),
  checklist: z.array(z.string()).optional(),
  fields: z.array(WIZARD_FIELD).optional().describe('Values to capture.'),
  confirm: z.string().optional().describe('For an irreversible step: a statement the user must tick first.')
})

/** open_wizard and wizard_status. */
function registerWizardTools(server: McpServerLike, tabId: string, tools: WizardTools): void {
  server.registerTool(
    'open_wizard',
    {
      title: 'Open a wizard',
      description:
        "Open a step-by-step wizard in a tab, for a procedure only the user can do: provisioning a service, setting up credentials or CI secrets, walking a third-party dashboard, a one-off migration. Don't use it for steps you can do yourself. One focused task per step, in dependency order; open each page before asking for the value it shows; mark secrets secret; set GitHub secrets only for what CI uses; add confirm to anything irreversible. Never invent UI paths you don't know. Orbital keeps the user's progress across restarts and writes captured values to the env file and GitHub when they complete a step. Pass id to reopen a wizard, or id with steps to revise it.",
      inputSchema: {
        id: z.string().optional().describe('An existing wizard to reopen, or to revise when steps are given.'),
        title: z.string().optional().describe('Required for a new wizard.'),
        summary: z.string().optional().describe('Markdown for the opening page: what this sets up and what the user will need.'),
        envFile: z.string().optional().describe('Env file for env fields, relative to the worktree. Default ".env".'),
        steps: z.array(WIZARD_STEP).optional().describe('Required for a new wizard.')
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    (args) => call(tabId, 'open_wizard', () => tools.open(args))
  )
  server.registerTool(
    'wizard_status',
    {
      title: 'Wizard status',
      description:
        "Where a wizard stands: each step done, skipped or to do, the user's notes, captured non-secret values, which secrets were set, and any write that failed. With no id, lists this worktree's wizards.",
      inputSchema: { id: z.string().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    (args) => call(tabId, 'wizard_status', () => tools.status(args))
  )
  const { terminal, editStep } = tools
  if (terminal) {
    server.registerTool(
      'wizard_terminal',
      {
        title: "Read the wizard's terminal",
        description:
          "The last lines of the terminal in this wizard's tab, as plain text: what the user ran there and what it printed. Read it when they say a command failed, before asking them to paste anything. You can't type into it; they run the commands.",
        inputSchema: { lines: z.number().int().min(1).max(1000).optional().describe('How many lines, from the end. Default 120.') },
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => call(tabId, 'wizard_terminal', () => terminal(args))
    )
  }
  if (editStep) {
    server.registerTool(
      'edit_wizard_step',
      {
        title: 'Edit a wizard step',
        description:
          "Fix one step of this chat's wizard: the fields you pass replace the step's own (pass the whole list for commands, links, checklist or fields), the rest stay. The user's progress on the step is kept and they see the change at once. Use it when a command, flag or instruction turns out wrong, so the wizard stays right.",
        inputSchema: {
          stepId: z.string().describe('The step to change (its id, from the wizard context or wizard_status).'),
          ...WIZARD_STEP.omit({ id: true }).partial().shape
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      (args) => call(tabId, 'edit_wizard_step', () => editStep(args))
    )
  }
}

const HANDLE = z.string().describe('The agent\'s handle, e.g. "@3" (from delegate or list_agents).')

/** The delegation tools (docs/agent-delegation-plan.md §3). State changes come only through here. */
function registerDelegationTools(server: McpServerLike, tabId: string, tools: DelegationTools): void {
  server.registerTool(
    'delegate',
    {
      title: 'Delegate to an agent',
      description:
        "Open a worktree (or use an existing one) in this repo or another of the project's, and start a child agent there on a brief. The child sees only the brief, so make it self-contained. Returns the child's handle; its report arrives later as a message, so end your turn after delegating.",
      inputSchema: {
        brief: z.string().describe('Everything the child needs: the goal, where, how to verify, what to report.'),
        repo: z.string().optional().describe("A repo of this project, by name. Default: this tab's repo."),
        worktree: z.string().optional().describe('An existing worktree of that repo (name or branch) to start in, instead of a new one.'),
        name: z.string().optional().describe("The new worktree's name. Default: from the brief."),
        branch: z.string().optional().describe("The new worktree's branch. Default: made from its name."),
        base: z.string().optional().describe('The ref a new branch forks from. Default: HEAD of the repo.'),
        agent: z.string().optional().describe("A configured agent profile (Claude or Codex). Default: the repo's.")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    (args) => call(tabId, 'delegate', () => tools.delegate(args))
  )
  server.registerTool(
    'list_agents',
    {
      title: 'List agents',
      description: 'The agents you delegated to (all: true for every agent under you): handle, worktree, live status, outcome, last report.',
      inputSchema: { all: z.boolean().optional().describe('The whole tree under you, not just your own children.') },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    (args) => call(tabId, 'list_agents', () => tools.listAgents(args))
  )
  server.registerTool(
    'agent_status',
    {
      title: 'Agent status',
      description: "One agent under you in detail: its delegation, its worktree's git state, and the last items of its transcript.",
      inputSchema: {
        handle: HANDLE,
        items: z.number().int().positive().max(50).optional().describe('How many transcript items (default 10).')
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    (args) => call(tabId, 'agent_status', () => tools.agentStatus(args))
  )
  server.registerTool(
    'stop_agent',
    {
      title: 'Stop agent',
      description: 'Interrupt an agent under you and mark it cancelled. Its worktree and branch are kept.',
      inputSchema: { handle: HANDLE },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
    },
    (args) => call(tabId, 'stop_agent', () => tools.stopAgent(args))
  )
  server.registerTool(
    'message_agent',
    {
      title: 'Message an agent',
      description:
        "Send an agent under you a message: more work, a correction, an answer to its report. It arrives between its turns, and its reply comes back as a report. If the agent is waiting on a request (a question, or permission to use a tool), your text answers that instead: a question gets it as the answer; a permission request is denied, with your text as the reason. Pass approve: true to allow a permission request instead, which only works for what the agent's own permission mode would allow anyway.",
      inputSchema: {
        handle: HANDLE,
        text: z.string().describe('The message, or the answer to its open request.'),
        approve: z.boolean().optional().describe('Allow its open permission request (only within its own mode). Default: deny it with your text.')
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    (args) => call(tabId, 'message_agent', () => tools.messageAgent(args))
  )
  server.registerTool(
    'remove_worktree',
    {
      title: "Remove an agent's worktree",
      description:
        "Remove the worktree an agent under you ran in, once you have merged or no longer need its work: stops the agent if it is still running, then deletes the checkout. Its branch is kept. Refused for a root checkout, your own worktree, or one holding agents not under you; and, unless force, when it has uncommitted changes.",
      inputSchema: {
        handle: HANDLE,
        force: z.boolean().optional().describe('Discard uncommitted changes in it. Default: refuse when there are any.')
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
    },
    (args) => call(tabId, 'remove_worktree', () => tools.removeWorktree(args))
  )
  if (tools.canReport) {
    server.registerTool(
      'report',
      {
        title: 'Report to your parent',
        description:
          'Report to the agent that started you. done: finished, with a summary it can act on (what changed, the branch, what is left). blocked: stuck, with one specific question. progress: a note that waits for your next report. End your turn after done or blocked.',
        inputSchema: {
          kind: z.enum(['done', 'blocked', 'progress']),
          text: z.string().describe('The summary, the question, or the note.')
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      (args) => call(tabId, 'report', () => tools.report(args))
    )
  }
}
