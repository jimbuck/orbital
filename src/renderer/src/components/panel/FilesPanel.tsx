import type { JSX } from 'react'

/**
 * The side panel's file explorer. A placeholder for now: the tree moves here
 * out of the editor tab in a follow-up, which replaces this body.
 *
 * `active` is true while the panel is the one showing in its group (and the
 * side panel is expanded); a hidden panel stays mounted, and should pause any
 * background refetching while `active` is false.
 */
export default function FilesPanel({ active }: { active: boolean }): JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-active={active || undefined}>
      <div className="flex flex-none items-center px-[15px] pt-[13px] pb-[11px]">
        <span className="text-[11px] font-bold uppercase tracking-[0.9px] text-muted">Files</span>
      </div>
      <div className="px-[15px] text-[11.5px] leading-snug text-faint">
        The file explorer is moving here. For now, open an Editor tab to browse files.
      </div>
    </div>
  )
}
