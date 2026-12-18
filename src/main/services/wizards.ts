/**
 * Wizards (shared/wizard.ts): their definitions and progress, one JSON file
 * each under the app's data folder, and the writes a completed step makes.
 *
 * What a step can write, and nothing else:
 *  - its fields into the wizard's env file, an upsert by key inside the
 *    Worktree (never outside it), created owner-only;
 *  - GitHub Actions secrets and variables, through `gh` run in the Worktree,
 *    so they land on the repo its remote names.
 *
 * Every write happens because the human completed a step that lists it, never
 * because the agent asked. A secret value passes through here and is gone: the
 * file records only that it was set, and when.
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { app } from 'electron'
import { tables } from '../runtime'
import type {
  Wizard,
  WizardDefinition,
  WizardField,
  WizardState,
  WizardStatePatch,
  WizardStep,
  WizardView,
  WizardWrite
} from '@shared/wizard'

export const MAX_STEPS = 60
export const MAX_FIELDS_PER_STEP = 20
const MAX_DEFINITION_BYTES = 256 * 1024
const MAX_VALUE_LENGTH = 16 * 1024
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** Run `gh` with these arguments in `cwd`, `input` on stdin. Resolves with stdout or rejects with a readable error. */
export type RunGh = (args: string[], cwd: string, input?: string) => Promise<string>

export interface WizardDeps {
  /** Where wizard files live. */
  dir: string
  /** The Worktree's checkout path, or undefined when it no longer exists. */
  worktreePath(worktreeId: string): string | undefined
  runGh: RunGh
  /** Whether git ignores `relPath` in `cwd` (so an env file of secrets stays out of commits). */
  isIgnored?(cwd: string, relPath: string): Promise<boolean>
  now?: () => number
}

/* ---- Validation -------------------------------------------------------------- */

function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/** Check (and lightly normalise) a definition the agent sent. */
export function validateDefinition(input: WizardDefinition): Result<WizardDefinition> {
  const def = input
  if (!def || typeof def !== 'object') return { ok: false, error: 'A wizard needs a title and steps.' }
  if (JSON.stringify(def).length > MAX_DEFINITION_BYTES) return { ok: false, error: 'The wizard is too large.' }
  const title = String(def.title ?? '').trim()
  if (!title) return { ok: false, error: 'A wizard needs a title.' }
  if (!Array.isArray(def.steps) || def.steps.length === 0) return { ok: false, error: 'A wizard needs at least one step.' }
  if (def.steps.length > MAX_STEPS) return { ok: false, error: `A wizard has at most ${MAX_STEPS} steps.` }
  const envFile = (def.envFile ?? '.env').trim() || '.env'
  if (isAbsolute(envFile) || envFile.split(/[\\/]/).includes('..')) {
    return { ok: false, error: `envFile must be a path inside the worktree, e.g. ".env" (got "${envFile}").` }
  }
  const ids = new Set<string>()
  const names = new Map<string, boolean>()
  for (const [i, step] of def.steps.entries()) {
    const where = `Step ${i + 1}`
    if (!step || typeof step !== 'object') return { ok: false, error: `${where} is not an object.` }
    if (!STEP_ID.test(String(step.id ?? ''))) {
      return { ok: false, error: `${where} needs an id of letters, digits, "-", "_" or "." (got "${step.id}").` }
    }
    if (ids.has(step.id)) return { ok: false, error: `Two steps have the id "${step.id}".` }
    ids.add(step.id)
    if (!String(step.title ?? '').trim()) return { ok: false, error: `${where} needs a title.` }
    for (const link of step.links ?? []) {
      if (!isWebUrl(link?.url)) return { ok: false, error: `${where}: links must be http(s) URLs (got "${link?.url}").` }
    }
    const fields = step.fields ?? []
    if (fields.length > MAX_FIELDS_PER_STEP) return { ok: false, error: `${where} has more than ${MAX_FIELDS_PER_STEP} fields.` }
    for (const f of fields) {
      if (!NAME.test(String(f?.name ?? ''))) {
        return { ok: false, error: `${where}: field names are variable names like STRIPE_SECRET_KEY (got "${f?.name}").` }
      }
      if (!String(f.label ?? '').trim()) return { ok: false, error: `${where}: field ${f.name} needs a label.` }
      const secret = !!f.secret
      if (names.has(f.name) && names.get(f.name) !== secret) {
        return { ok: false, error: `${f.name} is secret in one step and not in another.` }
      }
      names.set(f.name, secret)
      if (f.githubVariable && secret) return { ok: false, error: `${f.name} is secret, so it can be a GitHub secret but not a variable.` }
      if (f.pattern !== undefined) {
        try {
          new RegExp(f.pattern)
        } catch {
          return { ok: false, error: `${where}: the pattern for ${f.name} is not a valid regular expression.` }
        }
      }
    }
  }
  return { ok: true, value: { ...def, title, envFile } }
}

/* ---- The env file -------------------------------------------------------------- */

/** `.env` text to a map: KEY=value lines, `export` and surrounding quotes allowed. Last one wins. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2].trim()
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') value = value.replace(/\\n/g, '\n')
    } else {
      // An unquoted value ends at a comment.
      value = value.replace(/\s+#.*$/, '')
    }
    out[m[1]] = value
  }
  return out
}

/**
 * A value as one line of a .env file that dotenv and the shell both read back
 * unchanged: bare when it is plain, single-quoted when it has no single quote
 * or newline, double-quoted when it has no double quote. Anything else can't
 * be written safely and gets null.
 */
export function quoteEnvValue(value: string): string | null {
  if (/^[A-Za-z0-9_./:@+,=-]*$/.test(value)) return value
  if (!value.includes("'") && !/[\r\n]/.test(value)) return `'${value}'`
  if (!value.includes('"') && !value.includes('\\') && !value.includes('$') && !value.includes('`')) {
    return `"${value.replace(/\r?\n/g, '\\n')}"`
  }
  return null
}

/** Replace KEY's line (every one of them) or append it, leaving every other line as it was. */
export function upsertEnv(text: string, key: string, line: string): string {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/)
  let placed = false
  const out: string[] = []
  for (const l of lines) {
    if (!pattern.test(l)) out.push(l)
    else if (!placed) {
      out.push(line)
      placed = true
    }
  }
  if (!placed) out.push(line)
  return out.join('\n') + '\n'
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/* ---- The service ----------------------------------------------------------------- */

export interface WizardService {
  create(def: WizardDefinition, worktreeId: string, chatTabId?: string): Result<Wizard>
  /** Swap in a revised definition; progress on steps that kept their id is kept. */
  revise(id: string, def: WizardDefinition): Result<Wizard>
  get(id: string): Wizard | null
  /** Remember (or forget, with undefined) the session of the wizard's own chat. */
  setAssistSession(id: string, sessionId: string | undefined): void
  /** Every wizard of a Worktree, newest first. */
  list(worktreeId: string): Wizard[]
  view(id: string): Promise<WizardView>
  patch(id: string, patch: WizardStatePatch): Promise<WizardView>
  /** Complete a step with what the human entered: validates, writes, moves on. */
  complete(id: string, stepId: string, inputs: Record<string, string>): Promise<WizardView>
  skip(id: string, stepId: string): Promise<WizardView>
  /** A plain-text account of where the wizard stands, for its agent. No secret values. */
  status(id: string): string
  /** Called with the id whenever a wizard changes. */
  onChange(fn: (id: string) => void): () => void
}

const newId = (): string => `wiz-${randomBytes(6).toString('hex')}`

/**
 * A secret left blank that needs no new value: it was set before, every
 * destination it has took it, and the env file (if it goes there) still has it.
 * Saving the step again then writes nothing for it, instead of making the human
 * paste a secret that only GitHub holds.
 */
function alreadyWritten(w: Wizard, f: WizardField, env: Record<string, string>): boolean {
  if (!f.secret || !w.state.secretsSet[f.name]) return false
  if (f.env && !(f.name in env)) return false
  const kinds = [f.env && 'env', f.githubSecret && 'github-secret'].filter(Boolean) as WizardWrite['kind'][]
  return kinds.length > 0 && kinds.every((k) => w.state.writes[`${k}:${f.name}`]?.ok)
}

function freshState(now: number): WizardState {
  return { current: -1, steps: {}, values: {}, secretsSet: {}, writes: {}, updatedAt: now }
}

function fieldsOf(def: WizardDefinition): Map<string, WizardField> {
  const map = new Map<string, WizardField>()
  for (const step of def.steps) for (const f of step.fields ?? []) if (!map.has(f.name)) map.set(f.name, f)
  return map
}

export function createWizardService(deps: WizardDeps): WizardService {
  const now = deps.now ?? Date.now
  const cache = new Map<string, Wizard>()
  const listeners = new Set<(id: string) => void>()
  /** One change at a time per wizard: a completion's writes finish before the next patch lands. */
  const chains = new Map<string, Promise<unknown>>()

  const fileOf = (id: string): string => join(deps.dir, `${id}.json`)

  function save(w: Wizard): void {
    w.state.updatedAt = now()
    mkdirSync(deps.dir, { recursive: true })
    const file = fileOf(w.id)
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(w, null, 2), 'utf8')
    renameSync(tmp, file)
    cache.set(w.id, w)
    for (const fn of listeners) fn(w.id)
  }

  function load(id: string): Wizard | null {
    if (!/^wiz-[a-f0-9]{12}$/.test(id)) return null
    const hit = cache.get(id)
    if (hit) return hit
    try {
      const w = JSON.parse(readFileSync(fileOf(id), 'utf8')) as Wizard
      cache.set(id, w)
      return w
    } catch {
      return null
    }
  }

  function must(id: string): Wizard {
    const w = load(id)
    if (!w) throw new Error('That wizard no longer exists.')
    return w
  }

  function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (chains.get(id) ?? Promise.resolve()).then(fn, fn)
    chains.set(id, run.catch(() => undefined))
    return run
  }

  function envPaths(w: Wizard): { root: string; file: string; rel: string } {
    const root = deps.worktreePath(w.worktreeId)
    if (!root) throw new Error("The wizard's worktree no longer exists.")
    const rel = w.definition.envFile ?? '.env'
    const file = resolve(root, rel)
    if (!inside(resolve(root), file)) throw new Error(`${rel} is outside the worktree.`)
    return { root, file, rel }
  }

  function readEnv(file: string): string {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      return ''
    }
  }

  /** The view, read now: call it from inside `serial` (the public `view` queues behind any change in flight). */
  async function viewNow(id: string): Promise<WizardView> {
    const w = must(id)
    const fields = fieldsOf(w.definition)
    const envValues: Record<string, string | null> = {}
    let envFile = w.definition.envFile ?? '.env'
    let envIgnored: boolean | undefined
    try {
      const { root, file, rel } = envPaths(w)
      envFile = rel
      const parsed = parseEnv(readEnv(file))
      for (const [name, f] of fields) {
        if (name in parsed) envValues[name] = f.secret ? null : parsed[name]
      }
      if (deps.isIgnored && [...fields.values()].some((f) => f.env)) envIgnored = await deps.isIgnored(root, rel).catch(() => undefined)
    } catch {
      // A missing worktree shows as no env values; completing a step says why.
    }
    return { ...w, envFile, envValues, ...(envIgnored === undefined ? {} : { envIgnored }) }
  }

  function stepAt(w: Wizard, stepId: string): WizardStep {
    const step = w.definition.steps.find((s) => s.id === stepId)
    if (!step) throw new Error(`The wizard has no step "${stepId}".`)
    return step
  }

  /** The step after `index` still to do, else the summary. */
  function nextOpen(w: Wizard, index: number): number {
    const steps = w.definition.steps
    for (let i = index + 1; i < steps.length; i++) {
      const s = w.state.steps[steps[i].id]
      if (!s?.doneAt && !s?.skipped) return i
    }
    for (let i = 0; i <= index && i < steps.length; i++) {
      const s = w.state.steps[steps[i].id]
      if (!s?.doneAt && !s?.skipped) return i
    }
    return steps.length
  }

  function settle(w: Wizard): void {
    const all = w.definition.steps.every((s) => w.state.steps[s.id]?.doneAt || w.state.steps[s.id]?.skipped)
    if (all) w.state.finishedAt ??= now()
    else delete w.state.finishedAt
  }

  async function write(w: Wizard, kind: WizardWrite['kind'], name: string, value: string): Promise<WizardWrite> {
    const at = now()
    try {
      if (kind === 'env') {
        const { file } = envPaths(w)
        const quoted = quoteEnvValue(value)
        if (quoted === null) throw new Error(`The value has quotes and other characters a .env file can't hold safely. Add ${name} by hand.`)
        const existed = existsSync(file)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, upsertEnv(readEnv(file), name, `${name}=${quoted}`), { encoding: 'utf8', mode: 0o600 })
        if (!existed) {
          try {
            chmodSync(file, 0o600)
          } catch {}
        }
      } else {
        const root = deps.worktreePath(w.worktreeId)
        if (!root) throw new Error("The wizard's worktree no longer exists.")
        if (kind === 'github-secret') await deps.runGh(['secret', 'set', name], root, value)
        else await deps.runGh(['variable', 'set', name, '--body', value], root)
      }
      return { kind, name, ok: true, at }
    } catch (err) {
      const raw = (err instanceof Error ? err.message : String(err)).trim()
      const reason = raw && !/[.!?]$/.test(raw) ? `${raw}.` : raw
      const by =
        kind === 'github-secret' ? ` Set it by hand: gh secret set ${name}` : kind === 'github-variable' ? ` Set it by hand: gh variable set ${name}` : ''
      return { kind, name, ok: false, error: `${reason}${by}`, at }
    }
  }

  return {
    create(input, worktreeId, chatTabId) {
      const checked = validateDefinition(input)
      if (!checked.ok) return checked
      if (!deps.worktreePath(worktreeId)) return { ok: false, error: 'The worktree no longer exists.' }
      const w: Wizard = {
        id: newId(),
        worktreeId,
        ...(chatTabId ? { chatTabId } : {}),
        createdAt: now(),
        definition: checked.value,
        state: freshState(now())
      }
      save(w)
      return { ok: true, value: w }
    },

    revise(id, input) {
      const w = load(id)
      if (!w) return { ok: false, error: `No wizard ${id}.` }
      const checked = validateDefinition(input)
      if (!checked.ok) return checked
      const keep = new Set(checked.value.steps.map((s) => s.id))
      const steps = Object.fromEntries(Object.entries(w.state.steps).filter(([sid]) => keep.has(sid)))
      const next: Wizard = { ...w, definition: checked.value, state: { ...w.state, steps } }
      next.state.current = Math.min(next.state.current, checked.value.steps.length)
      settle(next)
      save(next)
      return { ok: true, value: next }
    },

    get: load,
    setAssistSession(id, sessionId) {
      const w = load(id)
      if (!w || w.assistSessionId === sessionId) return
      const { assistSessionId: _old, ...rest } = w
      save(sessionId ? { ...rest, assistSessionId: sessionId } : rest)
    },

    // Behind any completion in flight, so a view never shows one half done.
    view: (id) => serial(id, () => viewNow(id)),

    list(worktreeId) {
      let files: string[] = []
      try {
        files = readdirSync(deps.dir).filter((f) => f.endsWith('.json'))
      } catch {}
      return files
        .map((f) => load(f.slice(0, -5)))
        .filter((w): w is Wizard => !!w && w.worktreeId === worktreeId)
        .sort((a, b) => b.createdAt - a.createdAt)
    },

    patch(id, patch) {
      return serial(id, async () => {
        const w = must(id)
        const s = w.state
        const total = w.definition.steps.length
        if (typeof patch.current === 'number' && Number.isInteger(patch.current)) {
          s.current = Math.max(-1, Math.min(total, patch.current))
        }
        if (patch.step) {
          const step = stepAt(w, patch.step.id)
          const st = (s.steps[step.id] ??= {})
          if (patch.step.checked) {
            const n = step.checklist?.length ?? 0
            st.checked = [...new Set(patch.step.checked.filter((i) => Number.isInteger(i) && i >= 0 && i < n))].sort()
          }
          if (typeof patch.step.confirmed === 'boolean') st.confirmed = patch.step.confirmed
          if (patch.step.visited) {
            const urls = new Set((step.links ?? []).map((l) => l.url))
            st.visited = [...new Set([...(st.visited ?? []), ...patch.step.visited.filter((u) => urls.has(u))])]
          }
          if (typeof patch.step.notes === 'string') st.notes = patch.step.notes.slice(0, MAX_VALUE_LENGTH)
        }
        if (patch.values) {
          // Drafts of plain fields only: a secret typed into a field is never kept.
          const fields = fieldsOf(w.definition)
          for (const [name, value] of Object.entries(patch.values)) {
            const f = fields.get(name)
            if (f && !f.secret && typeof value === 'string') s.values[name] = value.slice(0, MAX_VALUE_LENGTH)
          }
        }
        if (patch.reopen) {
          // Start over: every step to do again. Values and notes are kept, so
          // the fields come back filled and nothing written is undone.
          for (const [sid, st] of Object.entries(s.steps)) s.steps[sid] = st.notes ? { notes: st.notes } : {}
          delete s.finishedAt
          s.current = -1
        }
        save(w)
        return viewNow(id)
      })
    },

    complete(id, stepId, inputs) {
      return serial(id, async () => {
        const w = must(id)
        const step = stepAt(w, stepId)
        const st = (w.state.steps[step.id] ??= {})
        if (step.confirm && !st.confirmed) throw new Error('Confirm the statement on this step first.')

        // What to write: a value typed now, else (like a bash wizard's
        // "Enter keeps current") the one already in the env file.
        const env = (() => {
          try {
            return parseEnv(readEnv(envPaths(w).file))
          } catch {
            return {} as Record<string, string>
          }
        })()
        const resolved: { field: WizardField; value: string }[] = []
        for (const f of step.fields ?? []) {
          const typed = typeof inputs[f.name] === 'string' ? inputs[f.name] : ''
          const value = typed !== '' ? typed : (env[f.name] ?? (f.secret ? '' : (w.state.values[f.name] ?? '')))
          if (value.length > MAX_VALUE_LENGTH) throw new Error(`${f.label} is too long.`)
          if (value === '') {
            if (f.optional || alreadyWritten(w, f, env)) continue
            throw new Error(`${f.label} is needed to complete this step.`)
          }
          if (f.pattern && !new RegExp(f.pattern).test(value)) throw new Error(`${f.label} doesn't look right (expected ${f.pattern}).`)
          resolved.push({ field: f, value })
        }

        for (const { field: f, value } of resolved) {
          if (!f.secret) w.state.values[f.name] = value
          const kinds: WizardWrite['kind'][] = []
          if (f.env) kinds.push('env')
          if (f.githubSecret) kinds.push('github-secret')
          if (f.githubVariable) kinds.push('github-variable')
          for (const kind of kinds) {
            // A secret kept from the env file and already set on GitHub isn't sent again.
            const prior = w.state.writes[`${kind}:${f.name}`]
            if (kind === 'env' && value === env[f.name]) {
              w.state.writes[`env:${f.name}`] = prior?.ok ? prior : { kind, name: f.name, ok: true, at: now() }
              continue
            }
            if (kind !== 'env' && !inputs[f.name] && prior?.ok) continue
            w.state.writes[`${kind}:${f.name}`] = await write(w, kind, f.name, value)
          }
          if (f.secret && kinds.length) w.state.secretsSet[f.name] = now()
        }

        st.doneAt = now()
        delete st.skipped
        const index = w.definition.steps.findIndex((s) => s.id === step.id)
        settle(w)
        // A write that failed keeps the human on the step, where it shows and can be retried.
        const failed = resolved.some(({ field: f }) =>
          (['env', 'github-secret', 'github-variable'] as const).some((k) => w.state.writes[`${k}:${f.name}`]?.ok === false)
        )
        w.state.current = failed ? index : nextOpen(w, index)
        save(w)
        return viewNow(id)
      })
    },

    skip(id, stepId) {
      return serial(id, async () => {
        const w = must(id)
        const step = stepAt(w, stepId)
        const st = (w.state.steps[step.id] ??= {})
        st.skipped = true
        delete st.doneAt
        const index = w.definition.steps.findIndex((s) => s.id === step.id)
        settle(w)
        w.state.current = nextOpen(w, index)
        save(w)
        return viewNow(id)
      })
    },

    status(id) {
      const w = must(id)
      const { definition: def, state } = w
      const lines = [`Wizard ${w.id}: ${def.title}`]
      const done = def.steps.filter((s) => state.steps[s.id]?.doneAt).length
      const skipped = def.steps.filter((s) => state.steps[s.id]?.skipped).length
      lines.push(
        state.finishedAt
          ? `Finished ${new Date(state.finishedAt).toISOString()}: ${done} done, ${skipped} skipped.`
          : `${done} of ${def.steps.length} steps done${skipped ? `, ${skipped} skipped` : ''}; last touched ${new Date(state.updatedAt).toISOString()}.`
      )
      lines.push('')
      for (const [i, s] of def.steps.entries()) {
        const st = state.steps[s.id]
        const mark = st?.doneAt ? 'done' : st?.skipped ? 'skipped' : i === state.current ? 'current' : 'to do'
        lines.push(`${i + 1}. [${mark}] ${s.title} (${s.id})`)
        if (st?.notes) lines.push(`   notes: ${st.notes.replace(/\n/g, ' ')}`)
        for (const f of s.fields ?? []) {
          if (f.secret) lines.push(`   ${f.name}: ${state.secretsSet[f.name] ? 'set (secret, not shown)' : 'not set'}`)
          else if (state.values[f.name] !== undefined) lines.push(`   ${f.name} = ${state.values[f.name]}`)
        }
      }
      const failed = Object.values(state.writes).filter((x) => !x.ok)
      if (failed.length) {
        lines.push('', 'Writes that failed:')
        for (const f of failed) lines.push(`- ${f.kind} ${f.name}: ${f.error}`)
      }
      return lines.join('\n')
    },

    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
}

/* ---- The app's instance ---------------------------------------------------------------- */

/** `gh` in a Worktree, with the value on stdin so it never shows in a process list. */
export const runGh: RunGh = (args, cwd, input) =>
  new Promise((resolveRun, reject) => {
    const child = execFile('gh', args, { cwd, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolveRun(stdout)
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return reject(new Error('The GitHub CLI (gh) is not installed.'))
      reject(new Error(String(stderr || err.message).trim().split('\n').slice(-2).join(' ')))
    })
    if (input !== undefined) child.stdin?.end(input)
    else child.stdin?.end()
  })

function gitIgnores(cwd: string, relPath: string): Promise<boolean> {
  return new Promise((done) => {
    execFile('git', ['check-ignore', '-q', '--', relPath], { cwd, windowsHide: true }, (err) => {
      if (!err) return done(true)
      done(false)
    })
  })
}

let instance: WizardService | null = null

/** The app's wizards, under userData/wizards. */
export function wizards(): WizardService {
  if (instance) return instance
  instance = createWizardService({
    dir: join(app.getPath('userData'), 'wizards'),
    worktreePath: (id) => tables.worktrees.get(id)?.path,
    runGh,
    isIgnored: gitIgnores
  })
  return instance
}
