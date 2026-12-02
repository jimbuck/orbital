import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { ProfileDirInfo } from '@shared/types'
import { primaryBtn, ghostBtn } from '../ModalRoot'

/**
 * What Orbital can install into an agent profile's own directory (status
 * hooks, the orbital skill, Codex's instructions), and the note under a
 * profile directory saying where it really points.
 */

/** Normalized view of one installable file, whichever kind it is. */
interface InstallState {
  installed: boolean
  /** Absolute path of the file Orbital manages for this profile. */
  path: string
  /** Exists but was not written by Orbital — we refuse to overwrite it (skill only). */
  foreign?: boolean
  /** Installed, but an older Orbital's copy — offer Update rather than nothing. */
  outdated?: boolean
}

/**
 * The three things Orbital can install into an agent profile's directory. Each
 * call names the profile, so a workspace running two Claude profiles installs
 * (and reports) them independently.
 */
const INSTALLABLES = {
  hooks: {
    title: 'Claude status hooks',
    describe: (path: string) => (
      <>
        Let Worktrees report status from Claude&apos;s own lifecycle events — no agent self-reporting
        needed. Writes only to <span className="break-all font-mono text-text-2">{path}</span>, and
        leaves any hooks already there untouched.
      </>
    ),
    installLabel: 'Set up Claude status hooks',
    updateLabel: 'Update the hooks',
    removeLabel: 'Remove Claude hooks',
    confirmLabel: 'Confirm & write',
    removeConfirmLabel: 'Remove hooks',
    /* Hooks run shell commands with the user's permissions — the one preview that warns. */
    warn: true,
    previewIntro: 'Hooks run shell commands with your full permissions. Review before writing:',
    removeIntro: "Remove Orbital's hook entries from settings.json? Other hooks stay intact.",
    status: async (id: string): Promise<InstallState> => {
      const s = await window.orbital.claudeHooksStatus(id)
      return { installed: s.installed, path: s.settingsPath, outdated: s.outdated }
    },
    preview: async (id: string): Promise<string> => (await window.orbital.claudeHooksPlan(id)).json,
    install: (id: string) => window.orbital.installClaudeHooks(id),
    remove: (id: string) => window.orbital.removeClaudeHooks(id)
  },
  skill: {
    title: 'The orbital skill for Claude',
    describe: (path: string) => (
      <>
        Teach Claude the <span className="font-mono text-text-2">orbital</span> CLI — reporting status,
        filing tasks, opening tabs — in sessions Orbital did not boot as an agent tab (a{' '}
        <span className="font-mono text-text-2">claude</span> you start yourself with this profile).
        Agent tabs are already briefed. Writes one file:{' '}
        <span className="break-all font-mono text-text-2">{path}</span>
      </>
    ),
    installLabel: 'Install the orbital skill',
    updateLabel: 'Update the skill',
    removeLabel: 'Remove the orbital skill',
    confirmLabel: 'Confirm & write',
    removeConfirmLabel: 'Remove skill',
    warn: false,
    previewIntro: 'Review the skill before writing it:',
    removeIntro: 'Delete the skill Orbital installed? Nothing else in the profile is touched.',
    foreignNote: (
      <>
        A skill named <span className="font-mono">orbital</span> already exists there and was not
        written by Orbital — move or delete it first.
      </>
    ),
    status: async (id: string): Promise<InstallState> => {
      const s = await window.orbital.claudeSkillStatus(id)
      return { installed: s.installed, path: s.skillPath, foreign: s.foreign, outdated: s.outdated }
    },
    preview: async (id: string): Promise<string> => (await window.orbital.claudeSkillPlan(id)).markdown,
    install: (id: string) => window.orbital.installClaudeSkill(id),
    remove: (id: string) => window.orbital.removeClaudeSkill(id)
  },
  codex: {
    title: 'Orbital instructions for Codex',
    describe: (path: string) => (
      <>
        Codex takes no per-launch briefing, so it learns the{' '}
        <span className="font-mono text-text-2">orbital</span> CLI from its own always-loaded
        instructions. Orbital merges a short marked block into{' '}
        <span className="break-all font-mono text-text-2">{path}</span>, leaving whatever else is in
        that file alone.
      </>
    ),
    installLabel: 'Install the Codex instructions',
    updateLabel: 'Update the instructions',
    removeLabel: 'Remove the Codex instructions',
    confirmLabel: 'Confirm & write',
    removeConfirmLabel: 'Remove block',
    warn: false,
    previewIntro: 'Every Codex session using this profile loads this. Review it before writing:',
    removeIntro: "Remove Orbital's block from AGENTS.md? The rest of the file stays intact.",
    status: async (id: string): Promise<InstallState> => {
      const s = await window.orbital.codexInstructionsStatus(id)
      return { installed: s.installed, path: s.path, outdated: s.outdated }
    },
    preview: async (id: string): Promise<string> => (await window.orbital.codexInstructionsPlan(id)).markdown,
    install: (id: string) => window.orbital.installCodexInstructions(id),
    remove: (id: string) => window.orbital.removeCodexInstructions(id)
  }
} as const

type InstallKind = keyof typeof INSTALLABLES

/** Which installs each provider offers, in card order. */
export const PROVIDER_INSTALLS: Record<string, InstallKind[]> = {
  claude: ['hooks', 'skill'],
  codex: ['codex']
}

/**
 * What the typed profile directory really points at. Nothing expands `~` or
 * `%VAR%` on the way to the agent (it is spawned without a shell), so Orbital
 * expands them itself — and shows the result here, because a path that resolves
 * somewhere unexpected looks exactly like "my profile was ignored": the agent
 * launches into a brand-new profile and asks you to sign in again.
 */
export function ProfileDirNote({ provider, configDir }: { provider: string; configDir: string }): React.JSX.Element | null {
  const [info, setInfo] = useState<ProfileDirInfo | null>(null)
  const typed = configDir.trim()

  useEffect(() => {
    let live = true
    setInfo(null)
    if (!typed) return
    // Debounced: this runs on every keystroke in the field, and each call stats a disk path.
    const timer = setTimeout(() => {
      void window.orbital
        .inspectProfileDir(provider, typed)
        .then((r) => live && setInfo(r))
        .catch(() => undefined)
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [provider, typed])

  if (!info) return null
  const expanded = info.path !== typed
  if (info.exists && !expanded) return null // says nothing the field doesn't already
  return (
    <div className={`mt-1.5 text-[11px] ${info.exists ? 'text-dim' : 'text-amber-2'}`}>
      {expanded && (
        <span>
          Resolves to <span className="break-all font-mono">{info.path}</span>
          {info.exists ? '' : ' · '}
        </span>
      )}
      {!info.exists && <span>no directory there yet — the agent would start a fresh profile</span>}
    </div>
  )
}

/**
 * One install/remove panel for a profile — status badge, a preview the user must
 * confirm, and the button. Everything it writes lands in that profile's own
 * directory, so it always reads its state back from disk rather than trusting a
 * stored flag.
 */
export function InstallPanel({ agentId, kind }: { agentId: string; kind: InstallKind }): React.JSX.Element {
  const spec = INSTALLABLES[kind]
  const [state, setState] = useState<InstallState | null>(null)
  const [confirm, setConfirm] = useState<{ mode: 'install'; preview: string } | { mode: 'remove' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setConfirm(null)
    void spec
      .status(agentId)
      .then((s) => live && setState(s))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [agentId, spec])

  // Install and update are the same write — every install() here is already
  // idempotent and rewrites only Orbital's own file or block — so they are the
  // same confirm flow, differing in what the buttons say.
  const startInstall = async (): Promise<void> => {
    setError(null)
    try {
      setConfirm({ mode: 'install', preview: await spec.preview(agentId) })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build the preview.')
    }
  }

  const apply = async (): Promise<void> => {
    if (!confirm) return
    setBusy(true)
    setError(null)
    try {
      // install() refuses to touch a file Orbital does not own (or cannot parse),
      // so these can reject — surface that rather than silently failing.
      if (confirm.mode === 'install') await spec.install(agentId)
      else await spec.remove(agentId)
      setState(await spec.status(agentId))
      setConfirm(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the files.')
    } finally {
      setBusy(false)
    }
  }

  const foreignNote = 'foreignNote' in spec ? spec.foreignNote : null

  return (
    <div className="mt-3 rounded-card border border-line-2 bg-bg/40 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-text-2">{spec.title}</div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-text-3 text-pretty">
            {spec.describe(state?.path ?? '…')}
          </p>
        </div>
        <span
          className={`mt-0.5 flex-none rounded-chip px-2 py-0.5 text-[10px] font-bold ${
            state?.outdated
              ? 'bg-amber/15 text-amber-2'
              : state?.installed
                ? 'bg-green/15 text-green-2'
                : 'bg-hover text-dim'
          }`}
        >
          {state?.outdated ? 'Update available' : state?.installed ? 'Installed' : 'Not installed'}
        </span>
      </div>

      {confirm ? (
        <div className="mt-3">
          {confirm.mode === 'install' ? (
            <>
              <div
                className={`flex items-center gap-2 text-[11.5px] ${spec.warn ? 'text-amber-2' : 'text-text-3'}`}
              >
                {spec.warn && <AlertTriangle size={13} strokeWidth={1.5} className="flex-none" />}
                {/* An update overwrites what is already there, which the install
                    wording ("before writing it") does not quite say. */}
                {state?.outdated ? 'This replaces what is there now. Review it first:' : spec.previewIntro}
              </div>
              {/* Fixed dark code block: pin a light foreground (not a theme token) so
                  the preview stays readable in light mode too. */}
              <pre className="mt-2 max-h-44 overflow-auto rounded-btn border border-line-2 bg-[#0a0d12] p-2.5 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-[#aab2c0]">
                {confirm.preview}
              </pre>
            </>
          ) : (
            <div className="flex items-center gap-2 text-[11.5px] text-text-3">
              <AlertTriangle size={13} strokeWidth={1.5} className="flex-none text-amber-2" />
              {spec.removeIntro}
            </div>
          )}
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <button type="button" className={ghostBtn} onClick={() => setConfirm(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className={primaryBtn} onClick={apply} disabled={busy}>
              {confirm.mode === 'remove'
                ? spec.removeConfirmLabel
                : state?.outdated
                  ? 'Confirm & update'
                  : spec.confirmLabel}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3">
          {state?.installed ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* Update leads when there is one: the alternative used to be
                  remove-then-reinstall, which is two confirmations and a window
                  in which the agent has no skill at all. */}
              {state.outdated && (
                <button type="button" className={primaryBtn} onClick={startInstall}>
                  {spec.updateLabel}
                </button>
              )}
              <button type="button" className={ghostBtn} onClick={() => setConfirm({ mode: 'remove' })}>
                {spec.removeLabel}
              </button>
            </div>
          ) : (
            <button type="button" className={ghostBtn} onClick={startInstall} disabled={state?.foreign}>
              {spec.installLabel}
            </button>
          )}
          {state?.outdated && (
            <div className="mt-2 text-[11px] text-dim">
              Written by an older Orbital — updating rewrites only what Orbital manages.
            </div>
          )}
          {state?.foreign && foreignNote && <div className="mt-2 text-[11px] text-amber-2">{foreignNote}</div>}
        </div>
      )}
      {error && <div className="mt-2.5 text-[11px] text-red-2">{error}</div>}
    </div>
  )
}
