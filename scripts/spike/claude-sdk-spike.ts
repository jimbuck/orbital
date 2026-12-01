/**
 * Phase-0 spike for the chat view (docs/research/claude-ui/PROPOSAL.md).
 * Bundled to CommonJS like the main process and run with node against the
 * user's installed `claude`. Prints a JSON report; raw SDK messages go to
 * <out>/messages.jsonl. Not part of the app.
 *
 *   node scripts/spike/run.mjs <outDir> [claudeOverride]
 */
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { CanUseTool, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  buildChatOptions,
  buildChildEnv,
  claudeAuthStatus,
  loadClaudeSdk,
  resolveClaudeLaunch,
  type ClaudeLaunch
} from '../../src/main/services/agents/chat/claude-sdk'

const [outDir, override] = process.argv.slice(2)
const cwd = join(outDir, 'cwd')
mkdirSync(cwd, { recursive: true })
const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.USERPROFILE ?? '', '.claude')
const report: Record<string, unknown> = {}
const log = (tag: string, m: unknown) => appendFileSync(join(outDir, 'messages.jsonl'), JSON.stringify({ tag, m }) + '\n')
const env = () => buildChildEnv({ base: process.env, configDir, clientApp: 'orbital/spike' })
const MODEL = 'haiku'

async function run(name: string, fn: () => Promise<unknown>) {
  const t = Date.now()
  try {
    report[name] = { ok: true, ms: Date.now() - t, ...((await fn()) as object) }
  } catch (e) {
    report[name] = { ok: false, ms: Date.now() - t, error: String((e as Error)?.stack ?? e).slice(0, 600) }
  }
  ;(report[name] as { ms: number }).ms = Date.now() - t
}

async function* oneMessage(text: string): AsyncGenerator<SDKUserMessage> {
  yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' }
}

/** Run one turn, returning message-type counts, the final text and the result. */
async function turn(
  launch: ClaudeLaunch,
  tag: string,
  prompt: string,
  extra: Partial<Parameters<typeof buildChatOptions>[0]> = {},
  onMessage?: (m: SDKMessage, q: { interrupt(): Promise<unknown> }) => void | Promise<void>
) {
  const { query } = await loadClaudeSdk()
  const stderr: string[] = []
  const q = query({
    prompt: oneMessage(prompt),
    options: buildChatOptions({ launch, env: env(), cwd, model: MODEL, stderr: (d) => stderr.push(d), ...extra })
  })
  const counts: Record<string, number> = {}
  let text = ''
  let result: Record<string, unknown> | undefined
  let init: Record<string, unknown> | undefined
  let commands: number | string | undefined
  for await (const m of q) {
    log(tag, m)
    const key = m.type === 'system' || m.type === 'stream_event' ? `${m.type}:${(m as { subtype?: string; event?: { type: string } }).subtype ?? (m as { event: { type: string } }).event?.type}` : m.type
    counts[key] = (counts[key] ?? 0) + 1
    if (m.type === 'system' && m.subtype === 'init') {
      init = m as unknown as Record<string, unknown>
      commands = await q.supportedCommands().then((c) => c.length, (e: Error) => e.message)
    }
    if (m.type === 'assistant') for (const b of m.message.content) if (b.type === 'text') text += b.text
    if (m.type === 'result') result = m as unknown as Record<string, unknown>
    onMessage?.(m, q)
    if (m.type === 'result') break
  }
  return { counts, text: text.trim().slice(0, 200), result, init, commands, stderr: stderr.join('').slice(-400) }
}

function cli(launch: ClaudeLaunch, args: string[]): string {
  return execFileSync(launch.path, args, { cwd, env: env(), encoding: 'utf8', windowsHide: true, timeout: 120_000 }).trim()
}

async function main() {
  // 0. The bundled platform binary must not be needed.
  const platformPkg = join(process.cwd(), 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`)
  const hidden = platformPkg + '.spike-hidden'
  const restore = () => {
    if (existsSync(hidden)) renameSync(hidden, platformPkg)
  }
  process.on('exit', restore)
  process.on('unhandledRejection', (e) => {
    ;(report.unhandled ??= [] as string[]) as string[]
    ;(report.unhandled as string[]).push(String((e as Error)?.message ?? e))
  })
  if (existsSync(platformPkg)) renameSync(platformPkg, hidden)
  report.platformPackageHidden = existsSync(hidden)
  try {
    await run('lazyImport', async () => {
      const sdk = await loadClaudeSdk()
      return { exports: Object.keys(sdk).filter((k) => ['query', 'createSdkMcpServer', 'tool'].includes(k)) }
    })

    let launch: ClaudeLaunch
    try {
      launch = await resolveClaudeLaunch(override)
      report.launch = launch
    } catch (e) {
      report.launch = { error: String((e as Error).message) }
      return
    }

    await run('authStatus', async () => ({ status: await claudeAuthStatus(launch, env()) }))

    // 1. A first turn on a minted session id, on the profile's login.
    const sessionA = randomUUID()
    await run('firstTurn', async () => {
      const r = await turn(launch, 'firstTurn', 'Remember the word PINEAPPLE. Reply with just: OK', { sessionId: sessionA })
      const init = r.init ?? {}
      return {
        counts: r.counts,
        text: r.text,
        result: pick(r.result, ['subtype', 'is_error', 'total_cost_usd', 'num_turns', 'session_id', 'duration_ms']),
        init: {
          ...pick(init, ['apiKeySource', 'model', 'permissionMode', 'claude_code_version', 'output_style', 'session_id']),
          tools: (init.tools as unknown[])?.length,
          mcp_servers: (init.mcp_servers as unknown[])?.length,
          slash_commands: (init.slash_commands as unknown[])?.length,
          skills: (init.skills as unknown[])?.length,
          plugins: (init.plugins as unknown[])?.length,
          initKeys: Object.keys(init)
        },
        supportedCommands: r.commands,
        sessionIdHonoured: r.result?.session_id === sessionA,
        stderrTail: r.stderr
      }
    })

    // 2. The CLI resumes the SDK-created session (as a terminal tab would).
    await run('cliResumesSdkSession', async () => {
      const out = cli(launch, ['-p', '--model', MODEL, '--resume', sessionA, 'What word did I ask you to remember? Reply with just the word.'])
      return { reply: out.slice(0, 100), remembered: /PINEAPPLE/i.test(out) }
    })

    // 3. The SDK resumes a CLI-created session.
    const sessionB = randomUUID()
    await run('sdkResumesCliSession', async () => {
      cli(launch, ['-p', '--model', MODEL, '--session-id', sessionB, 'Remember the word MANGO. Reply with just: OK'])
      const r = await turn(launch, 'sdkResume', 'What word did I ask you to remember? Reply with just the word.', { resume: sessionB })
      return { reply: r.text, remembered: /MANGO/i.test(r.text), resultSession: r.result?.session_id }
    })

    // 4. canUseTool sees a write and can deny it.
    await run('canUseTool', async () => {
      const seen: { tool: string; input: unknown }[] = []
      const canUseTool: CanUseTool = async (toolName, input) => {
        seen.push({ tool: toolName, input })
        return { behavior: 'deny', message: 'Denied by the Orbital spike.' }
      }
      const r = await turn(
        launch,
        'canUseTool',
        'Create a file named spike.txt containing the word hello, using the Write tool. If you are denied, reply with just: DENIED',
        { canUseTool }
      )
      return { seen: seen.map((s) => s.tool), text: r.text, fileCreated: existsSync(join(cwd, 'spike.txt')) }
    })

    // 5. interrupt() mid-stream.
    await run('interrupt', async () => {
      let interruptedAt: number | null = null
      let deltas = 0
      const r = await turn(launch, 'interrupt', 'Count from 1 to 300, one number per line, nothing else.', {}, (m, q) => {
        if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && ++deltas === 3 && interruptedAt === null) {
          interruptedAt = Date.now()
          void q.interrupt()
        }
      })
      return { deltasBeforeEnd: deltas, result: pick(r.result, ['subtype', 'is_error']), textTail: r.text.slice(-40) }
    })
  } finally {
    if (existsSync(hidden)) renameSync(hidden, platformPkg)
    report.platformPackageRestored = existsSync(platformPkg)
    console.log(JSON.stringify(report, null, 2))
    process.exit(0)
  }
}

function pick(o: Record<string, unknown> | undefined, keys: string[]) {
  return o ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : undefined
}

void main()
