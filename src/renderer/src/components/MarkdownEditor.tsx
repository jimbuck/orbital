import { useEffect, useRef, useState, type JSX, type KeyboardEvent, type ReactNode } from 'react'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Quote,
  SquareCode,
  Strikethrough,
  Check,
  ClipboardCopy
} from 'lucide-react'
import { markdownExtensions } from '@renderer/lib/markdownEditor'

/**
 * A rich editor for markdown text: it shows formatting as you write, the way
 * the text will read, and hands back markdown. Markdown shortcuts work as
 * typed (`# `, `- `, `[ ] `, ``` ``` ```, `**bold**`), and the toolbar covers
 * the rest.
 *
 * `value` seeds the editor once; after that the editor owns the text and
 * reports each change through `onChange`, so a parent re-render never
 * resets the cursor.
 */
export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  label,
  onSubmit,
  className = '',
  docClassName = ''
}: {
  value: string
  onChange: (markdown: string) => void
  placeholder?: string
  /** Accessible name for the editing area. */
  label: string
  /** Ctrl/Cmd+Enter or Ctrl/Cmd+S. */
  onSubmit?: () => void
  className?: string
  /** Extra classes on the document itself (its width, say). */
  docClassName?: string
}): JSX.Element {
  // The latest callbacks, so the editor (created once) never calls stale ones.
  const changeRef = useRef(onChange)
  const submitRef = useRef(onSubmit)
  changeRef.current = onChange
  // Until the first edit, Copy hands back the markdown exactly as it was given
  // (the editor would rewrite its style: `*` bullets as `-`, padded tables).
  const seedRef = useRef(value)
  const editedRef = useRef(false)
  const markdownNow = (e: Editor): string => (editedRef.current ? e.getMarkdown() : seedRef.current)
  submitRef.current = onSubmit

  const editor = useEditor({
    extensions: markdownExtensions(placeholder),
    content: value,
    contentType: 'markdown',
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: `md-doc ${docClassName}`, 'aria-label': label, 'aria-multiline': 'true', role: 'textbox' },
      handleKeyDown: (_view, event) => {
        const mod = event.ctrlKey || event.metaKey
        if (mod && (event.key === 'Enter' || event.key.toLowerCase() === 's') && submitRef.current) {
          event.preventDefault()
          submitRef.current()
          return true
        }
        return false
      },
      // A plain click edits a link; Ctrl/Cmd-click opens it in the browser.
      handleClick: (_view, _pos, event) => {
        const anchor = (event.target as HTMLElement).closest('a')
        const href = anchor?.getAttribute('href')
        if (!href || !(event.ctrlKey || event.metaKey)) return false
        event.preventDefault()
        void window.orbital.openExternal(href)
        return true
      }
    },
    onUpdate: ({ editor: e }) => {
      editedRef.current = true
      changeRef.current(e.getMarkdown())
    }
  })

  return (
    <div className={`md-editor flex min-h-0 flex-col ${className}`}>
      {editor && <Toolbar editor={editor} markdown={() => markdownNow(editor)} />}
      <EditorContent editor={editor} className="min-h-0 flex-1 cursor-text overflow-y-auto" onClick={() => editor?.commands.focus()} />
      <style>{EDITOR_CSS}</style>
    </div>
  )
}

function Toolbar({ editor, markdown }: { editor: Editor; markdown: () => string }): JSX.Element {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      link: e.isActive('link')
    })
  })
  const [linking, setLinking] = useState(false)
  const chain = (): ReturnType<Editor['chain']> => editor.chain().focus()

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-none flex-wrap items-center gap-0.5 border-b border-soft px-2 py-1.5"
    >
      {linking ? (
        <LinkField editor={editor} onDone={() => setLinking(false)} />
      ) : (
        <>
          <Tool label="Bold" keys="Ctrl+B" on={state.bold} run={() => chain().toggleBold().run()}>
            <Bold />
          </Tool>
          <Tool label="Italic" keys="Ctrl+I" on={state.italic} run={() => chain().toggleItalic().run()}>
            <Italic />
          </Tool>
          <Tool label="Strikethrough" on={state.strike} run={() => chain().toggleStrike().run()}>
            <Strikethrough />
          </Tool>
          <Tool label="Inline code" keys="Ctrl+E" on={state.code} run={() => chain().toggleCode().run()}>
            <Code />
          </Tool>
          <Tool label="Link" on={state.link} run={() => setLinking(true)}>
            <LinkIcon />
          </Tool>
          <Divider />
          <Tool label="Heading 1" on={state.h1} run={() => chain().toggleHeading({ level: 1 }).run()}>
            <Heading1 />
          </Tool>
          <Tool label="Heading 2" on={state.h2} run={() => chain().toggleHeading({ level: 2 }).run()}>
            <Heading2 />
          </Tool>
          <Tool label="Heading 3" on={state.h3} run={() => chain().toggleHeading({ level: 3 }).run()}>
            <Heading3 />
          </Tool>
          <Divider />
          <Tool label="Bulleted list" on={state.bullet} run={() => chain().toggleBulletList().run()}>
            <List />
          </Tool>
          <Tool label="Numbered list" on={state.ordered} run={() => chain().toggleOrderedList().run()}>
            <ListOrdered />
          </Tool>
          <Tool label="Checklist" on={state.task} run={() => chain().toggleTaskList().run()}>
            <ListTodo />
          </Tool>
          <Divider />
          <Tool label="Quote" on={state.quote} run={() => chain().toggleBlockquote().run()}>
            <Quote />
          </Tool>
          <Tool label="Code block" on={state.codeBlock} run={() => chain().toggleCodeBlock().run()}>
            <SquareCode />
          </Tool>
          <Tool label="Divider" on={false} run={() => chain().setHorizontalRule().run()}>
            <Minus />
          </Tool>
          <CopyMarkdown markdown={markdown} />
        </>
      )}
    </div>
  )
}

function Tool({
  label,
  keys,
  on,
  run,
  children
}: {
  label: string
  keys?: string
  on: boolean
  run: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={keys ? `${label} (${keys})` : label}
      // Keep the editor's selection: a mousedown here would otherwise blur it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      className={`grid size-7 place-items-center rounded-[6px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60 [&_svg]:size-[14px] [&_svg]:stroke-[1.75] ${
        on ? 'bg-accent/[0.14] text-accent' : 'text-muted hover:bg-hover hover:text-text'
      }`}
    >
      {children}
    </button>
  )
}

/** Copy the whole document as markdown; ticks for a moment once copied. */
function CopyMarkdown({ markdown }: { markdown: () => string }): JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : 'Copy as markdown'}
      title="Copy as markdown"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        void Promise.resolve(window.orbital.writeClipboard(markdown())).then(() => setCopied(true), () => {})
      }}
      className={`ml-auto inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60 ${
        copied ? 'text-green-2' : 'text-muted hover:bg-hover hover:text-text'
      }`}
    >
      {copied ? <Check size={13} strokeWidth={2} /> : <ClipboardCopy size={13} strokeWidth={1.75} />}
      {copied ? 'Copied' : 'Copy markdown'}
    </button>
  )
}

function Divider(): JSX.Element {
  return <span aria-hidden className="mx-1 h-4 w-px bg-line-2" />
}

/** Set, change or remove the link on the selection. */
function LinkField({ editor, onDone }: { editor: Editor; onDone: () => void }): JSX.Element {
  const [href, setHref] = useState<string>(() => (editor.getAttributes('link').href as string | undefined) ?? '')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [])

  const apply = (): void => {
    const url = href.trim()
    const chain = editor.chain().focus().extendMarkRange('link')
    if (!url) chain.unsetLink().run()
    else if (editor.state.selection.empty && !editor.isActive('link'))
      chain.insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run()
    else chain.setLink({ href: url }).run()
    onDone()
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      apply()
    } else if (e.key === 'Escape') {
      // Claimed, so the modal around the editor stays open.
      e.preventDefault()
      editor.commands.focus()
      onDone()
    }
  }

  return (
    <div className="flex flex-1 items-center gap-2 px-1">
      <LinkIcon size={13} strokeWidth={1.75} className="flex-none text-muted" />
      <input
        ref={inputRef}
        value={href}
        onChange={(e) => setHref(e.target.value)}
        onKeyDown={onKey}
        aria-label="Link address"
        placeholder="Paste a link, then Enter (empty removes it)"
        className="h-7 min-w-0 flex-1 bg-transparent text-[12px] text-text outline-none placeholder:text-faint"
      />
      <button
        type="button"
        onClick={apply}
        className="rounded-[6px] px-2 py-1 text-[11.5px] font-semibold text-accent outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        Apply
      </button>
      <button
        type="button"
        onClick={() => {
          editor.commands.focus()
          onDone()
        }}
        className="rounded-[6px] px-2 py-1 text-[11.5px] font-semibold text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        Cancel
      </button>
    </div>
  )
}

/* The document's look. Colours come from the theme tokens, so it reads right in
   light and dark themes. */
const EDITOR_CSS = `
.md-editor .md-doc {
  min-height: 100%; outline: none; padding: 14px 18px 24px;
  font-size: 13px; line-height: 1.6; color: var(--color-text-2);
}
.md-editor .md-doc > :first-child { margin-top: 0; }
.md-editor .md-doc p.is-editor-empty:first-child::before {
  content: attr(data-placeholder); float: left; height: 0; pointer-events: none;
  color: var(--color-faint);
}
.md-editor .md-doc h1, .md-editor .md-doc h2, .md-editor .md-doc h3, .md-editor .md-doc h4 {
  font-weight: 650; color: var(--color-text); line-height: 1.3; margin: 1.1em 0 0.35em;
}
.md-editor .md-doc h1 { font-size: 1.5em; letter-spacing: -0.01em; }
.md-editor .md-doc h2 { font-size: 1.25em; }
.md-editor .md-doc h3 { font-size: 1.08em; }
.md-editor .md-doc h4 { font-size: 1em; color: var(--color-text-2); }
.md-editor .md-doc p { margin: 0.45em 0; }
.md-editor .md-doc strong { font-weight: 650; color: var(--color-text); }
.md-editor .md-doc em { font-style: italic; }
.md-editor .md-doc s { color: var(--color-muted); }
.md-editor .md-doc a { color: var(--color-accent); text-decoration: underline; text-underline-offset: 2px; }
.md-editor .md-doc ul, .md-editor .md-doc ol { margin: 0.45em 0; padding-left: 1.5em; }
.md-editor .md-doc ul { list-style: disc; }
.md-editor .md-doc ol { list-style: decimal; }
.md-editor .md-doc li { margin: 0.15em 0; }
.md-editor .md-doc li > p { margin: 0; }
.md-editor .md-doc li::marker { color: var(--color-muted); }
.md-editor .md-doc ul[data-type="taskList"] { list-style: none; padding-left: 0.15em; }
.md-editor .md-doc ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 0.55em; }
.md-editor .md-doc ul[data-type="taskList"] li > label { flex: none; margin-top: 0.25em; user-select: none; }
.md-editor .md-doc ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
.md-editor .md-doc ul[data-type="taskList"] li > div > p { margin: 0; }
.md-editor .md-doc ul[data-type="taskList"] li[data-checked="true"] > div { color: var(--color-muted); text-decoration: line-through; }
.md-editor .md-doc ul[data-type="taskList"] input[type="checkbox"] {
  appearance: none; display: grid; place-items: center; width: 14px; height: 14px; margin: 0; cursor: pointer;
  border: 1.5px solid var(--color-line-strong); border-radius: 4px; background: var(--color-bg);
}
.md-editor .md-doc ul[data-type="taskList"] input[type="checkbox"]:checked {
  background: var(--color-accent); border-color: var(--color-accent);
}
.md-editor .md-doc ul[data-type="taskList"] input[type="checkbox"]:checked::after {
  content: ''; width: 4px; height: 7px; margin-top: -2px;
  border: solid white; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg);
}
.md-editor .md-doc code {
  font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.88em;
  background: var(--color-panel-2); border: 1px solid var(--color-line-2); border-radius: 4px;
  padding: 0.08em 0.35em; color: var(--color-text);
}
.md-editor .md-doc pre {
  background: var(--color-panel-2); border: 1px solid var(--color-line-2); border-radius: 7px;
  padding: 0.7em 0.85em; margin: 0.7em 0; overflow: auto; line-height: 1.5;
}
.md-editor .md-doc pre code { background: none; border: none; padding: 0; font-size: 0.86em; }
.md-editor .md-doc blockquote {
  border-left: 3px solid var(--color-accent); margin: 0.7em 0; padding: 0.1em 0.9em;
  color: var(--color-text-3);
}
.md-editor .md-doc hr { border: none; border-top: 1px solid var(--color-line-2); margin: 1.1em 0; }
.md-editor .md-doc hr.ProseMirror-selectednode { border-top-color: var(--color-accent); }
.md-editor .md-doc table { border-collapse: collapse; margin: 0.7em 0; width: 100%; table-layout: fixed; }
.md-editor .md-doc th, .md-editor .md-doc td {
  border: 1px solid var(--color-line-2); padding: 0.35em 0.6em; vertical-align: top; text-align: left;
}
.md-editor .md-doc th { background: var(--color-panel-2); font-weight: 650; color: var(--color-text); }
.md-editor .md-doc th > p, .md-editor .md-doc td > p { margin: 0; }
.md-editor .md-doc .selectedCell { background: color-mix(in srgb, var(--color-accent) 12%, transparent); }
`
