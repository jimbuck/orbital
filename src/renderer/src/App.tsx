import { useEffect } from 'react'
import { reopenLastClosedChat } from './lib/resumeSessions'
import { useStore } from './store'
import { useFontLigatures, useTheme } from './lib/theme'
import { applyAccentColor, useAccentColor } from './lib/accent'
import TitleBar from './components/TitleBar'
import Rail from './components/rail/Rail'
import PaneGroup from './components/body/PaneGroup'
import RightPanel from './components/panel/RightPanel'
import ModalRoot from './components/modals/ModalRoot'
import CommandPalette from './components/palette/CommandPalette'
import UnsavedCloseHost from './components/body/UnsavedCloseHost'
import DelegationCloseHost from './components/body/DelegationCloseHost'
import { primaryMod } from '@renderer/lib/platform'

/**
 * Mirrors the applied theme's id onto <html data-theme>, which is what selects
 * its token block — the light override in app.css for the built-ins, a rule
 * from the generated theme stylesheet for everything else (see lib/theme.ts).
 * Rendered once; before settings load the theme is Orbital Dark, which matches
 * the CSS defaults so there is no flash.
 */
function ThemeManager(): null {
  const theme = useTheme()
  const accent = useAccentColor()
  const ligatures = useFontLigatures()
  useEffect(() => {
    document.documentElement.dataset.theme = theme.id
  }, [theme.id])
  // Light or dark, for the few rules that differ by appearance rather than by
  // theme (the selection wash in app.css). data-theme alone can't say: most
  // themes' blocks come from the generated stylesheet.
  useEffect(() => {
    document.documentElement.dataset.appearance = theme.appearance
  }, [theme.appearance])
  // Only the OFF state is marked. Ligatures on is the font's own behaviour, so
  // the default needs no attribute — and the app renders correctly before this
  // ever runs. See --code-ligatures in app.css.
  useEffect(() => {
    if (ligatures) delete document.documentElement.dataset.ligatures
    else document.documentElement.dataset.ligatures = 'off'
  }, [ligatures])
  // The accent overrides the theme's accent tokens inline on <html>, derived
  // against THIS theme's page background (a colour that reads on Orbital Dark
  // does not on Solarized Light), so it has to be recomputed on a theme change
  // as well as on a change of colour.
  useEffect(() => {
    applyAccentColor(document.documentElement, accent, theme.appearance, theme.bg)
  }, [accent, theme])
  return null
}

/** Short, quiet chime when a new agent flips to needs-attention. */
function playChime(): void {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 660
    osc.connect(gain)
    gain.connect(ctx.destination)
    gain.gain.setValueAtTime(0.0001, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4)
    osc.start()
    osc.stop(ctx.currentTime + 0.42)
    osc.onended = () => ctx.close()
  } catch {
    /* audio is best-effort */
  }
}

export default function App(): React.JSX.Element {
  const init = useStore((s) => s.init)
  const ready = useStore((s) => s.ready)

  useEffect(() => {
    void init()
    const off = window.orbital.onAlert((evt) => {
      // Read settings at chime time — no store subscription needed just for this.
      if (evt.rising && useStore.getState().settings?.alerts.sound) playChime()
    })
    return off
  }, [init])

  // The palette's shortcuts arrive from main (Ctrl+Shift+P / Ctrl+Shift+O),
  // which sees the keystroke before xterm can swallow it.
  useEffect(() => window.orbital.onOpenPalette((prefix) => useStore.getState().openPalette(prefix)), [])
  useEffect(() => window.orbital.onReopenClosedChat(() => void reopenLastClosedChat()), [])

  // Plain Ctrl+P (Cmd+P on macOS) is the editor convention for "go to file", but it is also
  // readline's "previous command" — so it is bound HERE, in the renderer, and
  // only while focus is outside a terminal. Shell history keeps working where
  // it matters, and the familiar shortcut works everywhere else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!primaryMod(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p') return
      const el = document.activeElement
      if (el instanceof HTMLElement && el.closest('.xterm')) return
      e.preventDefault()
      useStore.getState().openPalette('')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-bg text-text">
      <ThemeManager />
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Rail />
        <main className="flex min-w-0 flex-1 flex-col bg-bg">{ready ? <PaneGroup /> : null}</main>
        <RightPanel />
      </div>
      <ModalRoot />
      <CommandPalette />
      {/* Save / discard / cancel for closing file tabs with unsaved edits, whoever closes them. */}
      <UnsavedCloseHost />
      {/* Stop / leave running / cancel for closing an agent tab whose delegated agents are still open. */}
      <DelegationCloseHost />
    </div>
  )
}
