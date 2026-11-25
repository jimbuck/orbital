import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }))
vi.mock('../../logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { logger } from '../../logger'
import { createApiKeyStore, jsonKeyFile, validateApiKey, type KeyCrypto, type KeyFile } from './api-keys'

const KEY = 'sk-ant-api03-' + 'a'.repeat(80) + 'AbC9'

/** Reversible stand-in for safeStorage: the "ciphertext" is the key reversed. */
function fakeCrypto(available = true): KeyCrypto & { broken: boolean } {
  const c = {
    broken: false,
    available: () => available,
    encrypt: (plain: string) => Buffer.from([...plain].reverse().join(''), 'utf8'),
    decrypt: (cipher: Buffer) => {
      if (c.broken) throw new Error('Error while decrypting the ciphertext')
      return [...cipher.toString('utf8')].reverse().join('')
    }
  }
  return c
}

function memFile(initial: string | null = null): KeyFile & { text: string | null } {
  const f = {
    text: initial,
    read: () => f.text,
    write: (t: string) => {
      f.text = t
    }
  }
  return f
}

describe('validateApiKey', () => {
  it('accepts a Console key and trims it', () => {
    expect(validateApiKey(`  ${KEY}\n`)).toBe(KEY)
  })

  it('rejects a subscription OAuth token and says why', () => {
    expect(() => validateApiKey('sk-ant-oat01-' + 'x'.repeat(80))).toThrow(/subscription token.*can't store.*\/login/s)
  })

  it('rejects anything that is not a Console key', () => {
    expect(() => validateApiKey('hello')).toThrow(/start with sk-ant-api/)
    expect(() => validateApiKey('sk-ant-api03-short')).toThrow(/unexpected characters or length/)
    expect(() => validateApiKey(`${KEY} extra`)).toThrow(/unexpected characters/)
    expect(() => validateApiKey(`sk-ant-api03-${'a'.repeat(300)}`)).toThrow(/length/)
  })
})

describe('createApiKeyStore', () => {
  it('stores encrypted, reports last4 only, and returns the key from get', () => {
    const file = memFile()
    const store = createApiKeyStore(fakeCrypto(), file)
    expect(store.status('claude')).toEqual({ set: false })
    expect(store.set('claude', KEY)).toEqual({ set: true, last4: 'AbC9' })
    expect(file.text).not.toContain(KEY)
    expect(store.status('claude')).toEqual({ set: true, last4: 'AbC9' })
    expect(store.get('claude')).toBe(KEY)
    expect(store.get('claude-2')).toBeNull()
  })

  it('clears with null or an empty string', () => {
    const store = createApiKeyStore(fakeCrypto(), memFile())
    store.set('claude', KEY)
    expect(store.set('claude', null)).toEqual({ set: false })
    expect(store.get('claude')).toBeNull()
    store.set('claude', KEY)
    expect(store.set('claude', '   ')).toEqual({ set: false })
  })

  it('keeps profiles separate', () => {
    const store = createApiKeyStore(fakeCrypto(), memFile())
    store.set('claude', KEY)
    store.set('claude-2', KEY.slice(0, -4) + 'zzzz')
    store.set('claude', null)
    expect(store.status('claude-2')).toEqual({ set: true, last4: 'zzzz' })
  })

  it('refuses to store without secure storage, and says so in status', () => {
    const file = memFile()
    const store = createApiKeyStore(fakeCrypto(false), file)
    expect(store.status('claude')).toEqual({ set: false, unavailable: true })
    expect(() => store.set('claude', KEY)).toThrow(/no secure key storage/)
    expect(file.text).toBeNull()
    expect(store.get('claude')).toBeNull()
  })

  it('validates before checking storage, so a pasted token is always explained', () => {
    const store = createApiKeyStore(fakeCrypto(false), memFile())
    expect(() => store.set('claude', 'sk-ant-oat01-' + 'x'.repeat(80))).toThrow(/subscription token/)
  })

  it('drops an entry that no longer decrypts instead of throwing', () => {
    const crypto = fakeCrypto()
    const file = memFile()
    const store = createApiKeyStore(crypto, file)
    store.set('claude', KEY)
    crypto.broken = true
    expect(store.status('claude')).toEqual({ set: false })
    expect(JSON.parse(file.text ?? '{}').keys).toEqual({})
    crypto.broken = false
    expect(store.get('claude')).toBeNull()
  })

  it('survives a corrupt file', () => {
    const store = createApiKeyStore(fakeCrypto(), memFile('{not json'))
    expect(store.status('claude')).toEqual({ set: false })
    expect(store.set('claude', KEY).set).toBe(true)
  })

  it('never logs the key', () => {
    const crypto = fakeCrypto()
    const store = createApiKeyStore(crypto, memFile())
    store.set('claude', KEY)
    crypto.broken = true
    store.get('claude')
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls)
    expect(logged).not.toContain(KEY)
    expect(logged).not.toContain('AbC9')
  })
})

describe('jsonKeyFile', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('reads null when absent and writes through a temp file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orbital-keys-'))
    dirs.push(dir)
    const path = join(dir, 'nested', 'agent-api-keys.json')
    const file = jsonKeyFile(path)
    expect(file.read()).toBeNull()
    file.write('{"version":1,"keys":{}}\n')
    expect(readFileSync(path, 'utf8')).toBe('{"version":1,"keys":{}}\n')
    expect(file.read()).toBe('{"version":1,"keys":{}}\n')
  })
})
