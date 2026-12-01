import { useState, type JSX } from 'react'
import { useStore, type UnsavedCloseRequest } from '@renderer/store'
import { cancelUnsaved, discardUnsaved, saveUnsaved } from '@renderer/lib/unsavedClose'
import { tabTitle } from './TabStrip'
import UnsavedPrompt from './UnsavedPrompt'

/**
 * The one save / discard / cancel prompt for closing file tabs with unsaved
 * edits, whoever asked for the close (see lib/unsavedClose). Mounted once, at
 * the window level.
 */
export default function UnsavedCloseHost(): JSX.Element | null {
  const request = useStore((s) => s.unsavedClose)
  if (!request || request.queue.length === 0) return null
  // A fresh prompt (no busy spinner, no old error) for each tab asked about.
  return <Ask key={`${request.id}:${request.queue[0].id}`} request={request} />
}

function Ask({ request }: { request: UnsavedCloseRequest }): JSX.Element {
  const tab = request.queue[0]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <UnsavedPrompt
      placement="window"
      name={tabTitle(tab)}
      busy={busy}
      error={error}
      onSave={() => {
        setBusy(true)
        setError(null)
        void saveUnsaved(request.id, tab.id).then((failed) => {
          // On success this prompt is already gone (the next tab's, or none).
          setBusy(false)
          setError(failed)
        })
      }}
      onDiscard={() => discardUnsaved(request.id, tab.id)}
      onCancel={() => {
        // A save under way finishes first: cancelling it half-done could
        // leave the user unsure what reached the disk.
        if (!busy) cancelUnsaved(request.id)
      }}
    />
  )
}
