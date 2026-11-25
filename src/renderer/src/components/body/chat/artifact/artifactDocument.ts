import { accentTokens, themeTokens, type ThemeAppearance, type ThemeSpec } from '@shared/themes'
import { normalizeAccentColor } from '@shared/types'

/**
 * The document an HTML artifact is shown as, and the messages that cross its
 * frame. Pure: no DOM, no React, so the security-relevant parts are tested as
 * plain strings.
 *
 * An artifact is model output, so it is untrusted (BUILD-BRIEF, hard rules).
 * Three things contain it, and each covers what the others cannot:
 *
 *  1. The iframe sandbox ({@link ARTIFACT_SANDBOX}) allows scripts and nothing
 *     else. Without `allow-same-origin` the document gets an opaque origin: no
 *     `window.orbital`, no parent DOM, no storage, no cookies. Without the
 *     popup and top-navigation tokens it can neither open a window nor move
 *     Orbital's own.
 *  2. The document's CSP ({@link ARTIFACT_CSP}) has no network source at all,
 *     so nothing in it can load or send anything: inline script and style, and
 *     `data:`/`blob:` images, media and fonts only.
 *  3. The APP's CSP (renderer/index.html, `default-src 'self'`) is what stops
 *     the frame navigating ITSELF somewhere else, which neither of the above
 *     can: a `location = 'https://…'` or meta refresh is refused as a frame
 *     source. Checked in Electron 33: remote URLs are refused by that CSP, and
 *     `file:` URLs by Chromium ("Not allowed to load local resource").
 *
 * Why this is not simply `srcdoc`: a srcdoc document INHERITS its embedder's
 * CSP, and Orbital's is `script-src 'self'`, so every inline script in it is
 * refused (also checked in Electron 33). ArtifactFrame therefore loads a tiny
 * static page of its own (artifact-shell.html) and hands it this document over
 * postMessage; that page is a real navigation, so it carries its own policy
 * instead of the app's. `srcdoc` remains the fallback, where the same document
 * renders with its scripts inert.
 */

/** The only sandbox token an artifact frame gets. Never add `allow-same-origin`. */
export const ARTIFACT_SANDBOX = 'allow-scripts'

/**
 * No network: there is no source here that names a host or a scheme that
 * reaches one. artifact-shell.html carries the same string (a test holds the
 * two together), and the built document repeats it, which is what applies on
 * the srcdoc fallback.
 */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  'img-src data: blob:',
  'media-src data: blob:',
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'"
].join('; ')

/** What the frame is told about Orbital's current look. */
export interface ArtifactTheme {
  scheme: ThemeAppearance
  /** Custom properties by name, e.g. `--color-pane`. */
  vars: Record<string, string>
}

/**
 * The app's webfonts cannot load in the frame (no network, and a sandboxed
 * document cannot reuse its embedder's), so the stacks lead with the same
 * names for machines that have them installed and fall through to the system.
 */
const FONT_VARS: Record<string, string> = {
  '--font-sans': "'Hanken Grotesk', system-ui, -apple-system, 'Segoe UI', sans-serif",
  '--font-mono': "'JetBrains Mono', ui-monospace, 'Cascadia Code', Consolas, monospace"
}

/**
 * Orbital's colour tokens for `spec`, with the workspace accent applied the
 * way App's ThemeManager applies it. Derived from the theme registry (as the
 * markdown preview's CSS is) instead of read off the live DOM, so it is a pure
 * function of the two settings and re-renders with them.
 */
export function artifactTheme(spec: ThemeSpec, accent: string | null): ArtifactTheme {
  const vars: Record<string, string> = {}
  for (const [name, value] of Object.entries(themeTokens(spec))) {
    // The shadows, scrollbar and checkerboard tokens are app chrome.
    if (name.startsWith('--color-')) vars[name] = value
  }
  const custom = normalizeAccentColor(accent)
  if (custom) Object.assign(vars, accentTokens(custom, spec.appearance, spec.bg))
  return { scheme: spec.appearance, vars: { ...vars, ...FONT_VARS } }
}

const VAR_NAME = /^--[a-z0-9-]+$/i

/**
 * The stylesheet that carries the theme into the frame.
 *
 * The defaults sit in `:where()`, which has no specificity, so any rule the
 * artifact writes for `html` wins; they only decide what an artifact that
 * says nothing looks like (the pane it sits in, not a white rectangle).
 *
 * Names and values are filtered even though they come from the theme registry:
 * this text lands inside a `<style>` in a document Orbital builds by string,
 * and a value able to close that tag would be markup.
 */
export function themeCss(theme: ArtifactTheme): string {
  const decls = Object.entries(theme.vars)
    .filter(([name, value]) => VAR_NAME.test(name) && !/[<>{};]/.test(value))
    .map(([name, value]) => `${name}:${value}`)
  const scheme = theme.scheme === 'light' ? 'light' : 'dark'
  return (
    `:root{color-scheme:${scheme};${decls.join(';')}}` +
    ':where(html){background:var(--color-pane);color:var(--color-text-2);' +
    'font-family:var(--font-sans);font-size:13px;line-height:1.5}'
  )
}

/* ---- Messages ---------------------------------------------------------------- */

const NS = 'orbital-artifact:'

/** Parent to shell: the document to show. Sent once, in answer to `shell-ready`. */
export function documentMessage(html: string): { type: string; html: string } {
  return { type: `${NS}document`, html }
}

/** Parent to frame: the theme changed. Restyles in place; the artifact keeps its state. */
export function themeMessage(theme: ArtifactTheme): { type: string; css: string } {
  return { type: `${NS}theme`, css: themeCss(theme) }
}

export type FrameMessage =
  /** The shell page loaded and is waiting for a document. */
  | { type: 'shell-ready' }
  /** The document's content height in CSS px. */
  | { type: 'size'; height: number }
  /** Escape was pressed inside the frame and the artifact did not claim it. */
  | { type: 'escape' }

/** Far taller than any frame is ever made; only here so a hostile value stays a number a layout can take. */
const MAX_REPORTED_HEIGHT = 100_000

/**
 * Read a message that arrived from an artifact frame. Everything in it is
 * written by untrusted content, so it is narrowed to the few shapes above and
 * anything else is dropped. The caller still has to check `event.source`.
 */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, height } = data as { type?: unknown; height?: unknown }
  if (typeof type !== 'string' || !type.startsWith(NS)) return null
  switch (type.slice(NS.length)) {
    case 'shell-ready':
      return { type: 'shell-ready' }
    case 'escape':
      return { type: 'escape' }
    case 'size':
      if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) return null
      return { type: 'size', height: Math.min(Math.ceil(height), MAX_REPORTED_HEIGHT) }
    default:
      return null
  }
}

/* ---- The bridge --------------------------------------------------------------- */

/**
 * Runs inside the frame, ahead of the artifact. Written as an ES5 string
 * because it is injected as text, never bundled.
 *
 *  - Size: reports the content height whenever it changes, so an inline card
 *    can be exactly as tall as what it shows. Measured off the root element's
 *    box, not `scrollHeight`, which never drops below the viewport and would
 *    stop a frame from ever shrinking. Batched with a timer, not an animation
 *    frame: Chromium stops running frames for a cross-origin iframe that is
 *    scrolled out of view, and a card further down the conversation would
 *    keep its placeholder height until it was scrolled to, then jump.
 *  - Theme: swaps the injected stylesheet when Orbital's theme changes. Only
 *    the embedding window is listened to.
 *  - Escape: the way back out for the keyboard. Keys typed in a frame never
 *    reach the app's own shortcut handlers, so an Escape the artifact did not
 *    use (checked a tick later, once its handlers have run) is passed up and
 *    the parent takes focus back. Only Escape: forwarding arbitrary chords
 *    would let untrusted content press Orbital's shortcuts.
 */
export const BRIDGE_SCRIPT = `(function(){
var NS='${NS}';
function post(m){try{parent.postMessage(m,'*')}catch(e){}}
var last=-1,queued=false;
function measure(){
queued=false;
var d=document.documentElement,b=document.body;
if(!d)return;
var h=Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.scrollHeight:0));
if(h!==last){last=h;post({type:NS+'size',height:h})}
}
function queue(){if(!queued){queued=true;setTimeout(measure,0)}}
function watch(){
queue();
if(typeof ResizeObserver==='function'){
var ro=new ResizeObserver(queue);
ro.observe(document.documentElement);
if(document.body)ro.observe(document.body);
}
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',watch);else watch();
addEventListener('load',queue);
addEventListener('resize',queue);
addEventListener('message',function(e){
if(e.source!==parent||!e.data||e.data.type!==NS+'theme'||typeof e.data.css!=='string')return;
var s=document.getElementById('orbital-theme');
if(s)s.textContent=e.data.css;
});
addEventListener('keydown',function(e){
if(e.key!=='Escape')return;
setTimeout(function(){if(!e.defaultPrevented)post({type:NS+'escape'})},0);
});
})();`

/**
 * The whole document for an HTML artifact: policy, theme and bridge first,
 * then the artifact exactly as the agent wrote it.
 *
 * Nothing is parsed or rewritten. The prefix opens the document in standards
 * mode with its head already begun, and the HTML parser folds a second
 * doctype, `<html>` and `<head>` from the artifact into that, so a full page
 * and a bare fragment both come out right. Order is what matters: the CSP
 * `<meta>` precedes every byte of artifact markup, so there is nothing of the
 * artifact's that it does not govern, and the theme precedes the artifact's
 * own styles, so those win.
 */
export function buildArtifactDocument(html: string, theme: ArtifactTheme): string {
  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">` +
    `<style id="orbital-theme">${themeCss(theme)}</style>` +
    `<script>${BRIDGE_SCRIPT}</script>` +
    html
  )
}

/* ---- Sizing ------------------------------------------------------------------ */

/** Shortest an inline frame is drawn: an empty artifact still reads as a frame. */
export const MIN_FRAME_HEIGHT = 48
/** Height of an inline frame before its document has reported one. */
export const INITIAL_FRAME_HEIGHT = 160

/** The height to draw an inline frame at, given what its document reported. */
export function frameHeight(reported: number | null, max: number): number {
  // A hidden tab lays its frames out at zero; that is not a size to adopt.
  if (reported === null || reported < 1) return Math.min(INITIAL_FRAME_HEIGHT, max)
  return Math.max(MIN_FRAME_HEIGHT, Math.min(Math.ceil(reported), max))
}
