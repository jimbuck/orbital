/**
 * The Orbital MCP server: a local HTTP MCP endpoint injected into every chat
 * session (T3 Code's pattern, PROPOSAL.md "Artifacts inline or to the side"),
 * giving the agent `show_artifact` and `open_file`.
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
import { join } from 'node:path'
import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ChatMcpServer } from './driver'
import { logger } from '../../logger'
import {
  buildArtifact,
  prunePersistedArtifacts,
  resolveInside,
  type ArtifactItem
} from './artifacts'

export { ARTIFACT_GUIDANCE, publishInstruction } from './artifacts'

export interface ArtifactHandlers {
  onArtifact(item: ArtifactItem): void
  /** `path` is absolute (resolved against the tab's cwd and checked to be inside it). */
  onOpenFile(path: string, line?: number): void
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
        description: 'Open a workspace file in front of the user. It opens at the top: Orbital cannot jump to a line yet.',
        inputSchema: {
          path: z.string().describe('Relative to the working directory, or absolute inside it.'),
          line: z.number().int().positive().optional().describe('Not used yet: the file opens at the top.')
        },
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ path, line }) => {
        const inside = resolveInside(entry.cwd, path)
        if (!inside.ok) return text(inside.error, true)
        let isFile = false
        try {
          isFile = existsSync(inside.value) && statSync(inside.value).isFile()
        } catch {}
        if (!isFile) return text(`Not found: ${path}`, true)
        try {
          entry.handlers.onOpenFile(inside.value, line)
        } catch (err) {
          logger.warn('orbital-mcp: onOpenFile threw', { tab: entry.tabId, error: String(err) })
          return text('Could not open the file.', true)
        }
        return text(`Opened ${path} for the user${line ? ` at the top of the file (Orbital can't jump to line ${line} yet)` : ''}.`)
      }
    )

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
