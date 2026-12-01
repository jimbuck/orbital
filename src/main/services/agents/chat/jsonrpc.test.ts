// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../executable', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../executable')>()),
  resolveExecutable: vi.fn()
}))

import { resolveExecutable } from '../executable'
import { JsonRpcPeer, RpcError, resolveCliLaunch } from './jsonrpc'

function peerWith(overrides: Partial<ConstructorParameters<typeof JsonRpcPeer>[0]> = {}) {
  const written: Record<string, unknown>[] = []
  const notes: [string, unknown][] = []
  const peer = new JsonRpcPeer({
    includeVersion: true,
    write: (line) => {
      expect(line.endsWith('\n')).toBe(true)
      written.push(JSON.parse(line))
    },
    onNotification: (method, params) => notes.push([method, params]),
    onRequest: async () => ({ ok: true }),
    ...overrides
  })
  return { peer, written, notes }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('JsonRpcPeer', () => {
  it('matches responses to requests across split chunks', async () => {
    const { peer, written } = peerWith()
    const p = peer.request('initialize', { a: 1 })
    expect(written[0]).toEqual({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { a: 1 } })
    peer.feed('{"jsonrpc":"2.0","id":1,"res')
    peer.feed('ult":{"v":2}}\r\n')
    await expect(p).resolves.toEqual({ v: 2 })
  })

  it('omits the version tag when asked (Codex)', () => {
    const { peer, written } = peerWith({ includeVersion: false })
    void peer.request('thread/start', {})
    peer.notify('initialized')
    expect(written).toEqual([{ id: 1, method: 'thread/start', params: {} }, { method: 'initialized' }])
  })

  it('rejects with RpcError on an error response', async () => {
    const { peer } = peerWith()
    const p = peer.request('x')
    peer.feed('{"id":1,"error":{"code":-32000,"message":"auth required","data":{"k":1}}}\n')
    await expect(p).rejects.toMatchObject({ name: 'RpcError', code: -32000, message: 'auth required', data: { k: 1 } })
  })

  it('dispatches notifications and survives a throwing handler and junk lines', () => {
    const noise: string[] = []
    let calls = 0
    const { peer } = peerWith({
      onNotification: () => {
        calls++
        throw new Error('boom')
      },
      onProtocolNoise: (l) => noise.push(l)
    })
    peer.feed('not json\n{"method":"a"}\n[1]\n{"method":"b","params":{}}\n')
    expect(calls).toBe(2)
    expect(noise).toEqual(['not json', '[1]'])
  })

  it('answers incoming requests with results or errors', async () => {
    const { peer, written } = peerWith({
      onRequest: async (method) => {
        if (method === 'fail') throw new RpcError(-32602, 'bad path')
        if (method === 'crash') throw new Error('oops')
        return { content: 'hi' }
      }
    })
    peer.feed('{"jsonrpc":"2.0","id":"a","method":"fs/read_text_file","params":{}}\n')
    peer.feed('{"jsonrpc":"2.0","id":7,"method":"fail"}\n')
    peer.feed('{"jsonrpc":"2.0","id":8,"method":"crash"}\n')
    await flush()
    expect(written).toEqual([
      { jsonrpc: '2.0', id: 'a', result: { content: 'hi' } },
      { jsonrpc: '2.0', id: 7, error: { code: -32602, message: 'bad path' } },
      { jsonrpc: '2.0', id: 8, error: { code: -32603, message: 'oops' } }
    ])
  })

  it('fails pending requests on close and refuses new ones', async () => {
    const { peer } = peerWith()
    const p = peer.request('slow')
    peer.close(new Error('exited'))
    await expect(p).rejects.toThrow('exited')
    await expect(peer.request('later')).rejects.toThrow('exited')
  })

  it('times out a request', async () => {
    vi.useFakeTimers()
    try {
      const { peer } = peerWith()
      const p = peer.request('slow', undefined, 50)
      vi.advanceTimersByTime(60)
      await expect(p).rejects.toThrow(/timed out/)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('resolveCliLaunch', () => {
  const mocked = vi.mocked(resolveExecutable)

  it('spawns a native executable directly', async () => {
    mocked.mockResolvedValueOnce({ file: 'C:\\bin\\codex.exe', prefixArgs: [] })
    await expect(resolveCliLaunch(undefined, 'codex')).resolves.toEqual({ file: 'C:\\bin\\codex.exe', prefixArgs: [], env: {} })
  })

  it('runs a JS entry behind an npm .cmd shim under Electron node', async () => {
    mocked.mockResolvedValueOnce({ file: 'cmd.exe', prefixArgs: ['/c', 'C:\\npm\\gemini.cmd'] })
    const shim = '"%dp0%\\node.exe"  "%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*'
    const launch = await resolveCliLaunch(undefined, 'gemini', () => shim, 'C:\\electron.exe')
    expect(launch.file).toBe('C:\\electron.exe')
    expect(launch.prefixArgs[0]).toMatch(/gemini-cli[\\/]dist[\\/]index\.js$/)
    expect(launch.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
  })

  it('refuses a shim it cannot unwrap rather than using a shell', async () => {
    mocked.mockResolvedValueOnce({ file: 'powershell.exe', prefixArgs: ['-File', 'C:\\x\\agent.ps1'] })
    await expect(resolveCliLaunch(undefined, 'agent')).rejects.toThrow(/without a shell/)
  })
})
