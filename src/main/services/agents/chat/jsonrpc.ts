/**
 * Newline-delimited JSON-RPC 2.0 over a child's stdio, shared by the Codex
 * app-server and ACP drivers. Both protocols are bidirectional: the agent sends
 * us requests too (approvals, fs reads), so the peer answers incoming requests
 * through a handler that may stay pending until the user decides.
 *
 * Codex's app-server speaks JSON-RPC without the `"jsonrpc": "2.0"` member, so
 * the version tag is optional on write and never required on read.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { resolveExecutable } from '../executable'
import { unwrapCmdShim } from './claude-sdk'

export type RpcId = number | string

/** A JSON-RPC error, thrown by `request()` and by request handlers to answer with an error. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export const RPC_METHOD_NOT_FOUND = -32601
export const RPC_INVALID_PARAMS = -32602
export const RPC_INTERNAL_ERROR = -32603

export interface JsonRpcPeerOptions {
  /** Writes one serialized message plus newline to the agent. */
  write: (line: string) => void
  /** Add `"jsonrpc": "2.0"` to outgoing messages (ACP yes, Codex no). */
  includeVersion: boolean
  onNotification: (method: string, params: unknown) => void
  /** Answer an agent request. Reject with RpcError to send a JSON-RPC error. */
  onRequest: (method: string, params: unknown, id: RpcId) => Promise<unknown>
  /** A line that isn't a JSON object, or a response to nothing we sent. */
  onProtocolNoise?: (line: string) => void
}

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export class JsonRpcPeer {
  private nextId = 1
  private readonly pending = new Map<RpcId, Pending>()
  private buffer = ''
  private closedWith: Error | null = null

  constructor(private readonly opts: JsonRpcPeerOptions) {}

  /** Feed raw stdout text; complete lines are dispatched, a partial tail is kept. */
  feed(chunk: string): void {
    this.buffer += chunk
    let nl: number
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl).replace(/\r$/, '')
      this.buffer = this.buffer.slice(nl + 1)
      if (line.trim()) this.dispatch(line)
    }
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith)
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = { method, resolve: resolve as (v: unknown) => void, reject }
      if (timeoutMs) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new RpcError(RPC_INTERNAL_ERROR, `${method} timed out after ${timeoutMs} ms`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
      try {
        this.send(params === undefined ? { id, method } : { id, method, params })
      } catch (err) {
        clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.closedWith) return
    try {
      this.send(params === undefined ? { method } : { method, params })
    } catch {
      // A dead pipe surfaces through the child's exit, not here.
    }
  }

  /** Fail every outstanding request; later requests reject immediately. */
  close(reason: Error): void {
    if (this.closedWith) return
    this.closedWith = reason
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(reason)
    }
    this.pending.clear()
  }

  get closed(): boolean {
    return this.closedWith !== null
  }

  private send(message: Record<string, unknown>): void {
    const body = this.opts.includeVersion ? { jsonrpc: '2.0', ...message } : message
    this.opts.write(`${JSON.stringify(body)}\n`)
  }

  private dispatch(line: string): void {
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      this.opts.onProtocolNoise?.(line)
      return
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      this.opts.onProtocolNoise?.(line)
      return
    }
    const m = msg as Record<string, unknown>
    const id = typeof m.id === 'number' || typeof m.id === 'string' ? m.id : undefined
    if (typeof m.method === 'string') {
      if (id === undefined) this.safeNotify(m.method, m.params)
      else this.answer(id, m.method, m.params)
      return
    }
    if (id === undefined) {
      this.opts.onProtocolNoise?.(line)
      return
    }
    const entry = this.pending.get(id)
    if (!entry) {
      this.opts.onProtocolNoise?.(line)
      return
    }
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (m.error && typeof m.error === 'object') {
      const e = m.error as Record<string, unknown>
      entry.reject(
        new RpcError(typeof e.code === 'number' ? e.code : RPC_INTERNAL_ERROR, String(e.message ?? 'error'), e.data)
      )
    } else {
      entry.resolve(m.result)
    }
  }

  private safeNotify(method: string, params: unknown): void {
    try {
      this.opts.onNotification(method, params)
    } catch {
      // Drivers report their own failures as events; one bad frame must not stop the stream.
    }
  }

  private answer(id: RpcId, method: string, params: unknown): void {
    let result: Promise<unknown>
    try {
      result = this.opts.onRequest(method, params, id)
    } catch (err) {
      result = Promise.reject(err)
    }
    result.then(
      (value) => {
        if (!this.closedWith) this.send({ id, result: value ?? null })
      },
      (err: unknown) => {
        if (this.closedWith) return
        const rpc =
          err instanceof RpcError
            ? err
            : new RpcError(RPC_INTERNAL_ERROR, err instanceof Error ? err.message : String(err))
        this.send({
          id,
          error: { code: rpc.code, message: rpc.message, ...(rpc.data !== undefined ? { data: rpc.data } : {}) }
        })
      }
    )
  }
}

/** The slice of ChildProcess the drivers use, so tests can hand in a fake. */
export interface ChildProcessLike {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly pid?: number
  exitCode: number | null
  kill(signal?: NodeJS.Signals | number): boolean
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
}

export type SpawnFn = (
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string> }
) => ChildProcessLike

/** Never through a shell: argv carries model names and paths a shell would re-parse. */
export const defaultSpawn: SpawnFn = (file, args, opts) =>
  nodeSpawn(file, args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false
  })

/** How to start an agent CLI without a shell. */
export interface CliLaunch {
  file: string
  /** Args before the agent's own (the JS entry point, when run under node). */
  prefixArgs: string[]
  /** Extra env (ELECTRON_RUN_AS_NODE when the "node" is Electron itself). */
  env: Record<string, string>
}

/**
 * Turn a profile's executable (or a PATH lookup of `name`) into something we
 * can spawn directly. An npm global install on Windows gives a `.cmd` shim; we
 * run what it points at instead (see unwrapCmdShim), and a JS entry point runs
 * under Electron's own node via ELECTRON_RUN_AS_NODE.
 */
export async function resolveCliLaunch(
  execPath: string | undefined,
  name: string,
  readText: (path: string) => string = (p) => readFileSync(p, 'utf8'),
  nodePath: string = process.execPath
): Promise<CliLaunch> {
  const exe = await resolveExecutable(execPath, name)
  const asJs = (path: string): CliLaunch => ({
    file: nodePath,
    prefixArgs: [path],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  })
  if (exe.prefixArgs.length === 0) {
    return ['.js', '.cjs', '.mjs'].includes(extname(exe.file).toLowerCase())
      ? asJs(exe.file)
      : { file: exe.file, prefixArgs: [], env: {} }
  }
  const shim = exe.prefixArgs[exe.prefixArgs.length - 1]
  const ext = extname(shim).toLowerCase()
  if (ext === '.cmd' || ext === '.bat') {
    const target = unwrapCmdShim(shim, readText(shim))
    if (target) return target.kind === 'js' ? asJs(target.path) : { file: target.path, prefixArgs: [], env: {} }
  }
  throw new Error(`Can't run ${name} from ${shim} without a shell. Set the path to the ${name} executable in Settings → Agent.`)
}

/** Resolve once the child has exited, or after `timeoutMs` (then it is killed). */
export function waitForExit(child: ChildProcessLike, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {}
      resolve()
    }, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Bounded tail of a child's stderr, for error notices. */
export class StderrTail {
  private text = ''
  constructor(private readonly max = 4000) {}
  push(chunk: string): void {
    this.text = (this.text + chunk).slice(-this.max)
  }
  get value(): string {
    return this.text.trim()
  }
}
