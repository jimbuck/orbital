import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { controlPipePath } from '@shared/types'
import { ControlChannel } from './control-channel'

let channel: ControlChannel | null = null

afterEach(() => {
  channel?.stop()
  channel = null
})

describe('ControlChannel', () => {
  it('aborts the signal of a request still running when its client goes away', async () => {
    let seen: AbortSignal | undefined
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    channel = new ControlChannel()
    // Held open until aborted, as `agent wait` is.
    await channel.start(
      (_req, signal) =>
        new Promise((resolve) => {
          seen = signal
          started()
          signal?.addEventListener('abort', () => resolve({ ok: true }))
        }),
      controlPipePath(`test${process.pid}${Date.now() % 100000}`)
    )
    const client = net.connect(channel.pipePath)
    await new Promise<void>((r) => client.once('connect', () => r()))
    client.write(JSON.stringify({ cmd: 'agent-wait', args: {} }) + '\n')
    await running
    expect(seen?.aborted).toBe(false)
    const aborted = new Promise<void>((r) => seen!.addEventListener('abort', () => r()))
    client.destroy()
    await aborted
    expect(seen?.aborted).toBe(true)
  })
})
