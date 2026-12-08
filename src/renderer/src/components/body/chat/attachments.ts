/**
 * Files attached to a chat message that are not sent as images: a JSON file,
 * a log, a PDF, a folder. They go by path. The agent runs on this machine and
 * reads them with its own tools, so nothing is inlined, there is no size limit
 * beyond what the agent will read, and every agent (Claude, Codex, ACP)
 * understands it the same way.
 */

export interface FileAttachment {
  /** Absolute path on disk. */
  path: string
  name: string
  /** Bytes, when known (0 for a folder). */
  size: number
}

/** How many files a message carries, besides its images. */
export const MAX_FILES = 20

/** The message as sent: what was typed, then the attached files as a list of paths. */
export function withAttachments(text: string, files: readonly FileAttachment[]): string {
  const typed = text.trim()
  if (files.length === 0) return typed
  const list = files.map((f) => `- ${f.path}`).join('\n')
  const head = files.length === 1 ? 'Attached file:' : 'Attached files:'
  return typed ? `${typed}\n\n${head}\n${list}` : `${head}\n${list}`
}

/** Add files to those already attached: no path twice, at most MAX_FILES. */
export function addAttachments(cur: readonly FileAttachment[], added: readonly FileAttachment[]): FileAttachment[] {
  const seen = new Set(cur.map((f) => f.path.toLowerCase()))
  const out = [...cur]
  for (const f of added) {
    if (out.length >= MAX_FILES) break
    if (seen.has(f.path.toLowerCase())) continue
    seen.add(f.path.toLowerCase())
    out.push(f)
  }
  return out
}

/** "12 KB", "3.4 MB": the size under a file chip. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
