/**
 * Styles the chat needs that utilities cannot express: the typography of
 * injected markdown (there are no elements to hang classes on), the
 * `::highlight()` pseudo-elements find paints with, and the ledger's thread.
 *
 * Registered once, at runtime, the way lib/theme installs the theme sheet.
 * Every colour is a theme token, so all of it follows the theme and the
 * workspace accent with nothing to rebuild.
 */

const CSS_TEXT = `
/* ---- Rendered markdown --------------------------------------------------- */
.chat-md {
  font-size: 13px;
  line-height: 1.62;
  color: var(--color-text-2);
  overflow-wrap: anywhere;
  user-select: text;
}
.chat-md > div > :first-child { margin-top: 0; }
.chat-md > div > :last-child { margin-bottom: 0; }
.chat-md > div + div { margin-top: 0.62em; }
.chat-md p { margin: 0.62em 0; }
.chat-md h1, .chat-md h2, .chat-md h3, .chat-md h4, .chat-md h5, .chat-md h6 {
  margin: 1.15em 0 0.4em;
  font-weight: 600;
  line-height: 1.3;
  color: var(--color-text);
}
.chat-md h1 { font-size: 16px; }
.chat-md h2 { font-size: 14.5px; }
.chat-md h3, .chat-md h4, .chat-md h5, .chat-md h6 { font-size: 13px; }
.chat-md strong { font-weight: 600; color: var(--color-text); }
.chat-md a {
  color: var(--color-accent);
  text-decoration: none;
  cursor: pointer;
  border-radius: 3px;
}
.chat-md a:hover { text-decoration: underline; text-underline-offset: 2px; }
.chat-md a:focus-visible { outline: 2px solid color-mix(in srgb, var(--color-accent) 60%, transparent); outline-offset: 1px; }
.chat-md ul, .chat-md ol { margin: 0.5em 0; padding-left: 1.5em; }
.chat-md ul { list-style: disc; }
.chat-md ol { list-style: decimal; }
.chat-md li { margin: 0.18em 0; }
.chat-md li > p { margin: 0.2em 0; }
.chat-md li::marker { color: var(--color-faint); }
.chat-md li:has(> input[type='checkbox']) { list-style: none; margin-left: -1.3em; }
.chat-md input[type='checkbox'] { margin-right: 0.5em; accent-color: var(--color-accent); vertical-align: -1px; }
.chat-md blockquote {
  margin: 0.62em 0;
  padding: 0.1em 0 0.1em 0.9em;
  border-left: 2px solid var(--color-line-strong);
  color: var(--color-text-3);
}
.chat-md hr { margin: 1em 0; border: 0; border-top: 1px solid var(--color-line-2); }
.chat-md img { max-width: min(100%, 560px); max-height: 420px; border-radius: 6px; border: 1px solid var(--color-line-2); }
.chat-md img[data-pending-src] { display: none; }
.chat-md code {
  font-family: var(--font-mono);
  font-feature-settings: var(--code-ligatures);
  font-size: 12px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--color-soft);
  color: var(--color-text);
}
.chat-md .chat-md-code {
  position: relative;
  margin: 0.7em 0;
  border: 1px solid var(--color-line-2);
  border-radius: 8px;
  background: var(--color-bg);
}
.chat-md .chat-md-code pre {
  margin: 0;
  padding: 9px 11px;
  overflow-x: auto;
  background: transparent !important;
  font-family: var(--font-mono);
  font-feature-settings: var(--code-ligatures);
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-2);
  outline: none;
}
.chat-md .chat-md-code pre code { padding: 0; background: none; border-radius: 0; color: inherit; font-size: inherit; }
.chat-md .chat-md-code-tools {
  position: absolute;
  top: 4px;
  right: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 8px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-faint);
  user-select: none;
  opacity: 0;
  transition: opacity 120ms;
}
.chat-md .chat-md-code:hover .chat-md-code-tools,
.chat-md .chat-md-code:focus-within .chat-md-code-tools { opacity: 1; }
.chat-md .chat-md-code-tools button {
  padding: 2px 7px;
  border: 1px solid var(--color-line-strong);
  border-radius: 5px;
  background: var(--color-elev);
  color: var(--color-text-3);
  font: inherit;
}
.chat-md .chat-md-code-tools button:hover { color: var(--color-text); }
.chat-md .chat-md-code-tools button:focus-visible { outline: 2px solid color-mix(in srgb, var(--color-accent) 60%, transparent); }
.chat-md .chat-md-code:not(:has(pre)) .chat-md-code-tools { display: none; }
.chat-md .mermaid-diagram { padding: 10px; overflow-x: auto; }
.chat-md .mermaid-diagram svg { max-width: 100%; height: auto; }
.chat-md .mermaid-error { padding: 8px 11px; }
.chat-md .mermaid-error-title { font-size: 11.5px; color: var(--color-red-2); margin-bottom: 6px; }
.chat-md .chat-md-table { margin: 0.7em 0; overflow-x: auto; }
.chat-md table { border-collapse: collapse; font-size: 12px; line-height: 1.45; }
.chat-md th, .chat-md td { padding: 4px 10px; border: 1px solid var(--color-line-2); text-align: left; vertical-align: top; }
.chat-md th { background: var(--color-panel-2); font-weight: 600; color: var(--color-text); }
.chat-md .chat-md-remote-img {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border: 1px dashed var(--color-line-strong);
  border-radius: 6px;
  font-size: 11.5px;
  color: var(--color-text-3);
}
.chat-md .chat-md-remote-img:hover { color: var(--color-text); border-color: var(--color-accent); }
.chat-md a.chat-file-ref { color: inherit; text-decoration: underline dotted color-mix(in srgb, var(--color-accent) 70%, transparent); text-underline-offset: 3px; }
.chat-md a.chat-file-ref:hover { color: var(--color-accent); text-decoration-style: solid; }
.chat-md a.chat-file-ref code { color: inherit; }

/* The caret that trails a reply while it is still being written. */
.chat-md[data-streaming='true'] > div:last-child > :last-child::after {
  content: '';
  display: inline-block;
  width: 6px;
  height: 0.95em;
  margin-left: 2px;
  vertical-align: -2px;
  border-radius: 1px;
  background: var(--color-working);
  animation: chatCaret 1.1s steps(2, start) infinite;
}
@keyframes chatCaret { to { visibility: hidden; } }
@media (prefers-reduced-motion: reduce) {
  .chat-md[data-streaming='true'] > div:last-child > :last-child::after { animation: none; }
}

/* ---- Find ---------------------------------------------------------------- */
::highlight(chat-find) { background-color: color-mix(in srgb, var(--color-amber) 24%, transparent); }
::highlight(chat-find-current) { background-color: color-mix(in srgb, var(--color-amber) 62%, transparent); color: var(--color-text); }
@keyframes chatRowFlash {
  0%, 40% { background-color: color-mix(in srgb, var(--color-amber) 14%, transparent); }
  100% { background-color: transparent; }
}
.chat-row-flash { animation: chatRowFlash 1.2s ease-out; }

/* ---- The work ledger's thread -------------------------------------------- */
/* One hairline down the gutter that every row's glyph sits on, like the rail
   of the commit graph: the agent's steps read as one run, not a stack of cards. */
.chat-ledger { position: relative; }
.chat-ledger::before {
  content: '';
  position: absolute;
  left: 8.5px;
  top: 12px;
  bottom: 12px;
  width: 1px;
  background: var(--color-line-strong);
}
.chat-ledger-node { position: relative; z-index: 1; background: var(--color-pane); }
`

const STYLE_ID = 'orbital-chat-styles'

/** Register the chat stylesheet, once per document. */
export function installChatStyles(doc: Document = document): void {
  if (doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  doc.head.append(style)
}
