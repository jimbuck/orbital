import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import type { AgentConfig } from '@shared/types'

/** The Claude profile dir under test; swapped per test to a fresh temp dir. */
let configDir = ''

vi.mock('electron', () => ({ app: { getVersion: () => '9.9.9' } }))
vi.mock('./profiles', () => ({
  defaultProfileDir: () => configDir,
  agentProfileDir: (a: AgentConfig) => a.configDir ?? configDir
}))

import { install, remove, skillMarkdown, skillPath, status } from './claude-skill'
import { LOOP_STOP_PREFIX } from './chat/loops'
import { loopStopPrompt } from './chat/session-service'

/** The profile under test. */
let agent: AgentConfig

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'orbital-skill-'))
  agent = { id: 'claude', name: 'Claude', provider: 'claude', configDir }
})
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true })
})

/** Split the SKILL.md into its YAML frontmatter and body. */
function frontmatter(md: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(md)
  expect(match, 'SKILL.md must open with a YAML frontmatter block').not.toBeNull()
  return parse(match![1]) as Record<string, unknown>
}

describe('the generated SKILL.md', () => {
  it('has frontmatter Claude Code can parse, with only fields it accepts', () => {
    const fm = frontmatter(skillMarkdown())
    expect(fm.name).toBe('orbital')
    expect(String(fm.description)).toMatch(/orbital/i)
    // Every key must be in the allowed set — an unexpected key is a hard load error.
    const allowed = ['name', 'description', 'allowed-tools', 'metadata', 'license', 'compatibility']
    expect(Object.keys(fm).filter((k) => !allowed.includes(k))).toEqual([])
  })

  it('pre-approves only the read-only and reporting commands', () => {
    const tools = frontmatter(skillMarkdown())['allowed-tools'] as string[]
    expect(tools).toContain('Bash(orbital status *)')
    // Creating worktrees/tabs and archiving tasks should still prompt.
    expect(tools.some((t) => /worktree new|tab new|task (delete|archive|unarchive)/.test(t))).toBe(false)
    // Reading the rail's folders is free; rearranging them is the human's call.
    expect(tools).toContain('Bash(orbital folder list *)')
    expect(tools.some((t) => /folder (add|move|rename|remove|\*)/.test(t))).toBe(false)
  })
})

describe('install / remove', () => {
  it('writes the skill where Claude looks for a personal skill, and reports it installed', () => {
    expect(status(agent)).toMatchObject({ installed: false, foreign: false })
    const result = install(agent)
    expect(result.installed).toBe(true)
    expect(skillPath(agent)).toBe(join(configDir, 'skills', 'orbital', 'SKILL.md'))
    expect(readFileSync(skillPath(agent), 'utf8')).toBe(skillMarkdown())
  })

  it('is idempotent, and remove takes the whole skill directory with it', () => {
    install(agent)
    install(agent)
    expect(status(agent).installed).toBe(true)
    remove(agent)
    expect(status(agent).installed).toBe(false)
    expect(existsSync(dirname(skillPath(agent)))).toBe(false)
  })

  it('leaves supporting files in the skill directory alone when removing', () => {
    install(agent)
    // A skill directory can hold scripts/references someone added alongside it;
    // uninstalling Orbital's SKILL.md must not take those with it.
    const extra = join(dirname(skillPath(agent)), 'notes.md')
    writeFileSync(extra, 'mine', 'utf8')

    remove(agent)
    expect(existsSync(skillPath(agent))).toBe(false)
    expect(readFileSync(extra, 'utf8')).toBe('mine')
  })

  it('installs into the profile it is given, leaving a sibling profile alone', () => {
    const other: AgentConfig = {
      id: 'claude-2',
      name: 'Claude (personal)',
      provider: 'claude',
      configDir: mkdtempSync(join(tmpdir(), 'orbital-skill-2-'))
    }
    install(agent)

    expect(status(agent).installed).toBe(true)
    expect(status(other).installed).toBe(false)
    expect(existsSync(skillPath(other))).toBe(false)

    rmSync(other.configDir!, { recursive: true, force: true })
  })

  it('refuses to overwrite a SKILL.md it did not write, and leaves it alone', () => {
    mkdirSync(dirname(skillPath(agent)), { recursive: true })
    writeFileSync(skillPath(agent), '---\nname: orbital\n---\nmine, not yours\n', 'utf8')

    expect(status(agent)).toMatchObject({ installed: false, foreign: true })
    expect(() => install(agent)).toThrow(/not written by Orbital/)
    // Both the failed install and a remove must leave the user's file untouched.
    remove(agent)
    expect(readFileSync(skillPath(agent), 'utf8')).toContain('mine, not yours')
  })
})

describe('staying current', () => {
  it('reports an older Orbital\'s copy as outdated, and updating rewrites it', () => {
    install(agent)
    expect(status(agent).outdated).toBe(false)

    // What an app update leaves behind: our own file, our own marker, someone
    // else's text.
    const file = skillPath(agent)
    writeFileSync(file, skillMarkdown().replace('# The `orbital` CLI', '# An older skill'), 'utf8')
    expect(status(agent)).toMatchObject({ installed: true, outdated: true, foreign: false })

    // Update is the same write as install — no remove-then-reinstall, and no
    // window in which the agent has no skill at all.
    install(agent)
    expect(status(agent).outdated).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(skillMarkdown())
  })

  it('is not outdated when it is not installed at all', () => {
    expect(status(agent)).toMatchObject({ installed: false, outdated: false })
  })

  it('does not call someone else\'s skill outdated', () => {
    // Foreign is a different answer with a different remedy: Orbital will not
    // touch that file, so offering to update it would be a lie.
    const file = skillPath(agent)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '---\nname: orbital\n---\nmine\n', 'utf8')
    expect(status(agent)).toMatchObject({ installed: false, foreign: true, outdated: false })
  })
})

describe('what it tells an agent about folders', () => {
  it('documents every folder command, and that folders change nothing on disk', () => {
    const md = skillMarkdown()
    for (const verb of ['list', 'add', 'move', 'rename', 'remove']) expect(md).toContain(`orbital folder ${verb}`)
    expect(md).toMatch(/nothing moves on disk/)
    expect(md).toMatch(/rearrange them only when asked/)
  })
})

describe("what it tells an agent about Orbital's chat view", () => {
  it('covers files anywhere, artifacts, wizards and loops, and quotes the Stop message as Orbital sends it', () => {
    const md = skillMarkdown()
    expect(md).toContain('orbital tab new file C:/Users/me/notes/plan.md')
    for (const tool of ['show_artifact', 'open_file', 'open_wizard', 'wizard_status', 'CronCreate', 'ScheduleWakeup']) expect(md).toContain(tool)
    expect(md).toContain(`\`${LOOP_STOP_PREFIX}\``)
    const stop = loopStopPrompt({ id: 'c1', kind: 'cron', prompt: 'p', label: 'Every minute', recurring: true, createdAt: 0, state: 'active', runs: [], runCount: 0 })
    expect(stop.startsWith(LOOP_STOP_PREFIX)).toBe(true)
  })
})

describe('what it tells an agent about tasks', () => {
  it('says to move a task to in-progress when work starts on it', () => {
    // The board is how the human sees what is underway; a task left in `todo`
    // while an agent works on it reads as unclaimed.
    const md = skillMarkdown()
    expect(md).toContain('orbital task update 12 --status in-progress')
    expect(md).toMatch(/in-progress.*when you pick it up/s)
  })
})
