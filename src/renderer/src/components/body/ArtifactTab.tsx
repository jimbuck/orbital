import { useCallback, useEffect, useState, type JSX } from 'react'
import type { ArtifactSource } from '@shared/chat'
import type { Tab } from '@shared/types'
import { cleanIpcError } from '@renderer/lib/ipcError'
import { Spinner } from '@renderer/lib/status'
import { installChatStyles } from './chat/chatStyles'
import { ArtifactPane } from './chat/artifact/ArtifactPane'
import type { ArtifactItem } from './chat/artifact/artifactModel'

/**
 * A chat artifact in a tab of its own ("Open in tab" on its card): the whole
 * pane, as the docked view had half of it. The content is read from the
 * artifact's file through main, so the tab comes back after a restart and
 * outlives the conversation that made it. It is read again when the tab is
 * shown and on Reload, so an artifact file the agent rewrites shows its
 * latest version.
 */
export default function ArtifactTab({ tab, active }: { tab: Tab; active: boolean }): JSX.Element {
  installChatStyles()
  const [source, setSource] = useState<ArtifactSource | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    window.orbital.artifactTabContent(tab.id).then(
      (s) => {
        // Same text: keep the object, so a live frame isn't reloaded for nothing.
        setSource((cur) => (cur && cur.html === s.html && cur.markdown === s.markdown ? cur : s))
        setError(null)
      },
      (err: unknown) => setError(cleanIpcError(err) || 'The artifact could not be read.')
    )
  }, [tab.id])

  useEffect(() => {
    if (active) load()
  }, [active, load])

  const art = tab.config.artifact
  if (error) {
    return <div className="px-4 py-3 text-[12px] text-dim">{error}</div>
  }
  if (!source || !art) {
    return (
      <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-muted">
        <Spinner className="text-[11px]" />
        Loading the artifact
      </div>
    )
  }
  const item: ArtifactItem = { id: art.itemId, kind: 'artifact', title: tab.config.title ?? 'Artifact', source }
  return <ArtifactPane tabId={tab.id} item={item} canPublish={false} onReload={load} />
}
