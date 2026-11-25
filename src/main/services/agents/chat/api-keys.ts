/**
 * Console API keys for agent profiles, the metered alternative to a profile's
 * own Claude Code login. When a profile has one, the chat view passes it to
 * Claude Code as ANTHROPIC_API_KEY, where it takes precedence over the login.
 *
 * Only Console keys (`sk-ant-api…`) are accepted. Subscription OAuth tokens
 * (`sk-ant-oat…`, from `claude setup-token`) are refused: storing one would mean
 * Orbital holding claude.ai credentials, which Anthropic's terms forbid. A
 * subscription works through Claude Code's own login instead.
 *
 * Keys are encrypted with Electron's safeStorage (the OS keystore) and kept in a
 * small JSON file in this workspace's userData, next to the rest of its state.
 * The key itself only ever leaves this module through getApiKey(), for building
 * a child env in main. The renderer sees set + last four characters, and
 * nothing here logs it.
 */
import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ApiKeyStatus } from '@shared/chat'
import { logger } from '../../logger'

/** The OS-keystore half, so tests can run without Electron. */
export interface KeyCrypto {
  available(): boolean
  encrypt(plain: string): Buffer
  decrypt(cipher: Buffer): string
}

/** The file half: whole-file read (null when absent) and atomic write. */
export interface KeyFile {
  read(): string | null
  write(text: string): void
}

interface StoredKeys {
  version: 1
  /** agentId → base64 of the safeStorage ciphertext */
  keys: Record<string, string>
}

const OAUTH_TOKEN = /^sk-ant-oat/i
// Console keys look like `sk-ant-api03-<base64url>`; the bounds only catch a
// paste of the wrong thing (a sentence, a whole .env line), not real variants.
const CONSOLE_KEY = /^sk-ant-api[A-Za-z0-9_-]{20,250}$/

/** Check a pasted key. Returns the cleaned key, or throws with text the user can act on. */
export function validateApiKey(raw: string): string {
  const key = raw.trim()
  if (OAUTH_TOKEN.test(key)) {
    throw new Error(
      "That's a Claude subscription token, not an API key. Orbital can't store subscription tokens. " +
        'To use your subscription, sign in with `claude` and `/login` in a terminal instead; ' +
        'for metered billing, create an API key at console.anthropic.com.'
    )
  }
  if (!key.startsWith('sk-ant-api')) {
    throw new Error("That doesn't look like an Anthropic API key. Console keys start with sk-ant-api.")
  }
  if (!CONSOLE_KEY.test(key)) {
    throw new Error('That API key has unexpected characters or length. Copy it again from console.anthropic.com.')
  }
  return key
}

export interface ApiKeyStore {
  get(agentId: string): string | null
  status(agentId: string): ApiKeyStatus
  set(agentId: string, key: string | null): ApiKeyStatus
}

export function createApiKeyStore(crypto: KeyCrypto, file: KeyFile): ApiKeyStore {
  const load = (): StoredKeys => {
    let text: string | null
    try {
      text = file.read()
    } catch (err) {
      logger.warn('api keys: could not read the key file', { error: String(err) })
      return { version: 1, keys: {} }
    }
    if (!text) return { version: 1, keys: {} }
    try {
      const raw = JSON.parse(text) as Partial<StoredKeys>
      const keys: Record<string, string> = {}
      if (raw && typeof raw.keys === 'object' && raw.keys) {
        for (const [id, value] of Object.entries(raw.keys)) if (typeof value === 'string') keys[id] = value
      }
      return { version: 1, keys }
    } catch {
      logger.warn('api keys: key file is not valid JSON; ignoring it')
      return { version: 1, keys: {} }
    }
  }

  const save = (data: StoredKeys): void => file.write(JSON.stringify(data, null, 2) + '\n')

  /** Decrypt one entry; an entry that no longer decrypts (new OS user, reset keystore) is dropped. */
  const decryptEntry = (data: StoredKeys, agentId: string): string | null => {
    const stored = data.keys[agentId]
    if (stored === undefined) return null
    try {
      const key = crypto.decrypt(Buffer.from(stored, 'base64'))
      if (key) return key
    } catch {
      // fall through to the drop
    }
    logger.warn('api keys: dropping a key that could not be decrypted', { agentId })
    delete data.keys[agentId]
    try {
      save(data)
    } catch (err) {
      logger.warn('api keys: could not rewrite the key file', { error: String(err) })
    }
    return null
  }

  const statusOf = (key: string | null): ApiKeyStatus => (key ? { set: true, last4: key.slice(-4) } : { set: false })

  return {
    get(agentId) {
      if (!crypto.available()) return null
      return decryptEntry(load(), agentId)
    },
    status(agentId) {
      if (!crypto.available()) return { set: false, unavailable: true }
      return statusOf(decryptEntry(load(), agentId))
    },
    set(agentId, raw) {
      const cleared = raw === null || raw.trim() === ''
      if (cleared) {
        const data = load()
        if (data.keys[agentId] !== undefined) {
          delete data.keys[agentId]
          save(data)
        }
        return crypto.available() ? { set: false } : { set: false, unavailable: true }
      }
      const key = validateApiKey(raw)
      if (!crypto.available()) {
        throw new Error("This system has no secure key storage available, so Orbital can't store API keys.")
      }
      const data = load()
      data.keys[agentId] = crypto.encrypt(key).toString('base64')
      save(data)
      return statusOf(key)
    }
  }
}

const electronCrypto: KeyCrypto = {
  available() {
    if (!safeStorage.isEncryptionAvailable()) return false
    // On Linux without a keyring safeStorage falls back to a hard-coded
    // password, which is obfuscation, not encryption: treat it as unavailable.
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false
    return true
  },
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (cipher) => safeStorage.decryptString(cipher)
}

/** A JSON file written temp + rename, so a crash never leaves half a file. */
export function jsonKeyFile(path: string): KeyFile {
  return {
    read() {
      try {
        return readFileSync(path, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
    write(text) {
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, path)
    }
  }
}

let store: ApiKeyStore | null = null

// userData is this workspace's profile dir (relocated by ORBITAL_USER_DATA), and
// agent profiles are per-workspace settings, so the keys live beside them.
const defaultStore = (): ApiKeyStore =>
  (store ??= createApiKeyStore(electronCrypto, jsonKeyFile(join(app.getPath('userData'), 'agent-api-keys.json'))))

/** Replace the store (tests). Pass null to go back to the Electron-backed one. */
export function setApiKeyStoreForTests(next: ApiKeyStore | null): void {
  store = next
}

/** The decrypted key for a profile, or null. Main process only; never log or send it. */
export function getApiKey(agentId: string): string | null {
  return defaultStore().get(agentId)
}

export function apiKeyStatus(agentId: string): ApiKeyStatus {
  return defaultStore().status(agentId)
}

/** Store (or with null / empty, clear) a profile's key. Throws a user-facing Error for bad input. */
export function setApiKey(agentId: string, key: string | null): ApiKeyStatus {
  return defaultStore().set(agentId, key)
}
