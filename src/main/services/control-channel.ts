import net from 'node:net'
import fs from 'node:fs'
import { ControlRequest, ControlResponse, controlPipePath } from '@shared/types'

/**
 * Handles one decoded {@link ControlRequest} from the `orbital` CLI and resolves
 * with the {@link ControlResponse} to write back. Throwing is tolerated by the
 * channel — the error is surfaced to the CLI as `{ ok: false, error }`.
 * `signal` aborts when the connection closes, so a request held open (an
 * `agent wait`) can stop once nobody is waiting for its answer.
 */
export type ControlHandler = (req: ControlRequest, signal?: AbortSignal) => Promise<ControlResponse>

/**
 * Local IPC server backing the `orbital` CLI control protocol (PRD §9, types.ts).
 *
 * Listens on the stable, platform-specific pipe from {@link controlPipePath}
 * (a Windows named pipe, or a unix-domain socket file under TMPDIR). Each
 * connection speaks newline-delimited JSON: one {@link ControlRequest} per line,
 * answered with one {@link ControlResponse} line. Multiple requests may be
 * pipelined over a single connection, and lines may arrive split across chunks.
 */
/** Cap on a connection's unterminated line — a sane request is a few KB. */
const MAX_LINE_BYTES = 1024 * 1024

export class ControlChannel {
  /**
   * The bound pipe path. Defaults to the legacy global name; the boot sequence
   * passes this instance's per-workspace path to {@link start} so concurrent
   * instances never collide.
   */
  pipePath: string = controlPipePath()

  private server: net.Server | null = null
  private readonly sockets = new Set<net.Socket>()

  /**
   * Bind the control server and route every decoded request through `handler`.
   * When `pipePath` is given it becomes this channel's bound path (the CLI is
   * handed the same value via `ORBITAL_SOCKET`). Resolves once the server is
   * listening; rejects if binding fails.
   */
  async start(handler: ControlHandler, pipePath?: string): Promise<void> {
    if (this.server) return
    if (pipePath) this.pipePath = pipePath

    // A unix socket file left behind by a crash blocks rebind with EADDRINUSE.
    // Windows named pipes have no filesystem entry, so this only applies off-win32.
    if (process.platform !== 'win32') {
      try {
        fs.unlinkSync(this.pipePath)
      } catch {
        // No stale socket to remove — fine.
      }
    }

    const server = net.createServer((socket) => {
      this.sockets.add(socket)
      socket.setEncoding('utf8')

      // Buffer raw bytes and dispatch on newline boundaries so a request split
      // across TCP/pipe chunks is reassembled before parsing.
      let buffer = ''
      // Aborted when the client goes away, for the requests still running.
      const gone = new AbortController()

      const flush = (line: string): void => {
        const trimmed = line.trim()
        if (!trimmed) return

        let req: ControlRequest
        try {
          req = JSON.parse(trimmed) as ControlRequest
        } catch (err) {
          this.send(socket, { ok: false, error: `invalid request: ${String(err)}` })
          return
        }

        handler(req, gone.signal)
          .then((res) => this.send(socket, res))
          .catch((err) => this.send(socket, { ok: false, error: String(err) }))
      }

      socket.on('data', (chunk: string) => {
        buffer += chunk
        let nl = buffer.indexOf('\n')
        while (nl !== -1) {
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          flush(line)
          nl = buffer.indexOf('\n')
        }
        // A client streaming bytes with no newline would grow the buffer without
        // bound; answer with an error and drop the connection instead.
        if (buffer.length > MAX_LINE_BYTES) {
          this.send(socket, { ok: false, error: 'request line too long' })
          socket.destroy()
        }
      })

      const drop = (): void => {
        this.sockets.delete(socket)
        gone.abort()
      }
      socket.on('close', drop)
      socket.on('error', drop)
    })

    this.server = server

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.server = null
        reject(err)
      }
      server.once('error', onError)
      server.listen(this.pipePath, () => {
        server.removeListener('error', onError)
        resolve()
      })
    })
  }

  /** Destroy all live connections and close the server, removing the socket file. */
  stop(): void {
    for (const socket of this.sockets) {
      socket.destroy()
    }
    this.sockets.clear()

    if (this.server) {
      this.server.close()
      this.server = null
    }

    if (process.platform !== 'win32') {
      try {
        fs.unlinkSync(this.pipePath)
      } catch {
        // Already gone — nothing to clean up.
      }
    }
  }

  /** Serialize a response as one NDJSON line; ignore writes to a dead socket. */
  private send(socket: net.Socket, res: ControlResponse): void {
    if (socket.destroyed) return
    try {
      socket.write(JSON.stringify(res) + '\n')
    } catch {
      // Peer vanished mid-write — drop silently.
    }
  }
}
