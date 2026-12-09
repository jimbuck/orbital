/**
 * Titles for conversations to resume, from Orbital's chat log or Claude's
 * transcript. Pure: no files, no tables.
 */
import type { TurnItem } from '@shared/chat'
import { transcriptToItems } from './transcript-history'

const TITLE_MAX = 90

/** A title from free text: its first non-blank line, kept short. */
export function titleFrom(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? ''
  const flat = line.replace(/\s+/g, ' ')
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1)}…` : flat
}

/** A slash command (`/clear`, `/compact keep the plan`): says nothing about what a session is for. */
export function isCommand(text: string): boolean {
  return /^\/[\w:.-]+(\s|$)/.test(text.trim())
}

/** How many opening prompts are kept for naming a session. */
export const NAMING_PROMPTS = 6

/** The prompts worth naming a session from: what was typed, less slash commands, the first few. */
export function namingPrompts(typed: string[]): string[] {
  return typed.filter((t) => !isCommand(t)).slice(0, NAMING_PROMPTS)
}

/** A title from what was typed: the first real prompt, else (only commands) the first thing typed. */
export function titleFromTyped(typed: string[]): string {
  return titleFrom(typed.find((t) => !isCommand(t)) ?? typed[0] ?? '')
}

/** What the person typed, in order: not agent updates or briefs from another agent. */
export function typedMessages(items: TurnItem[]): string[] {
  return items.flatMap((i) => (i.kind === 'user' && (!i.origin || i.origin === 'human') && i.text.trim() ? [i.text] : []))
}

export interface TranscriptMeta {
  title: string
  branch?: string
  /** The opening prompts, for naming it (see namingPrompts). */
  prompts: string[]
}

/**
 * A title for a Claude transcript, from its head and tail: a `/rename` title,
 * else its first prompt (a slash command only when there is nothing else),
 * else Claude's summary. Null when it holds no prompt
 * at all (a session opened and left), which is not worth listing.
 */
export function transcriptMeta(head: string, tail: string): TranscriptMeta | null {
  let custom: string | undefined
  let summary: string | undefined
  let branch: string | undefined
  for (const text of [head, tail]) {
    for (const line of text.split('\n')) {
      if (!line.includes('"custom-title"') && !line.includes('"summary"') && !line.includes('"gitBranch"')) continue
      let row: Record<string, unknown>
      try {
        row = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (row.type === 'custom-title' && typeof row.customTitle === 'string') custom = row.customTitle
      else if (row.type === 'summary' && typeof row.summary === 'string') summary ??= row.summary
      if (typeof row.gitBranch === 'string' && row.gitBranch) branch = row.gitBranch
    }
  }
  const typed = typedMessages(transcriptToItems(head))
  if (!typed.length && !custom) return null
  const prompts = namingPrompts(typed)
  const first = prompts.length ? titleFromTyped(typed) : ''
  const title = titleFrom(custom?.trim() || first || summary || titleFromTyped(typed))
  return title ? { title, prompts, ...(branch ? { branch } : {}) } : null
}
