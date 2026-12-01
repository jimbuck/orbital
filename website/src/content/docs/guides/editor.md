---
title: The editor
description: The Files panel, file tabs with preview tabs, syntax-highlighted source and diffs, code folding, find and replace, previews, images, and quick edits.
---

The **Files** panel in the side panel shows the active worktree's files as a
tree. Each file you open gets a **file tab** of its own in the main viewport,
next to your terminals and agents.

![The editor: file tree with icons and git badges, open-file pills, a line-number gutter and the find-and-replace widget](../../../assets/screenshots/19-editor-file.png)

## File tabs

Each open file has its own tab, named after the file (hover it for the full
path), and each keeps its own buffer, unsaved edits and view mode. A
breadcrumb at the top of the tab shows where the file lives. A tab with unsaved
edits shows a dot, and closing it asks whether to save, discard or cancel.

Opening a file that already has a tab brings that tab forward instead of
opening a second one.

### Preview tabs

A single click on a file in the tree opens it as a **preview**: its tab title
is italic, and the next single click replaces it rather than piling up another
tab. Double-click the file in the tree or the tab's title, edit it, or save it
to keep it open. Changed files from the git panel and search hits open as
previews too; files opened by name, from the command palette or **New File…**,
are kept straight away.

## The Files panel

- Tracked and untracked files, directories first. Each file has an icon for
  its kind (code, config, lockfile, media, archive), tinted by language in the
  current theme's colours.
- Gitignored files and directories appear dimmed. A fully-ignored directory
  (`node_modules`, `dist`, …) loads its contents on first expand, so huge
  ignored trees cost nothing until you open them.
- Changed files carry their git badge (`M`, `A`, `D`, `?`, …); collapsed
  directories containing changes get an amber dot.
- The file in the active tab is highlighted. Clicking a folder expands or
  collapses it.
- The tree follows the repo live — agent edits and commits re-badge it
  automatically.
- Renaming or deleting a file (or a folder above it) carries its open tabs
  along: they follow a rename and close on a delete.
- Right-click a row for **New File…**, **New Folder…**, **Rename…**, **Copy
  Path**, **Copy Relative Path**, **Reveal in File Explorer** (Finder on macOS), open with the
  default app, **Open in Terminal** (folders), git stage / unstage / discard,
  and **Delete** (to the recycle bin). Names are typed right in the menu, and
  names Windows can't represent (`CON`, a trailing dot, `:`) are refused.

## File mode

Source renders with **syntax highlighting** (Shiki, the same engine as VS Code
grammars) across TypeScript, Python, Rust, Go, CSS, YAML, Dockerfile, and dozens
more. Very large files fall back to plain text to stay snappy.

A line-number gutter stays aligned as you scroll, and Tab indents. Files are
editable in place — just type, then **Ctrl+S** to save straight to the
worktree's working tree. Unsaved edits survive a peek at Diff or Preview and a
switch to another tab. Right-click the text for Undo, Redo, Cut, Copy, Paste
and Select All. It's for config tweaks and small fixes, not a replacement for
your IDE.

Selecting text highlights its other occurrences in the file, so you can see at
a glance where else a name is used.

Oversized files and diffs are refused up front with a message saying why,
rather than freezing the tab.

### Code folding

Chevrons beside the line numbers fold and unfold blocks. Fold ranges follow
indentation; in Markdown they follow headings. A folded block collapses to its
header line with a `...` chip; click the chip or the chevron to open it again.
With the caret in a block, **Ctrl+Shift+[** folds it and **Ctrl+Shift+]**
unfolds it. You can keep editing while code is folded — the hidden lines are
left untouched and saved as they were.

### Find and replace

**Ctrl+F** opens a find widget over the top-right of the code, seeded with
whatever you had selected. Every match is highlighted as you type and the
current one is ringed; the count reads `3 of 17`.

- **Enter** / **Shift+Enter** step forward and back, wrapping at the ends. So do
  **F3** / **Shift+F3**, which keep working while you carry on typing in the file.
- Toggles in the find box narrow the search: **match case** (**Alt+C**),
  **whole word** (**Alt+W**) and **regular expression** (**Alt+R**). A pattern
  that doesn't compile is marked invalid instead of matching nothing silently.
- **Ctrl+H**, or the chevron at the left of the widget, opens the replace row.
  **Enter** there replaces the current match; **Ctrl+Alt+Enter** replaces them
  all. With regex on, `$1` and named groups (`$<name>`) expand in the
  replacement.
- A replace is a single undo step, and **Replace all** reaches matches inside
  folded code too.
- **Esc** closes the widget and leaves the caret on the match you stopped at.

Stepping only scrolls when the match is off screen, sideways as well as down —
a hit past the right edge of a long line is no more found than one below the fold.

### Images

Image files (`png`, `jpg`, `gif`, `webp`, `avif`, `bmp`, `ico`) render directly —
centered on a checkerboard so transparency reads, with the natural dimensions
below.

## Diff mode

Files with changes get a **Diff** toggle: unified diff with old/new line
numbers, green/red row tinting, and full syntax highlighting on the code. Files
opened from the git panel land here directly.

![A highlighted diff of ProductCard.tsx in nebula-shop](../../../assets/screenshots/07-diff-view.png)

## Preview mode

![A README preview with a rendered mermaid diagram and a highlighted code block](../../../assets/screenshots/08-editor-preview.png)

- **Markdown** renders with theme-matched styles, including local images.
  Links open in an in-app browser tab; Ctrl+click opens your system browser. Fenced code blocks tagged
  with a language (```ts, ```sh, ```rust …) get the same syntax highlighting
  as File mode, and ```mermaid fences render as diagrams in the app theme;
  a diagram that does not parse shows mermaid's error above its source.
- **HTML** renders in a sandboxed frame (no scripts, no app access — repo
  content can never reach Orbital's internals).
- **SVG** renders as an image, with the source still available in File mode.
