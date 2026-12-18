/**
 * Names for Claude tabs, from what the human asked in them. A tab starts as
 * its profile's name ("Claude"); once its prompts say what the work is, a
 * short name for that work (2 to 4 words) is written to the tab's `autoTitle`.
 *
 * A prompt that does not yet say what the work is ("hi", "continue", "look at
 * this") gets the reply UNCLEAR, and the tab is asked about again with its
 * next prompt, up to NAMING_PROMPTS of them. A tab is named once: a name the
 * human gave it (`title`, from Rename) always wins and stops the naming, and a
 * name already given is never changed under the human.
 *
 * Prompts come from the chat view (each human message) and from the terminal
 * view (the UserPromptSubmit hook), so both name the same way.
 */
import { logger } from '../../logger'
import { isCommand, NAMING_PROMPTS } from './session-titles'
import { cleanTitle } from './session-names'

export const TAB_NAMING_MODEL = 'haiku'
/** Characters of each prompt, and of all of them, sent to be named from. */
const PROMPT_CHARS = 600
const TOTAL_CHARS = 3000
const TAB_TITLE_MAX = 40
export const UNCLEAR = 'UNCLEAR'

export const TAB_NAMING_SYSTEM =
  "You name a coding agent's chat tab from the developer's messages to it. The tab is narrow, so keep it short. " +
  'Reply with the name only: 2 to 4 words, sentence case, no quotes, no trailing period, no preamble. ' +
  'Name the specific task (the feature, bug, file or question), not that it is a chat, a task or a session. ' +
  `If the messages do not yet say what the work is (a greeting, "continue", "help me with something", a bare reference with no subject), reply exactly ${UNCLEAR}.`

/** What the tab namer needs from the app, swapped out in tests. */
export interface TabNamerDeps {
  /**
   * The tab as it stands now, or null when it is gone or should not be named
   * (not a Claude agent tab, an embedded one). `agentId` is the Claude profile
   * the call runs under.
   */
  tab(tabId: string): { agentId: string; title?: string; autoTitle?: string } | null
  /** The reply to one naming call. */
  call(agentId: string, system: string, prompt: string): Promise<string>
  /** Write the name to the tab and tell the renderer. */
  setAutoTitle(tabId: string, title: string): void
}

interface TabNaming {
  /** Prompts seen in the terminal view (the chat view passes its whole list each time). */
  typed: string[]
  /** How many prompts the last call was made with: not asked again until there are more. */
  askedWith: number
  pending: boolean
  /** Failed this run: not asked again until the app restarts. */
  failed: boolean
}

let deps: TabNamerDeps | null = null
const state = new Map<string, TabNaming>()

/** Wire the namer to the app (sessions.ts does this at load). */
export function setTabNamerDeps(next: TabNamerDeps | null): void {
  deps = next
  state.clear()
}

function entry(tabId: string): TabNaming {
  let e = state.get(tabId)
  if (!e) {
    e = { typed: [], askedWith: 0, pending: false, failed: false }
    state.set(tabId, e)
  }
  return e
}

/** What the model is asked: the prompts, each cut short, numbered. */
export function tabNamingPrompt(prompts: string[]): string {
  let budget = TOTAL_CHARS
  const parts: string[] = []
  for (const [i, p] of prompts.entries()) {
    if (budget <= 0) break
    const text = p.trim().slice(0, Math.min(PROMPT_CHARS, budget))
    budget -= text.length
    parts.push(`${i + 1}. ${text}${text.length < p.trim().length ? '…' : ''}`)
  }
  return `The developer's messages in the chat so far:\n\n${parts.join('\n\n')}\n\nTab name:`
}

/** The model's reply as a tab name, or null for UNCLEAR or nothing usable. */
export function tabNameFrom(reply: string): string | null {
  const title = cleanTitle(reply.replace(/^tab name\s*:\s*/i, ''))
  if (!title || title.replace(/[^a-z]/gi, '').toUpperCase() === UNCLEAR) return null
  return title.length > TAB_TITLE_MAX ? `${title.slice(0, TAB_TITLE_MAX - 1)}…` : title
}

/**
 * The human's prompts in a chat-view tab so far (every one, in order). Asks
 * for a name when the tab has none and there is a prompt it was not yet
 * asked with.
 */
export function noteTabPrompts(tabId: string, typed: string[]): void {
  if (!deps) return
  const tab = deps.tab(tabId)
  if (!tab || tab.title?.trim() || tab.autoTitle) return
  const prompts = typed.filter((t) => t.trim() && !isCommand(t)).slice(0, NAMING_PROMPTS)
  const e = entry(tabId)
  if (e.pending || e.failed || prompts.length <= e.askedWith) return
  e.pending = true
  e.askedWith = prompts.length
  void name(tabId, tab.agentId, prompts).finally(() => {
    e.pending = false
  })
}

/** One prompt a terminal-view tab's human sent (from the UserPromptSubmit hook). */
export function noteTabPrompt(tabId: string, prompt: unknown): void {
  if (typeof prompt !== 'string' || !prompt.trim()) return
  const e = entry(tabId)
  if (e.typed.length < NAMING_PROMPTS * 2) e.typed.push(prompt)
  noteTabPrompts(tabId, e.typed)
}

/** The tab closed: drop what was kept for it. */
export function forgetTabNaming(tabId: string): void {
  state.delete(tabId)
}

async function name(tabId: string, agentId: string, prompts: string[]): Promise<void> {
  if (!deps) return
  let title: string | null
  try {
    title = tabNameFrom(await deps.call(agentId, TAB_NAMING_SYSTEM, tabNamingPrompt(prompts)))
  } catch (err) {
    entry(tabId).failed = true
    logger.warn('could not name tab', { tab: tabId, error: err instanceof Error ? err.message : String(err) })
    return
  }
  if (!title) return
  // Renamed by hand (or named another way) while the call ran: that name stays.
  const now = deps.tab(tabId)
  if (!now || now.title?.trim() || now.autoTitle) return
  deps.setAutoTitle(tabId, title)
}
