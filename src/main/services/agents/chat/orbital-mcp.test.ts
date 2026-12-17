// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ChatMcpServer } from './driver'
import { createOrbitalMcp, publishInstruction, ARTIFACT_GUIDANCE, type DelegationTools, type OrbitalMcp } from './orbital-mcp'
import { MAX_ARTIFACT_BYTES, type ArtifactItem } from './artifacts'
import type { TabDelegation } from '@shared/types'
import { memoryDelegationStore } from '../../../delegation/store'
import { DelegationService, type TabFacts } from '../../../delegation/service'

let root: string
let cwd: string
let persistDir: string
let mcp: OrbitalMcp

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'orbital-mcp-'))
  cwd = join(root, 'wt')
  persistDir = join(root, 'appdata')
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'report.html'), '<h1>Report</h1>')
  writeFileSync(join(cwd, 'notes.md'), '# Notes')
  writeFileSync(join(cwd, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  writeFileSync(join(cwd, 'big.html'), 'x'.repeat(MAX_ARTIFACT_BYTES + 1))
  writeFileSync(join(cwd, 'main.ts'), 'export {}')
  writeFileSync(join(root, 'secret.html'), '<p>outside</p>')
  mcp = await createOrbitalMcp({ persistDir })
})

afterAll(async () => {
  await mcp.close()
  rmSync(root, { recursive: true, force: true })
})

function handlers() {
  return { onArtifact: vi.fn<(item: ArtifactItem) => void>(), onOpenFile: vi.fn<(path: string, line?: number) => void>() }
}

async function connect(cfg: ChatMcpServer): Promise<Client> {
  if (cfg.type !== 'http') throw new Error('expected http')
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }))
  return client
}

function resultText(r: Awaited<ReturnType<Client['callTool']>>): string {
  return (r.content as { type: string; text: string }[]).map((c) => c.text).join('')
}

describe('orbital MCP server', () => {
  let h: ReturnType<typeof handlers>
  let cfg: ChatMcpServer
  let client: Client

  beforeEach(async () => {
    h = handlers()
    cfg = mcp.attach('tab-1', cwd, h)
    client = await connect(cfg)
  })

  it('returns an http config on loopback with a bearer header', () => {
    expect(cfg).toMatchObject({ name: 'orbital', type: 'http' })
    if (cfg.type !== 'http') return
    expect(cfg.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[A-Za-z0-9_-]+$/)
    expect(cfg.headers?.Authorization).toMatch(/^Bearer \S{20,}$/)
  })

  it('lists both tools', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['open_file', 'show_artifact'])
  })

  it('shows inline html, persists a copy and fires onArtifact', async () => {
    const r = await client.callTool({ name: 'show_artifact', arguments: { title: 'Chart', html: '<p>hi</p>' } })
    expect(r.isError).toBeFalsy()
    expect(resultText(r)).toBe('Shown to the user as an artifact: Chart')
    expect(h.onArtifact).toHaveBeenCalledTimes(1)
    const item = h.onArtifact.mock.calls[0][0]
    expect(item).toMatchObject({ kind: 'artifact', title: 'Chart', source: { html: '<p>hi</p>' } })
    expect(item.id).toMatch(/^artifact-/)
    expect(item.source.file).toBe(join(persistDir, `${item.id}.html`))
    expect(readFileSync(item.source.file!, 'utf8')).toBe('<p>hi</p>')
  })

  it('reads html, markdown and svg files inside the cwd', async () => {
    await client.callTool({ name: 'show_artifact', arguments: { title: 'R', file: 'docs/report.html' } })
    await client.callTool({ name: 'show_artifact', arguments: { title: 'N', file: join(cwd, 'notes.md') } })
    await client.callTool({ name: 'show_artifact', arguments: { title: 'S', file: 'logo.svg' } })
    const [html, md, svg] = h.onArtifact.mock.calls.map((c) => c[0].source)
    expect(html).toEqual({ html: '<h1>Report</h1>', file: join(cwd, 'docs', 'report.html') })
    expect(md).toEqual({ markdown: '# Notes', file: join(cwd, 'notes.md') })
    expect(svg.html).toContain('<svg')
    expect(svg.html).toMatch(/^<!doctype html>/)
  })

  it('accepts http(s) urls only', async () => {
    const ok = await client.callTool({ name: 'show_artifact', arguments: { title: 'U', url: 'https://example.com/x' } })
    expect(ok.isError).toBeFalsy()
    expect(h.onArtifact.mock.calls[0][0].source).toEqual({ url: 'https://example.com/x' })
    const bad = await client.callTool({ name: 'show_artifact', arguments: { title: 'U', url: 'file:///etc/passwd' } })
    expect(bad.isError).toBe(true)
    expect(h.onArtifact).toHaveBeenCalledTimes(1)
  })

  it('titles an untitled artifact from the page, the file or the host', async () => {
    await client.callTool({ name: 'show_artifact', arguments: { html: '<html><head><title> Planet sizes </title></head></html>' } })
    await client.callTool({ name: 'show_artifact', arguments: { html: '<p>no title</p>' } })
    await client.callTool({ name: 'show_artifact', arguments: { url: 'https://example.com/x' } })
    expect(h.onArtifact.mock.calls.map((c) => c[0].title)).toEqual(['Planet sizes', 'Artifact', 'example.com'])
  })

  it('requires exactly one source', async () => {
    const none = await client.callTool({ name: 'show_artifact', arguments: { title: 'X' } })
    const two = await client.callTool({ name: 'show_artifact', arguments: { title: 'X', html: '<p/>', url: 'https://a.b' } })
    expect(none.isError).toBe(true)
    expect(two.isError).toBe(true)
    expect(h.onArtifact).not.toHaveBeenCalled()
  })

  it('rejects files outside the cwd', async () => {
    for (const file of ['../secret.html', join(root, 'secret.html')]) {
      const r = await client.callTool({ name: 'show_artifact', arguments: { title: 'X', file } })
      expect(r.isError).toBe(true)
      expect(resultText(r)).toMatch(/outside the workspace/)
    }
    expect(h.onArtifact).not.toHaveBeenCalled()
  })

  it('rejects a symlink that escapes the cwd', async () => {
    const link = join(cwd, 'escape.html')
    try {
      symlinkSync(join(root, 'secret.html'), link, 'file')
    } catch {
      return // Windows without symlink rights: nothing to test.
    }
    const r = await client.callTool({ name: 'show_artifact', arguments: { title: 'X', file: 'escape.html' } })
    rmSync(link, { force: true })
    expect(r.isError).toBe(true)
    expect(h.onArtifact).not.toHaveBeenCalled()
  })

  it('caps file and inline sizes, and rejects other file types', async () => {
    const big = await client.callTool({ name: 'show_artifact', arguments: { title: 'X', file: 'big.html' } })
    expect(resultText(big)).toMatch(/too large/)
    const inline = await client.callTool({
      name: 'show_artifact',
      arguments: { title: 'X', html: 'x'.repeat(MAX_ARTIFACT_BYTES + 1) }
    })
    expect(resultText(inline)).toMatch(/too large/)
    const ts = await client.callTool({ name: 'show_artifact', arguments: { title: 'X', file: 'main.ts' } })
    expect(resultText(ts)).toMatch(/Unsupported file type/)
    expect(h.onArtifact).not.toHaveBeenCalled()
  })

  it('open_file resolves against the cwd and reports missing files', async () => {
    const ok = await client.callTool({ name: 'open_file', arguments: { path: 'main.ts', line: 3 } })
    expect(ok.isError).toBeFalsy()
    expect(h.onOpenFile).toHaveBeenCalledWith(join(cwd, 'main.ts'), 3)
    // The line isn't honored yet, and the reply must not claim it was.
    expect(resultText(ok)).not.toMatch(/main\.ts:3/)
    expect(resultText(ok)).toMatch(/at the top/)
    const missing = await client.callTool({ name: 'open_file', arguments: { path: 'nope.ts' } })
    expect(missing.isError).toBe(true)
    expect(resultText(missing)).toMatch(/Not found/)
    const dir = await client.callTool({ name: 'open_file', arguments: { path: 'docs' } })
    expect(dir.isError).toBe(true)
    expect(h.onOpenFile).toHaveBeenCalledTimes(1)
  })

  it('open_file opens files outside the cwd, relative or absolute', async () => {
    const rel = await client.callTool({ name: 'open_file', arguments: { path: '../secret.html' } })
    expect(rel.isError).toBeFalsy()
    const abs = await client.callTool({ name: 'open_file', arguments: { path: join(root, 'secret.html') } })
    expect(abs.isError).toBeFalsy()
    expect(h.onOpenFile.mock.calls.map((c) => c[0])).toEqual([join(root, 'secret.html'), join(root, 'secret.html')])
  })

  it('offers the wizard tools when the tab is given them, and passes the definition through', async () => {
    const open = vi.fn(async (args: Record<string, unknown>) => `opened ${String(args.title)}`)
    const status = vi.fn(() => {
      throw new Error('No wizard wiz-x in this worktree.')
    })
    const withWizards = await connect(mcp.attach('tab-w', cwd, { ...handlers(), wizards: { open, status } }))
    const names = (await withWizards.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual(['open_file', 'open_wizard', 'show_artifact', 'wizard_status'])
    const steps = [{ id: 'keys', title: 'Keys', fields: [{ name: 'API_KEY', label: 'Key', secret: true, env: true }] }]
    const ok = await withWizards.callTool({ name: 'open_wizard', arguments: { title: 'Setup', steps } })
    expect(resultText(ok)).toBe('opened Setup')
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ title: 'Setup', steps }))
    const missing = await withWizards.callTool({ name: 'wizard_status', arguments: { id: 'wiz-x' } })
    expect(missing.isError).toBe(true)
    expect(resultText(missing)).toMatch(/No wizard/)
    mcp.detach('tab-w')
  })

  it('rejects a missing or wrong token', async () => {
    if (cfg.type !== 'http') return
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    const none = await fetch(cfg.url, { method: 'POST', headers, body })
    expect(none.status).toBe(401)
    const wrong = await fetch(cfg.url, { method: 'POST', headers: { ...headers, authorization: 'Bearer nope' }, body })
    expect(wrong.status).toBe(401)
    const other = mcp.attach('tab-2', cwd, handlers())
    const crossed = await fetch(cfg.url, { method: 'POST', headers: { ...headers, ...(other as { headers: Record<string, string> }).headers }, body })
    expect(crossed.status).toBe(401)
    mcp.detach('tab-2')
  })

  it('stops answering a tab once detached, and re-attach rotates the url', async () => {
    const second = mcp.attach('tab-1', cwd, h)
    expect(second).not.toEqual(cfg)
    if (cfg.type !== 'http' || second.type !== 'http') return
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const res = await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body })
    expect(res.status).toBe(404)
    mcp.detach('tab-1')
    const after = await fetch(second.url, { method: 'POST', headers: { ...second.headers, 'content-type': 'application/json' }, body })
    expect(after.status).toBe(404)
  })
})

describe('prompt texts', () => {
  const base: ArtifactItem = { id: 'artifact-1', kind: 'artifact', title: 'Chart', source: {} }

  it('keeps the guidance short and names both tools', () => {
    expect(ARTIFACT_GUIDANCE).toContain('show_artifact')
    expect(ARTIFACT_GUIDANCE).toContain('open_file')
    expect(ARTIFACT_GUIDANCE).toContain('open_wizard')
    expect(ARTIFACT_GUIDANCE.length).toBeLessThan(1000)
  })

  it('names the file to publish when there is one', () => {
    const text = publishInstruction({ ...base, source: { html: '<p/>', file: 'C:\\data\\artifact-1.html' } })
    expect(text).toContain('C:\\data\\artifact-1.html')
    expect(text).toContain('claude.ai')
    expect(text).not.toContain('.orbital/artifacts')
  })

  it('asks the session to write the file first when there is none', () => {
    expect(publishInstruction({ ...base, source: { html: '<p/>' } })).toContain('.orbital/artifacts/artifact-1.html')
    expect(publishInstruction({ ...base, source: { markdown: '# x' } })).toContain('.orbital/artifacts/artifact-1.md')
  })
})

describe('orbital MCP delegation tools', () => {
  /** A real DelegationService over an in-memory store; tabs have no chat sessions here. */
  function world() {
    const store = memoryDelegationStore()
    const tabs = new Map<string, TabFacts>()
    const add = (id: string, delegation?: TabDelegation): TabFacts => {
      const t: TabFacts = { tabId: id, projectId: 'p1', worktree: `wt-${id}`, repo: 'api', branch: `b-${id}`, path: `C:/wt/${id}`, status: 'idle', ...(delegation ? { delegation } : {}) }
      tabs.set(id, t)
      return t
    }
    let n = 0
    const removed: string[] = []
    const service = new DelegationService({
      store,
      settings: () => ({ maxDepth: 3, maxChildrenPerRoot: 6, maxWakesPerDelegation: 5, maxWakesPerRoot: 30, childPermissionMode: 'auto' }),
      tab: (id) => tabs.get(id),
      session: () => undefined,
      prepareChild: async () => async (link) => {
        const t = add(`c${++n}`, link)
        // Each child gets a worktree opened for it.
        return { tabId: t.tabId, worktree: t.worktree, repo: t.repo, branch: t.branch, path: t.path, createdWorktreeId: t.worktree }
      },
      // One worktree per tab, the root's a root checkout.
      worktreeOf: (id) => {
        const t = tabs.get(id)
        return t
          ? { id: t.worktree, kind: id === 'root' ? 'root' : 'linked', name: t.worktree, path: t.path, branch: t.branch, repoId: 'r1', repo: 'api', repoBranch: 'main', agentTabIds: [id] }
          : undefined
      },
      removeWorktree: async (id) => {
        removed.push(id)
      },
      isClean: async () => true
    })
    add('root')
    const tools = (tabId: string): DelegationTools => ({
      canReport: !!tabs.get(tabId)?.delegation,
      delegate: (a) => service.delegate(tabId, a),
      listAgents: (a) => service.listAgents(tabId, a),
      agentStatus: (a) => service.agentStatus(tabId, a),
      report: (a) => service.report(tabId, a),
      stopAgent: (a) => service.stopAgent(tabId, a),
      messageAgent: (a) => service.messageAgent(tabId, a),
      removeWorktree: (a) => service.removeWorktree(tabId, a)
    })
    const clientFor = (tabId: string): Promise<Client> => connect(mcp.attach(tabId, cwd, { ...handlers(), delegation: tools(tabId) }))
    return { store, clientFor, removed }
  }

  it('offers the delegation tools to a tab given them, and report only to a delegated child', async () => {
    const w = world()
    const root = await w.clientFor('root')
    expect((await root.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'agent_status',
      'delegate',
      'list_agents',
      'message_agent',
      'open_file',
      'remove_worktree',
      'show_artifact',
      'stop_agent'
    ])
    const r = await root.callTool({ name: 'delegate', arguments: { brief: 'Add /health', repo: 'api' } })
    expect(r.isError).toBeFalsy()
    expect(resultText(r)).toContain('"handle":"@1"')
    const child = await w.clientFor('c1')
    expect((await child.listTools()).tools.map((t) => t.name)).toContain('report')
    // A tab attached without delegation handlers gets only the artifact tools.
    const plain = await connect(mcp.attach('plain', cwd, handlers()))
    expect((await plain.listTools()).tools.map((t) => t.name).sort()).toEqual(['open_file', 'show_artifact'])
  })

  it('carries reports up and keeps ancestor tools inside the caller subtree', async () => {
    const w = world()
    const root = await w.clientFor('root')
    await root.callTool({ name: 'delegate', arguments: { brief: 'one' } })
    await root.callTool({ name: 'delegate', arguments: { brief: 'two' } })
    const c1 = await w.clientFor('c1')
    await c1.callTool({ name: 'delegate', arguments: { brief: 'three' } })
    const c2 = await w.clientFor('c2')

    const reported = await c1.callTool({ name: 'report', arguments: { kind: 'done', text: 'one is done' } })
    expect(resultText(reported)).toMatch(/Reported done to your parent/)
    expect(w.store.inbox('root')).toMatchObject([{ kind: 'done', text: 'one is done', auto: false }])

    const listed = resultText(await root.callTool({ name: 'list_agents', arguments: { all: true } }))
    expect(listed.split('\n').map((l) => l.split(' ')[0])).toEqual(['@1', '@2', '@3'])
    expect(listed).toContain('Last report, done: "one is done"')

    // @3 is under c1 (and so under the root), not under its sibling c2.
    const fromSibling = await c2.callTool({ name: 'agent_status', arguments: { handle: '@3' } })
    expect(fromSibling.isError).toBe(true)
    expect(resultText(fromSibling)).toMatch(/No agent @3 under you/)
    const upward = await c1.callTool({ name: 'stop_agent', arguments: { handle: '@1' } })
    expect(upward.isError).toBe(true)
    expect(w.store.bySeq('p1', 1)?.outcome).toBe('reported')

    const fromRoot = await root.callTool({ name: 'stop_agent', arguments: { handle: '@3' } })
    expect(resultText(fromRoot)).toMatch(/Stopped @3/)
    expect(w.store.bySeq('p1', 3)?.outcome).toBe('cancelled')
  })

  it("carries remove_worktree for a child's worktree under the caller, and refuses one outside it", async () => {
    const w = world()
    const root = await w.clientFor('root')
    await root.callTool({ name: 'delegate', arguments: { brief: 'one' } })
    await root.callTool({ name: 'delegate', arguments: { brief: 'two' } })
    const c2 = await w.clientFor('c2')
    const sideways = await c2.callTool({ name: 'remove_worktree', arguments: { handle: '@1' } })
    expect(sideways.isError).toBe(true)
    expect(resultText(sideways)).toMatch(/No agent @1 under you/)
    expect(w.removed).toEqual([])

    const done = await root.callTool({ name: 'remove_worktree', arguments: { handle: '@1' } })
    expect(resultText(done)).toBe('Removed worktree wt-c1 (@1). Its branch b-c1 is kept.')
    expect(w.removed).toEqual(['wt-c1'])
    expect(w.store.bySeq('p1', 1)?.outcome).toBe('cancelled')
  })

  it('carries message_agent to an agent under the caller, and refuses one outside it', async () => {
    const w = world()
    const root = await w.clientFor('root')
    await root.callTool({ name: 'delegate', arguments: { brief: 'one' } })
    await root.callTool({ name: 'delegate', arguments: { brief: 'two' } })
    const sent = await root.callTool({ name: 'message_agent', arguments: { handle: '@1', text: 'Use port 8080.' } })
    expect(sent.isError).toBeFalsy()
    // No chat session in this world: it waits, as for a child in the terminal view.
    expect(resultText(sent)).toMatch(/Queued for @1/)
    expect(w.store.inbox('c1')).toMatchObject([{ direction: 'down', kind: 'steer', text: 'Use port 8080.' }])

    const c2 = await w.clientFor('c2')
    const sideways = await c2.callTool({ name: 'message_agent', arguments: { handle: '@1', text: 'hi' } })
    expect(sideways.isError).toBe(true)
    expect(resultText(sideways)).toMatch(/No agent @1 under you/)
    const approveNothing = await root.callTool({ name: 'message_agent', arguments: { handle: '@2', text: '', approve: true } })
    expect(resultText(approveNothing)).toMatch(/nothing to approve/)
  })
})
