import { useState, type JSX, type ReactNode } from 'react'
import { ArrowDownToLine, ArrowUpToLine, FolderTree, GitBranch, ListChecks, type LucideIcon } from 'lucide-react'
import { ContextMenu, MenuItem, clampMenuPos, type MenuPos } from '../rail/menu'
import { dropSlot } from '@shared/tabOrder'
import {
  dropTarget,
  movePanel,
  type Group,
  type GroupSlot,
  type PanelId,
  type RightLayout
} from '@renderer/lib/rightPanelLayout'

/**
 * The pieces of one panel group in the right side panel: a compact tab strip
 * and the panel bodies under it.
 *
 * They are separate components, not one wrapper per group, on purpose. Every
 * panel body is a keyed child of the same flex column in RightPanel, and CSS
 * `order` places it under its group's strip. Moving a panel between groups
 * then only changes its `order`, so React never remounts it, and a commit
 * draft or an expanded tree survives the move as well as a tab switch.
 *
 * Drag and drop uses its own MIME, so tabs from the main viewport (TAB_DND)
 * never light up these targets, and panel tabs never land in a pane.
 */

/** Custom drag MIME carrying a PanelId. */
export const PANEL_DND = 'application/x-orbital-panel'

export const PANEL_META: Record<PanelId, { label: string; Icon: LucideIcon }> = {
  files: { label: 'Files', Icon: FolderTree },
  git: { label: 'Git', Icon: GitBranch },
  tasks: { label: 'Tasks', Icon: ListChecks }
}

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * The panel being dragged. The drag's payload is only readable on drop, so
 * this is how a dragover tells a no-op drop (a panel onto its own spot) from a
 * real one and skips the highlight.
 */
let draggingPanel: PanelId | null = null

/** Would moving the dragged panel to `target` at `slot` change anything? */
function changes(layout: RightLayout, target: GroupSlot, slot?: number): boolean {
  if (!draggingPanel) return true
  return JSON.stringify(movePanel(layout, draggingPanel, target, slot)) !== JSON.stringify(layout)
}

function readDrop(e: React.DragEvent): PanelId | null {
  const id = e.dataTransfer.getData(PANEL_DND)
  return id === 'files' || id === 'git' || id === 'tasks' ? id : null
}

export function PanelStrip({
  which,
  group,
  layout,
  onActivate,
  onMove
}: {
  which: GroupSlot
  group: Group
  layout: RightLayout
  onActivate: (id: PanelId) => void
  onMove: (id: PanelId, target: GroupSlot, slot?: number) => void
}): JSX.Element {
  const [menu, setMenu] = useState<{ pos: MenuPos; id: PanelId } | null>(null)
  const [markerLeft, setMarkerLeft] = useState<number | null>(null)

  const chips = (strip: HTMLElement): HTMLElement[] =>
    Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'))
  const slotAt = (e: React.DragEvent): number =>
    dropSlot(
      chips(e.currentTarget as HTMLElement).map((c) => {
        const r = c.getBoundingClientRect()
        return r.left + r.width / 2
      }),
      e.clientX
    )
  const markerAt = (strip: HTMLElement, slot: number): number => {
    const cs = chips(strip)
    if (cs.length === 0) return 0
    const chip = cs[Math.min(slot, cs.length - 1)].getBoundingClientRect()
    return (slot >= cs.length ? chip.right + 1 : chip.left - 1) - strip.getBoundingClientRect().left
  }

  const onDragOver = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(PANEL_DND)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const slot = slotAt(e)
    setMarkerLeft(changes(layout, which, slot) ? markerAt(e.currentTarget as HTMLElement, slot) : null)
  }
  const onDragLeave = (e: React.DragEvent): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMarkerLeft(null)
  }
  const onDrop = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(PANEL_DND)) return
    e.preventDefault()
    // Drops on a body below don't bubble here, but a drop on the strip must not reach the body either.
    e.stopPropagation()
    const slot = slotAt(e)
    setMarkerLeft(null)
    const id = readDrop(e)
    if (id) onMove(id, which, slot)
  }

  const menuPanel = menu?.id
  return (
    <div
      role="tablist"
      aria-label={which === 'top' ? 'Top panels' : 'Bottom panels'}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      style={{ order: which === 'top' ? 0 : 3 }}
      className="relative flex h-8 flex-none items-stretch gap-0.5 border-b border-line bg-bar px-1.5 pt-0.5"
    >
      {group.panels.map((id) => {
        const { label, Icon } = PANEL_META[id]
        const isActive = id === group.active
        return (
          <div
            key={id}
            role="tab"
            tabIndex={0}
            aria-selected={isActive}
            draggable
            title="Drag to reorder, or to the other group"
            onClick={() => onActivate(id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onActivate(id)
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setMenu({ pos: clampMenuPos(e, 170, 90), id })
            }}
            onDragStart={(e) => {
              draggingPanel = id
              e.dataTransfer.setData(PANEL_DND, id)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => {
              draggingPanel = null
              setMarkerLeft(null)
            }}
            // Every tab has the same box (border, overlap of the strip's
            // bottom line), only coloured in when active, so switching tabs
            // moves no label up or down.
            className={`-mb-px flex cursor-pointer items-center gap-1.5 rounded-t-btn border px-2.5 ${
              isActive ? 'border-line-2 border-b-rail bg-rail text-text' : 'border-transparent text-text-3 hover:text-text'
            } ${FOCUS}`}
          >
            <Icon size={13} strokeWidth={1.5} className={isActive ? 'text-muted' : 'text-faint'} />
            {/* The label takes the width of its semibold form either way (a
                zero-height pseudo-element holds it, adding no text), so the
                bolder active label doesn't push the tabs beside it. */}
            <span
              data-label={label}
              className={`inline-flex flex-col text-[11px] after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)] ${
                isActive ? 'font-semibold' : 'font-medium'
              }`}
            >
              {label}
            </span>
          </div>
        )
      })}

      {markerLeft !== null && (
        <div
          aria-hidden
          className="pointer-events-none absolute bottom-0 top-1 z-10 w-0.5 rounded-full bg-accent"
          style={{ left: markerLeft }}
        />
      )}

      {menu && menuPanel && (
        <ContextMenu pos={menu.pos} width={170} onClose={() => setMenu(null)}>
          <MenuItem
            icon={<ArrowUpToLine size={13} strokeWidth={1.5} />}
            label="Move to top"
            disabled={which === 'top'}
            onClick={() => {
              setMenu(null)
              onMove(menuPanel, 'top')
            }}
          />
          <MenuItem
            icon={<ArrowDownToLine size={13} strokeWidth={1.5} />}
            label="Move to bottom"
            // The last panel of a lone group has nowhere to split off from.
            disabled={which === 'bottom' || (!layout.bottom && layout.top.panels.length === 1)}
            onClick={() => {
              setMenu(null)
              onMove(menuPanel, 'bottom')
            }}
          />
        </ContextMenu>
      )}
    </div>
  )
}

const HALF_POS: Record<GroupSlot | 'all', string> = {
  all: 'inset-0',
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2'
}

/**
 * One panel's body. Hidden (but mounted) while another panel is showing in its
 * group. A panel dragged over the body snaps by half: see `dropTarget`.
 */
export function PanelBody({
  id,
  which,
  active,
  layout,
  grow,
  bodyRef,
  onMove,
  children
}: {
  id: PanelId
  which: GroupSlot
  active: boolean
  layout: RightLayout
  /** flexGrow share of the column (the split ratio, or 1 with a single group). */
  grow: number
  bodyRef?: (el: HTMLDivElement | null) => void
  onMove: (id: PanelId, target: GroupSlot) => void
  children: ReactNode
}): JSX.Element {
  const [over, setOver] = useState<GroupSlot | 'all' | null>(null)

  const halfAt = (e: React.DragEvent): GroupSlot => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return e.clientY - r.top < r.height / 2 ? 'top' : 'bottom'
  }
  const onDragOver = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(PANEL_DND)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const target = dropTarget(layout, which, halfAt(e))
    if (!changes(layout, target)) setOver(null)
    else setOver(layout.bottom ? 'all' : target)
  }
  const onDragLeave = (e: React.DragEvent): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
  }
  const onDrop = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes(PANEL_DND)) return
    e.preventDefault()
    const target = dropTarget(layout, which, halfAt(e))
    setOver(null)
    const dropped = readDrop(e)
    if (dropped) onMove(dropped, target)
  }

  return (
    <div
      ref={bodyRef}
      role="tabpanel"
      aria-label={PANEL_META[id].label}
      hidden={!active}
      data-panel={id}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      style={{ order: which === 'top' ? 1 : 4, flexGrow: grow, flexBasis: 0 }}
      className={`relative min-h-0 flex-col ${active ? 'flex' : 'hidden'}`}
    >
      {/* Each panel keeps its own controls fixed and scrolls its list; this
          scrolls the whole panel only as a last resort, in a very short group. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      {over && (
        <div className="pointer-events-none absolute inset-0 z-20">
          <div className={`absolute ${HALF_POS[over]} rounded-sm border border-accent/60 bg-accent/15`} />
        </div>
      )}
    </div>
  )
}
