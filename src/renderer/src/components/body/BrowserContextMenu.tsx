import type { JSX, ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ClipboardPaste,
  Code,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Link,
  ListPlus,
  MessageSquarePlus,
  Camera,
  Printer,
  Redo2,
  RotateCw,
  Scissors,
  Search,
  SpellCheck,
  TextSelect,
  Undo2
} from 'lucide-react'
import type { Tab, Worktree } from '@shared/types'
import { resolveAgentRef } from '@shared/types'
import { useStore, activePaneId } from '@renderer/store'
import { fireAndForget } from '@renderer/lib/bridge'
import { settingOf } from '@renderer/lib/settings'
import { shortcutLabel } from '@renderer/lib/platform'
import { ContextMenu, MenuItem, type MenuPos } from '../rail/menu'
import { addToComposer } from './chat/Composer'
import { asQuote } from './chat/ChatContextMenu'
import { tabTitle } from './TabStrip'

/**
 * The right-click menu of a browser tab's page. Electron gives a <webview> no
 * menu of its own, so this is the browser's: what a browser offers for the
 * editable field, link, image or selection under the pointer, then the page,
 * then what Orbital adds: hand it to an agent's chat, or file it as a task.
 * Rows that do not apply are left out.
 */

const WIDTH = 252

/** What Electron reports about a right-click in the page (a subset of its ContextMenuParams). */
export interface BrowserMenuParams {
  x: number
  y: number
  linkURL: string
  linkText: string
  srcURL: string
  mediaType: string
  hasImageContents: boolean
  selectionText: string
  isEditable: boolean
  misspelledWord: string
  dictionarySuggestions: string[]
  editFlags: { canUndo: boolean; canRedo: boolean; canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
}

/** The page's methods the menu calls, as Electron's <webview> has them. */
export interface WebviewLike {
  getWebContentsId(): number
  getURL(): string
  getTitle(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  focus(): void
  undo(): void
  redo(): void
  cut(): void
  copy(): void
  paste(): void
  pasteAndMatchStyle(): void
  selectAll(): void
  replaceMisspelling(word: string): void
  downloadURL(url: string): void
  print(): void
  inspectElement(x: number, y: number): void
}

/** A chat a page can be handed to. */
export interface ChatTarget {
  tab: Tab
  paneId: string
  name: string
}

/**
 * The agent chat in a Worktree that the page goes to: the one showing in the
 * active pane, else one showing in any pane, else the first. Agents shown as
 * a terminal have no composer to add to, so they are not candidates.
 */
export function pickChatTarget(worktree: Worktree, activePane: string | null, agentName: (tab: Tab) => string): ChatTarget | null {
  const chats = worktree.panes.flatMap((p) =>
    p.tabs.filter((t) => t.type === 'agent' && t.config.view === 'chat').map((tab) => ({ tab, pane: p }))
  )
  const pick =
    chats.find((c) => c.pane.id === activePane && c.pane.activeTabId === c.tab.id) ??
    chats.find((c) => c.pane.activeTabId === c.tab.id) ??
    chats[0]
  return pick ? { tab: pick.tab, paneId: pick.pane.id, name: agentName(pick.tab) } : null
}

/** A page as a markdown link, its title when it has one. */
export function pageLink(url: string, title: string): string {
  const text = title.trim().replace(/[[\]]/g, '') || url
  return `[${text}](${url})`
}

/** Selected text from a page, quoted, with where it came from. */
export function selectionNote(selection: string, url: string, title: string): string {
  return `${asQuote(selection)}\n\nFrom ${pageLink(url, title)}`
}

/** A task title from free text: its first line, kept short. */
export function taskTitleFrom(text: string): string {
  const line = text.trim().split(/\r?\n/)[0].replace(/\s+/g, ' ').trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

/** Keep a menu of `rows` rows inside the window. */
function clampPos(x: number, y: number, rows: number, seps: number): MenuPos {
  const height = rows * 29 + seps * 9 + 10
  return {
    x: Math.max(4, Math.min(x, window.innerWidth - WIDTH - 12)),
    y: Math.max(4, Math.min(y, window.innerHeight - height - 4))
  }
}

export function BrowserContextMenu({
  tab,
  webview,
  params,
  at,
  onClose
}: {
  tab: Tab
  webview: WebviewLike
  params: BrowserMenuParams
  /**
   * Where the page sits in the window. Electron reports a <webview>'s
   * right-click in the window's coordinates; the page's own (for copying an
   * image or inspecting) are these off them.
   */
  at: { left: number; top: number }
  onClose: () => void
}): JSX.Element {
  const s = useStore.getState()
  const worktree = s.worktrees.find((w) => w.id === tab.worktreeId)
  const agents = settingOf(s.settings, 'agents')
  const chat = worktree
    ? pickChatTarget(worktree, activePaneId(s, worktree.id), (t) =>
        tabTitle(t, resolveAgentRef(agents, t.config.agentId, t.config.agentProvider))
      )
    : null

  const p = params
  const guest = { x: Math.round(p.x - at.left), y: Math.round(p.y - at.top) }
  const url = webview.getURL()
  const title = webview.getTitle()
  const selection = p.selectionText.trim() ? p.selectionText : ''
  const link = /^(https?|mailto):/i.test(p.linkURL) ? p.linkURL : ''
  const image = p.mediaType === 'image' && p.srcURL ? p.srcURL : ''
  const short = selection.replace(/\s+/g, ' ').trim()
  const quoted = short.length > 22 ? `${short.slice(0, 22)}…` : short

  const run = (fn: () => void) => () => {
    onClose()
    fn()
  }
  const edit = (fn: () => void) =>
    run(() => {
      webview.focus()
      fn()
    })
  const newTab = (to: string): void => fireAndForget(window.orbital.createTab(tab.worktreeId, tab.paneId, 'browser', { url: to }))

  /** Hand text (and images) to the picked chat, or to a new one, and show it. */
  const toChat = (text: string, images?: Promise<import('@shared/chat').ChatImage[]>): void => {
    void (async () => {
      const imgs = images ? await images : []
      if (chat) {
        addToComposer(chat.tab.id, text, imgs)
        await window.orbital.setActiveTab(chat.paneId, chat.tab.id)
        return
      }
      const created = await window.orbital.createTab(tab.worktreeId, null, 'agent', { view: 'chat' })
      if (created) addToComposer(created.id, text, imgs)
    })().catch((err: unknown) => console.error('could not hand the page to a chat', err))
  }
  const chatHint = chat ? chat.name : 'new chat'

  const toTask = (taskTitle: string, description: string): void => {
    if (!worktree) return
    fireAndForget(
      window.orbital
        .createTask(worktree.projectId, taskTitle || 'New task', worktree.repoId, description)
        .then((task) => useStore.getState().openModal('editTask', { task }))
    )
  }

  const sections: ReactNode[][] = []
  const icon = (I: typeof Copy): JSX.Element => <I size={13} strokeWidth={1.5} />

  if (p.isEditable) {
    const spelling: ReactNode[] = p.misspelledWord
      ? p.dictionarySuggestions.length
        ? p.dictionarySuggestions.slice(0, 4).map((w) => (
            <MenuItem key={`sp-${w}`} icon={icon(SpellCheck)} label={w} onClick={edit(() => webview.replaceMisspelling(w))} />
          ))
        : [<MenuItem key="sp-none" icon={icon(SpellCheck)} label="No spelling suggestions" disabled onClick={() => {}} />]
      : []
    if (spelling.length) sections.push(spelling)
    sections.push([
      <MenuItem key="undo" icon={icon(Undo2)} label="Undo" hint={shortcutLabel('Ctrl+Z')} disabled={!p.editFlags.canUndo} onClick={edit(() => webview.undo())} />,
      <MenuItem key="redo" icon={icon(Redo2)} label="Redo" hint={shortcutLabel('Ctrl+Y')} disabled={!p.editFlags.canRedo} onClick={edit(() => webview.redo())} />
    ])
    sections.push([
      <MenuItem key="cut" icon={icon(Scissors)} label="Cut" hint={shortcutLabel('Ctrl+X')} disabled={!p.editFlags.canCut} onClick={edit(() => webview.cut())} />,
      <MenuItem key="copy" icon={icon(Copy)} label="Copy" hint={shortcutLabel('Ctrl+C')} disabled={!p.editFlags.canCopy} onClick={edit(() => webview.copy())} />,
      <MenuItem key="paste" icon={icon(ClipboardPaste)} label="Paste" hint={shortcutLabel('Ctrl+V')} disabled={!p.editFlags.canPaste} onClick={edit(() => webview.paste())} />,
      <MenuItem
        key="paste-plain"
        icon={icon(ClipboardPaste)}
        label="Paste as plain text"
        hint={shortcutLabel('Ctrl+Shift+V')}
        disabled={!p.editFlags.canPaste}
        onClick={edit(() => webview.pasteAndMatchStyle())}
      />,
      <MenuItem key="select-all" icon={icon(TextSelect)} label="Select all" hint={shortcutLabel('Ctrl+A')} disabled={!p.editFlags.canSelectAll} onClick={edit(() => webview.selectAll())} />
    ])
  } else if (selection) {
    sections.push([
      <MenuItem key="copy" icon={icon(Copy)} label="Copy" hint={shortcutLabel('Ctrl+C')} onClick={edit(() => webview.copy())} />,
      <MenuItem
        key="search"
        icon={icon(Search)}
        label={`Search the web for “${quoted}”`}
        onClick={run(() => newTab(`https://www.google.com/search?q=${encodeURIComponent(short)}`))}
      />
    ])
  }

  if (link) {
    const web = /^https?:/i.test(link)
    sections.push([
      ...(web ? [<MenuItem key="link-tab" icon={icon(ExternalLink)} label="Open link in new tab" onClick={run(() => newTab(link))} />] : []),
      <MenuItem
        key="link-ext"
        icon={icon(ExternalLink)}
        label="Open link in external browser"
        onClick={run(() => fireAndForget(window.orbital.openExternal(link)))}
      />,
      <MenuItem key="link-copy" icon={icon(Link)} label="Copy link address" onClick={run(() => window.orbital.writeClipboard(link))} />,
      ...(p.linkText.trim() && p.linkText.trim() !== link
        ? [<MenuItem key="link-text" icon={icon(Copy)} label="Copy link text" onClick={run(() => window.orbital.writeClipboard(p.linkText.trim()))} />]
        : [])
    ])
  }

  if (image) {
    const web = /^https?:/i.test(image)
    sections.push([
      ...(web ? [<MenuItem key="img-tab" icon={icon(ImageIcon)} label="Open image in new tab" onClick={run(() => newTab(image))} />] : []),
      <MenuItem
        key="img-copy"
        icon={icon(Copy)}
        label="Copy image"
        onClick={run(() => fireAndForget(window.orbital.browserCopyImageAt(webview.getWebContentsId(), guest.x, guest.y)))}
      />,
      ...(web ? [<MenuItem key="img-addr" icon={icon(Link)} label="Copy image address" onClick={run(() => window.orbital.writeClipboard(image))} />] : []),
      <MenuItem key="img-save" icon={icon(Download)} label="Save image as…" onClick={run(() => webview.downloadURL(image))} />
    ])
  }

  if (!p.isEditable && !selection && !link && !image) {
    sections.push([
      <MenuItem key="back" icon={icon(ArrowLeft)} label="Back" hint="Alt+←" disabled={!webview.canGoBack()} onClick={run(() => webview.goBack())} />,
      <MenuItem key="fwd" icon={icon(ArrowRight)} label="Forward" hint="Alt+→" disabled={!webview.canGoForward()} onClick={run(() => webview.goForward())} />,
      <MenuItem key="reload" icon={icon(RotateCw)} label="Reload" onClick={run(() => webview.reload())} />
    ])
    sections.push([
      <MenuItem key="page-copy" icon={icon(Link)} label="Copy page address" onClick={run(() => window.orbital.writeClipboard(url))} />,
      <MenuItem
        key="page-ext"
        icon={icon(ExternalLink)}
        label="Open in external browser"
        onClick={run(() => fireAndForget(window.orbital.openExternal(url)))}
      />,
      <MenuItem key="print" icon={icon(Printer)} label="Print…" onClick={run(() => webview.print())} />
    ])
  }

  // Orbital: the thing under the pointer, handed to an agent or filed as a task.
  const orbital: ReactNode[] = []
  if (selection) {
    orbital.push(
      <MenuItem
        key="chat-sel"
        icon={icon(MessageSquarePlus)}
        label="Add selection to chat"
        hint={chatHint}
        onClick={run(() => toChat(selectionNote(selection, url, title)))}
      />
    )
  }
  if (link && !selection) {
    orbital.push(
      <MenuItem
        key="chat-link"
        icon={icon(MessageSquarePlus)}
        label="Add link to chat"
        hint={chatHint}
        onClick={run(() => toChat(pageLink(link, p.linkText)))}
      />
    )
  }
  if (!selection && !link) {
    orbital.push(
      <MenuItem key="chat-page" icon={icon(MessageSquarePlus)} label="Add page to chat" hint={chatHint} onClick={run(() => toChat(pageLink(url, title)))} />
    )
  }
  orbital.push(
    <MenuItem
      key="chat-shot"
      icon={icon(Camera)}
      label="Add screenshot to chat"
      hint={chatHint}
      onClick={run(() =>
        toChat(
          `Screenshot of ${pageLink(url, title)}`,
          window.orbital.browserCapture(webview.getWebContentsId()).then((img) => [img])
        )
      )}
    />
  )
  if (worktree) {
    orbital.push(
      <MenuItem
        key="task"
        icon={icon(ListPlus)}
        label={selection ? 'New task from selection' : link ? 'New task from link' : 'New task from page'}
        onClick={run(() =>
          selection
            ? toTask(taskTitleFrom(selection), selectionNote(selection, url, title))
            : link
              ? toTask(taskTitleFrom(p.linkText) || link, link)
              : toTask(taskTitleFrom(title) || url, pageLink(url, title))
        )}
      />
    )
  }
  sections.push(orbital)

  sections.push([
    <MenuItem key="inspect" icon={icon(Code)} label="Inspect" onClick={run(() => webview.inspectElement(guest.x, guest.y))} />
  ])

  const rows = sections.reduce((n, sec) => n + sec.length, 0)
  const pos = clampPos(p.x, p.y, rows, sections.length - 1)

  return (
    <ContextMenu pos={pos} width={WIDTH} onClose={onClose}>
      <div aria-label="Page menu">
        {sections.map((sec, i) => (
          <div key={i}>
            {i > 0 && <div className="my-1 h-px bg-soft" />}
            {sec}
          </div>
        ))}
      </div>
    </ContextMenu>
  )
}
