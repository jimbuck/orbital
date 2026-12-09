/**
 * Names for conversations in the Resume Session list, written by Claude
 * Sonnet from the session's opening prompts. A session's first typed message
 * is often a slash command (`/clear` starts a new session), so the title the
 * transcript gives is often no title at all.
 *
 * Names are asked for in the background as the list is shown, one or two at
 * a time, and kept in `session-names.json` under the app's data folder, keyed
 * by the agent's session id (or the closed chat's id), so each session is
 * named once. A session named from only a prompt or two is named again once
 * it has twice as many. Each name that lands is reported (onSessionNamed) so
 * an open list can update in place.
 */
import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { logger } from '../../logger'
import { NAMING_PROMPTS } from './session-titles'
import { isolatedClaudeCall } from './setup'

export const NAMING_MODEL = 'sonnet'
const CONCURRENCY = 2
/** Characters of each prompt, and of all of them, sent to be named from. */
const PROMPT_CHARS = 700
const TOTAL_CHARS = 4000
const TITLE_MAX = 80

export const NAMING_SYSTEM =
  'You name coding sessions for a list a developer picks from. Reply with the title only: 3 to 7 words, sentence case, ' +
  'no quotes, no trailing period, no preamble. Say what the work is about, concretely (the feature, bug or file), not that it is a session.'

interface Named {
  title: string
  /** How many prompts it was named from. */
  prompts: number
}

export interface NameRequest {
  /** What the name is kept under: the agent's session id, or `closed:<id>`. */
  id: string
  /** The Resume list entry it is for, reported with the name. */
  key: string
  /** The Claude profile the call runs (and is billed) under. */
  agentId: string
  /** The opening prompts, slash commands left out (see namingPrompts). */
  prompts: string[]
}

export interface NamerDeps {
  /** The reply to one naming call. */
  call(agentId: string, system: string, prompt: string): Promise<string>
  load(): Record<string, Named>
  save(names: Record<string, Named>): void
}

function storePath(): string {
  return join(app.getPath('userData'), 'session-names.json')
}

const electronDeps: NamerDeps = {
  call: (agentId, system, prompt) => isolatedClaudeCall(agentId, { model: NAMING_MODEL, system, prompt }),
  load: () => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(storePath(), 'utf8'))
      return typeof parsed === 'object' && parsed && !Array.isArray(parsed) ? (parsed as Record<string, Named>) : {}
    } catch {
      return {}
    }
  },
  save: (names) => {
    const path = storePath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(`${path}.tmp`, JSON.stringify(names))
    renameSync(`${path}.tmp`, path)
  }
}

let deps: NamerDeps = electronDeps
let names: Record<string, Named> | null = null
const queue: NameRequest[] = []
const pending = new Set<string>()
/** Failed this run: not asked again until the app restarts. */
const failed = new Set<string>()
let running = 0
const listeners = new Set<(e: { key: string; title: string }) => void>()

function all(): Record<string, Named> {
  names ??= deps.load()
  return names
}

/** The name Sonnet gave this session, if it has one. */
export function sessionName(id: string): string | undefined {
  const named = all()[id]
  return typeof named?.title === 'string' && named.title ? named.title : undefined
}

/** Whether a session should be (re)named now. */
function wanted(req: NameRequest): boolean {
  if (!req.prompts.length || pending.has(req.id) || failed.has(req.id)) return false
  const named = all()[req.id]
  if (!named) return true
  return named.prompts < NAMING_PROMPTS && req.prompts.length >= named.prompts * 2
}

/** Ask for a name in the background, unless it has one it will keep. */
export function requestSessionName(req: NameRequest): void {
  if (!wanted(req)) return
  pending.add(req.id)
  queue.push(req)
  pump()
}

export function onSessionNamed(cb: (e: { key: string; title: string }) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** What the model is asked: the prompts, each cut short, numbered. */
export function namingPrompt(prompts: string[]): string {
  let budget = TOTAL_CHARS
  const parts: string[] = []
  for (const [i, p] of prompts.entries()) {
    if (budget <= 0) break
    const text = p.trim().slice(0, Math.min(PROMPT_CHARS, budget))
    budget -= text.length
    parts.push(`${i + 1}. ${text}${text.length < p.trim().length ? '…' : ''}`)
  }
  return `The developer's opening messages in the session:\n\n${parts.join('\n\n')}\n\nTitle:`
}

/** The model's reply as a title: its first line, without quotes, labels or a closing period. Null if nothing is left. */
export function cleanTitle(reply: string): string | null {
  const line = reply
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
  if (!line) return null
  const title = line
    .replace(/^(title|session)\s*:\s*/i, '')
    .replace(/^["'`*“‘]+|["'`*”’]+$/g, '')
    .replace(/\.$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!title) return null
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
}

function pump(): void {
  while (running < CONCURRENCY && queue.length) {
    const req = queue.shift()!
    running++
    void name(req).finally(() => {
      running--
      pending.delete(req.id)
      pump()
    })
  }
}

async function name(req: NameRequest): Promise<void> {
  let title: string | null
  try {
    title = cleanTitle(await deps.call(req.agentId, NAMING_SYSTEM, namingPrompt(req.prompts)))
  } catch (err) {
    failed.add(req.id)
    logger.warn('could not name session', { session: req.id, error: err instanceof Error ? err.message : String(err) })
    return
  }
  if (!title) return
  all()[req.id] = { title, prompts: req.prompts.length }
  try {
    deps.save(all())
  } catch (err) {
    logger.warn('could not save session names', { error: String(err) })
  }
  for (const cb of listeners) {
    try {
      cb({ key: req.key, title })
    } catch (err) {
      logger.error('a session-name listener threw', { error: String(err) })
    }
  }
}

/** Swap the model call and store for tests; null restores them and clears the state. */
export function setNamerDepsForTests(next: Partial<NamerDeps> | null): void {
  deps = next ? { ...electronDeps, ...next } : electronDeps
  names = null
  queue.length = 0
  pending.clear()
  failed.clear()
  running = 0
}
