import type { WizardField, WizardStatePatch, WizardStep, WizardStepState, WizardView, WizardWrite } from '@shared/wizard'

/**
 * What the wizard tab works out from a WizardView: where each step stands,
 * what a step will write, what is left to do by hand. Pure, so the tab's
 * parts agree with each other and the rules can be tested without rendering.
 */

/** Where a step stands, whether or not it is the one on screen. */
export type StepStatus = 'done' | 'skipped' | 'todo'

export type WriteKind = WizardWrite['kind']

export const stepState = (view: WizardView, step: WizardStep): WizardStepState => view.state.steps[step.id] ?? {}

export function stepStatus(view: WizardView, step: WizardStep): StepStatus {
  const s = view.state.steps[step.id]
  if (s?.doneAt) return 'done'
  if (s?.skipped) return 'skipped'
  return 'todo'
}

export interface Progress {
  total: number
  done: number
  skipped: number
  /** Steps neither done nor skipped. */
  open: number
}

export function progressOf(view: WizardView): Progress {
  let done = 0
  let skipped = 0
  for (const step of view.definition.steps) {
    const status = stepStatus(view, step)
    if (status === 'done') done++
    else if (status === 'skipped') skipped++
  }
  const total = view.definition.steps.length
  return { total, done, skipped, open: total - done - skipped }
}

/** The first step still to do, or `steps.length` (the summary) when none is. */
export function firstOpen(view: WizardView): number {
  const at = view.definition.steps.findIndex((s) => stepStatus(view, s) === 'todo')
  return at === -1 ? view.definition.steps.length : at
}

/** Whether anything has been done here yet: the opening page says "Continue" rather than "Start". */
export function hasProgress(view: WizardView): boolean {
  const { state } = view
  if (Object.values(state.values).some((v) => v !== '')) return true
  return Object.values(state.steps).some(
    (s) => s.doneAt || s.skipped || s.confirmed || s.notes || (s.checked?.length ?? 0) > 0 || (s.visited?.length ?? 0) > 0
  )
}

/* ---- Writes ------------------------------------------------------------------ */

/** Where a field's value goes when its step is completed, in the order main writes them. */
export function fieldKinds(field: WizardField): WriteKind[] {
  const kinds: WriteKind[] = []
  if (field.env) kinds.push('env')
  if (field.githubSecret) kinds.push('github-secret')
  if (field.githubVariable) kinds.push('github-variable')
  return kinds
}

export const writeKey = (kind: WriteKind, name: string): string => `${kind}:${name}`

export function kindLabel(kind: WriteKind, envFile: string): string {
  return kind === 'env' ? envFile : kind === 'github-secret' ? 'GitHub secret' : 'GitHub variable'
}

/** The latest result of each write this step's fields make, in field order. */
export function stepWrites(view: WizardView, step: WizardStep): WizardWrite[] {
  const out: WizardWrite[] = []
  for (const field of step.fields ?? []) {
    for (const kind of fieldKinds(field)) {
      const write = view.state.writes[writeKey(kind, field.name)]
      if (write) out.push(write)
    }
  }
  return out
}

export const failedWrites = (view: WizardView, step: WizardStep): WizardWrite[] => stepWrites(view, step).filter((w) => !w.ok)

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

function sentenceList(parts: string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** What completing the step will write, as a sentence for under its button; '' when it writes nothing. */
export function writePlan(step: WizardStep, envFile: string): string {
  let env = 0
  let secrets = 0
  let variables = 0
  for (const field of step.fields ?? []) {
    if (field.env) env++
    if (field.githubSecret) secrets++
    if (field.githubVariable) variables++
  }
  const parts: string[] = []
  if (env) parts.push(`${count(env, 'value')} to ${envFile}`)
  if (secrets) parts.push(count(secrets, 'GitHub secret'))
  if (variables) parts.push(count(variables, 'GitHub variable'))
  return parts.length ? `Saves ${sentenceList(parts)}` : ''
}

export const stepHasWrites = (step: WizardStep): boolean => (step.fields ?? []).some((f) => fieldKinds(f).length > 0)

/* ---- Fields ------------------------------------------------------------------ */

/** What a plain field shows before anything is typed: the saved draft, else what the env file holds. */
export function savedValue(view: WizardView, field: WizardField): string {
  if (field.secret) return ''
  return view.state.values[field.name] ?? view.envValues[field.name] ?? ''
}

/** Whether the env file already has this key (so a blank input keeps it). */
export const inEnv = (view: WizardView, field: WizardField): boolean => field.name in view.envValues

/**
 * Why `raw` can't be submitted for `field`, or null. The same rules main
 * applies on completion, so the answer shows before the round trip: a value
 * is needed unless the field is optional or the env file already has one, and
 * it has to match the field's pattern.
 */
export function fieldProblem(view: WizardView, field: WizardField, raw: string): string | null {
  const value = raw.trim()
  if (value === '') {
    if (field.optional || inEnv(view, field)) return null
    return 'Needed to complete this step.'
  }
  if (field.pattern) {
    let matches = true
    try {
      matches = new RegExp(field.pattern).test(value)
    } catch {
      // Not a pattern this engine can run: main has the last word.
    }
    if (!matches) return `Doesn't match the expected format (${field.pattern}).`
  }
  return null
}

/* ---- What is left -------------------------------------------------------------- */

export interface TodoItem {
  key: string
  kind: 'todo' | 'skipped' | 'failed'
  /** The step to go back to. */
  stepIndex: number
  stepTitle: string
  /** A failed write: what it was and why. */
  write?: WizardWrite
}

/** Everything still to do by hand: steps not done, steps skipped, writes that failed. In step order. */
export function stillToDo(view: WizardView): TodoItem[] {
  const items: TodoItem[] = []
  const seen = new Set<string>()
  view.definition.steps.forEach((step, stepIndex) => {
    const status = stepStatus(view, step)
    if (status !== 'done') items.push({ key: `step:${step.id}`, kind: status, stepIndex, stepTitle: step.title })
    for (const write of failedWrites(view, step)) {
      const key = writeKey(write.kind, write.name)
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ key: `write:${key}`, kind: 'failed', stepIndex, stepTitle: step.title, write })
    }
  })
  return items
}

export interface WrittenValue {
  name: string
  secret: boolean
  /** The value, for a plain field. */
  value?: string
}

/** Names a write of `kind` succeeded for, in the order the steps ask for them. */
export function written(view: WizardView, kind: WriteKind): WrittenValue[] {
  const out: WrittenValue[] = []
  const seen = new Set<string>()
  for (const step of view.definition.steps) {
    for (const field of step.fields ?? []) {
      if (seen.has(field.name) || !view.state.writes[writeKey(kind, field.name)]?.ok) continue
      seen.add(field.name)
      out.push({ name: field.name, secret: !!field.secret, ...(field.secret ? {} : { value: view.state.values[field.name] }) })
    }
  }
  return out
}

/* ---- Optimistic patches -------------------------------------------------------- */

function secretNames(view: WizardView): Set<string> {
  const names = new Set<string>()
  for (const step of view.definition.steps) for (const f of step.fields ?? []) if (f.secret) names.add(f.name)
  return names
}

/** A patch with every secret field's value taken out: nothing typed into one may leave the tab this way. */
export function withoutSecrets(view: WizardView, values: Record<string, string>): Record<string, string> {
  const secrets = secretNames(view)
  return Object.fromEntries(Object.entries(values).filter(([name]) => !secrets.has(name)))
}

/**
 * The view as it will be once main has applied `patch`, so a tick or a jump
 * shows at once. Mirrors main's `patch` (services/wizards); main's answer
 * replaces it when it arrives.
 */
export function applyPatch(view: WizardView, patch: WizardStatePatch): WizardView {
  const total = view.definition.steps.length
  const state = { ...view.state }
  if (typeof patch.current === 'number' && Number.isInteger(patch.current)) {
    state.current = Math.max(-1, Math.min(total, patch.current))
  }
  if (patch.step) {
    const { id, checked, confirmed, visited, notes } = patch.step
    const next: WizardStepState = { ...state.steps[id] }
    if (checked) next.checked = [...new Set(checked)].sort((a, b) => a - b)
    if (typeof confirmed === 'boolean') next.confirmed = confirmed
    if (visited) next.visited = [...new Set([...(next.visited ?? []), ...visited])]
    if (typeof notes === 'string') next.notes = notes
    state.steps = { ...state.steps, [id]: next }
  }
  if (patch.values) state.values = { ...state.values, ...withoutSecrets(view, patch.values) }
  if (patch.reopen) {
    delete state.finishedAt
    state.current = -1
  }
  return { ...view, state }
}

/** A time a step was done or a value written, short enough for a chip. */
export function formatWhen(at: number): string {
  return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
