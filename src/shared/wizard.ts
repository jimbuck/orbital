/**
 * Wizards: a manual procedure an agent writes for a human to walk through
 * (provision a service, set up credentials, run a cutover), shown in a tab of
 * its own. The agent opens one with the `open_wizard` tool; Orbital keeps its
 * progress in the app's data folder, so the human can leave it half done and
 * come back across restarts.
 *
 * It does what a bash wizard script does (stage-by-stage progress, URLs to
 * open, values to capture, idempotent `.env` writes, GitHub secrets and
 * variables, confirmation before anything irreversible, a closing summary),
 * in the app instead of a terminal. Secret values are written where they
 * belong and never kept: the state only records that they were set.
 *
 * Types only: imported by main, preload and renderer.
 */

/** A value the human copies back from a dashboard. */
export interface WizardField {
  /** The variable name, e.g. STRIPE_SECRET_KEY. Also the .env key and the GitHub secret/variable name. */
  name: string
  /** The prompt, e.g. "Paste the secret key". */
  label: string
  /** A line of help under the input. */
  help?: string
  placeholder?: string
  /** Hidden entry, and never stored by Orbital. */
  secret?: boolean
  /** The step can be completed without it. */
  optional?: boolean
  /** A regular expression the value has to match, e.g. "^sk_test_". */
  pattern?: string
  /** Write it to the wizard's env file (upsert, idempotent). */
  env?: boolean
  /** Set it as a GitHub Actions secret on the repo (`gh secret set`). */
  githubSecret?: boolean
  /** Set it as a GitHub Actions variable on the repo (`gh variable set`). */
  githubVariable?: boolean
}

/** One stage: a single focused task. */
export interface WizardStep {
  /** Stable within the wizard. */
  id: string
  title: string
  /** Markdown: what to do and why. */
  body?: string
  /** Pages to open, e.g. a dashboard. */
  links?: { label: string; url: string }[]
  /** Commands to run, shown with a copy button. */
  commands?: { label?: string; command: string }[]
  /** Things to tick off. */
  checklist?: string[]
  fields?: WizardField[]
  /**
   * A gate before the step can be completed, for anything irreversible: the
   * human ticks this statement first.
   */
  confirm?: string
}

export interface WizardDefinition {
  title: string
  /** Markdown shown on the opening page: what this wizard sets up. */
  summary?: string
  /** Where `env` fields go, relative to the worktree. Default `.env`. */
  envFile?: string
  steps: WizardStep[]
}

/** Something a completed step wrote. */
export interface WizardWrite {
  kind: 'env' | 'github-secret' | 'github-variable'
  name: string
  ok: boolean
  /** Why it failed, or what to do by hand instead. */
  error?: string
  at: number
}

export interface WizardStepState {
  /** Completed at (epoch ms). */
  doneAt?: number
  skipped?: boolean
  /** Indexes of ticked checklist items. */
  checked?: number[]
  confirmed?: boolean
  /** Links opened. */
  visited?: string[]
  notes?: string
}

export interface WizardState {
  /** The step on screen: -1 is the opening page, `steps.length` the summary. */
  current: number
  steps: Record<string, WizardStepState>
  /** Non-secret values, entered or saved. Secret values are never here. */
  values: Record<string, string>
  /** Secret fields that have been written somewhere. */
  secretsSet: Record<string, number>
  /** The latest result for each write, by `${kind}:${name}`. */
  writes: Record<string, WizardWrite>
  finishedAt?: number
  updatedAt: number
}

export interface Wizard {
  id: string
  /** The Worktree its env file and GitHub repo belong to. */
  worktreeId: string
  /** The chat tab whose agent opened it, if any. */
  chatTabId?: string
  /**
   * The wizard's own chat's session (a copy of the opening conversation), kept
   * while its tab is closed so reopening the wizard picks the chat back up.
   */
  assistSessionId?: string
  createdAt: number
  definition: WizardDefinition
  state: WizardState
}

/** A wizard as the tab shows it: plus what is already in its env file. */
export interface WizardView extends Wizard {
  /** The env file, worktree-relative. */
  envFile: string
  /** Keys present in the env file, with the value only for non-secret fields. */
  envValues: Record<string, string | null>
  /** Whether git ignores the env file; unset when nothing is written to it, or git couldn't say. */
  envIgnored?: boolean
}

/** A line in the list of a Worktree's wizards (the "+" menu's Wizards section). */
export interface WizardSummary {
  id: string
  title: string
  /** Steps done or skipped. */
  done: number
  total: number
  finished: boolean
  updatedAt: number
}

/** What the renderer may change directly; values a step writes go through completion. */
export interface WizardStatePatch {
  current?: number
  step?: { id: string; checked?: number[]; confirmed?: boolean; visited?: string[]; notes?: string }
  /** Drafts of non-secret fields. */
  values?: Record<string, string>
  /** Reopen a finished wizard. */
  reopen?: boolean
}
