import type { Extensions } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'

/**
 * The extensions behind the rich markdown editor. Everything here has a
 * markdown form, so what the editor holds always saves back as markdown:
 * underline is left out because markdown has no way to write it.
 */
export function markdownExtensions(placeholder?: string): Extensions {
  return [
    StarterKit.configure({
      underline: false,
      heading: { levels: [1, 2, 3, 4] },
      // Links open with Ctrl/Cmd-click (handled by the editor's owner), so a
      // plain click still places the cursor inside one to edit it.
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' }
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Markdown,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : [])
  ]
}
