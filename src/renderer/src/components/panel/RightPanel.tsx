import { useEffect, useRef, useState, type JSX } from 'react'
import { usePanelWidth } from '@renderer/lib/usePanelWidth'
import { useRightPanel, useRightPanelLayout, toggleRightPanelCollapsed } from '@renderer/lib/useRightPanelLayout'
import { PANEL_IDS, RATIO_MAX, RATIO_MIN, groupOf, type PanelId } from '@renderer/lib/rightPanelLayout'
import PanelResizeHandle from '../PanelResizeHandle'
import { CollapsedPane, PaneCollapseTab } from '../PaneCollapse'
import { PanelBody, PanelStrip } from './PanelGroupView'
import FilesPanel from './FilesPanel'
import GitPanel from './GitPanel'
import TaskTracker from './TaskTracker'

/**
 * The cockpit's right side panel: Files, Git and Tasks as tabs in a top group
 * and an optional bottom group, split by a draggable divider. Tabs move
 * between the groups by drag and drop or their right-click menu (see
 * PanelGroupView); the layout persists via useRightPanelLayout.
 *
 * Each panel is mounted once and stays mounted while hidden, so a commit
 * draft or an expanded tree survives switching tabs and moving groups. Inside
 * each, only the list scrolls; the controls around it stay put.
 */
export default function RightPanel(): JSX.Element {
  const { width, dragging, startResize, resetWidth } = usePanelWidth({
    storageKey: 'orbital.rightPanelWidth',
    defaultWidth: 344,
    min: 280,
    max: 560,
    handleEdge: 'left'
  })
  const collapsed = useRightPanel((s) => s.collapsed)
  const { layout, activate, move, setRatio } = useRightPanelLayout()

  // Divider drag: like PaneGroup's SplitView, the ratio is written straight to
  // the two showing bodies' flexGrow while dragging, and stored on mouseup.
  const bodies = useRef<Partial<Record<PanelId, HTMLDivElement | null>>>({})
  const [splitting, setSplitting] = useState(false)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])

  if (collapsed) return <CollapsedPane edge="left" label="side panel" onExpand={toggleRightPanelCollapsed} />

  const startSplit = (e: React.MouseEvent): void => {
    e.preventDefault()
    const a = bodies.current[layout.top.active]
    const b = layout.bottom ? bodies.current[layout.bottom.active] : null
    if (!a || !b) return
    const top = a.getBoundingClientRect().top
    const total = a.getBoundingClientRect().height + b.getBoundingClientRect().height
    if (total <= 0) return
    const fracAt = (clientY: number): number => Math.min(RATIO_MAX, Math.max(RATIO_MIN, (clientY - top) / total))
    const apply = (r: number): void => {
      a.style.flexGrow = String(r)
      b.style.flexGrow = String(1 - r)
    }
    const onMove = (ev: MouseEvent): void => apply(fracAt(ev.clientY))
    const stop = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      dragCleanup.current = null
      setSplitting(false)
    }
    const up = (ev: MouseEvent): void => {
      stop()
      const final = fracAt(ev.clientY)
      apply(final)
      setRatio(final)
    }
    setSplitting(true)
    // The divider is only 4px tall: pin the cursor so it survives leaving it mid-drag.
    document.body.style.cursor = 'row-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', up)
    dragCleanup.current = stop
  }

  const panel = (id: PanelId, active: boolean): JSX.Element => {
    if (id === 'files') return <FilesPanel active={active} />
    if (id === 'git') return <GitPanel />
    return <TaskTracker />
  }

  return (
    <aside style={{ width }} className="relative flex flex-none flex-col bg-rail border-l border-line">
      <div className="flex min-h-0 flex-1 flex-col">
        <PanelStrip which="top" group={layout.top} layout={layout} onActivate={activate} onMove={move} />
        {/* One keyed body per panel, always in the same order: CSS `order`
            puts each under its group's strip, so a move never remounts it. */}
        {PANEL_IDS.map((id) => {
          const which = groupOf(layout, id)
          const active = layout[which]?.active === id
          const grow = layout.bottom ? (which === 'top' ? layout.ratio : 1 - layout.ratio) : 1
          return (
            <PanelBody
              key={id}
              id={id}
              which={which}
              active={active}
              layout={layout}
              grow={grow}
              bodyRef={(el) => {
                bodies.current[id] = el
              }}
              onMove={move}
            >
              {panel(id, active)}
            </PanelBody>
          )
        })}
        {layout.bottom && (
          <>
            <div
              onMouseDown={startSplit}
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize panel groups"
              style={{ order: 2 }}
              className={`relative z-10 h-1 flex-none cursor-row-resize bg-line transition-colors hover:bg-accent/50 ${
                splitting ? 'bg-accent/60' : ''
              }`}
            />
            <PanelStrip which="bottom" group={layout.bottom} layout={layout} onActivate={activate} onMove={move} />
          </>
        )}
      </div>
      <PanelResizeHandle edge="left" dragging={dragging} onMouseDown={startResize} onDoubleClick={resetWidth} />
      <PaneCollapseTab
        edge="left"
        label="side panel"
        onCollapse={toggleRightPanelCollapsed}
        onResizeStart={startResize}
      />
    </aside>
  )
}
