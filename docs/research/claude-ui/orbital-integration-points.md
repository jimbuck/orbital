# Orbital integration points for a chat UI

Read from Orbital v1.49.0 (`feature/claude-ui`, at `a946858`). Line numbers marked `~` are approximate.

There is no Agent SDK, stream-json, or ACP code in the repo today. Transcript handling covers only building paths and checking that a transcript exists.

## 1. How agents launch

- All launching happens in `src/main/services/agents/launch.ts`.
  - `spawnAgent` (~L155–250) resolves the profile and provider, writes the briefing, picks the session, and builds the command. It then calls `runtime.terminals.prepare(...)`.
  - `startPtyTab` (~L285) is called from `createTabInWorktree` (`src/main/tabs.ts:154`) and from `resumeTerminals` at boot (`tabs.ts:254`).
- The PTY layer is `src/main/services/terminals.ts`. It runs one node-pty process per tab, keeps an `@xterm/headless` mirror of each terminal, and coalesces output every 8 ms.
- `src/main/services/agents/provider.ts` defines the provider seam.
  - The `AgentProvider` interface has `resolveCommand`, `sessions` (mint, find and discover), `acceptsBriefingFile` and `acceptsPrompt`.
  - The `AGENT_PROVIDERS` registry holds claude, codex and cursor.
- The Claude provider is `claude.ts`.
  - It passes `--add-dir`, then either `--resume <id>` or `--session-id <id>`, then `--append-system-prompt-file <briefing>`, then `-- <prompt>`.
  - It also has transcript path helpers, `claudeProjectDirName` and `claudeTranscriptPath`, which give `<profile>/projects/<cwd-slug>/<session>.jsonl`.
- Profiles:
  - `AgentConfig` is defined at `src/shared/types.ts:101` (`provider`, `configDir`, `execPath`, `args`, `env`).
  - `SUPPORTED_AGENTS` maps each provider to its config-dir env var: `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `CURSOR_CONFIG_DIR`.
  - Env is layered in this order: the agent's env, then the config-dir var, then the command's env, then `terminalEnv` (`ORBITAL_TERMINAL_ID`, worktree, repo and project ids, the control socket, and the CLI shim on PATH).
- Resume:
  - Orbital mints a UUID and passes it with `--session-id`, then stores it in `tab.config.agentSessionId`.
  - On respawn it resumes if the transcript still exists. Otherwise it starts fresh.
  - Hook payloads carry `session_id`, so a `/clear` is tracked.

## 2. Tab model

- `TabType = 'terminal'|'browser'|'editor'|'agent'|'search'` is at `src/shared/types.ts:70`.
- `isPtyTabType` (`types.ts:287`) gates PTY kill, resume and status.
- `TabConfig` is a flat bag of optional fields.
- Tabs persist to the SQLite `tabs` table. `type` is TEXT and `config` is JSON, so a new kind needs no migration.
- In the renderer:
  - `components/body/PaneGroup.tsx` holds the per-type render branches. PTY, editor and search tabs stay mounted and hidden.
  - `TabStrip.tsx` holds the icons, the "new tab" menu and the titles.
  - Tabs also appear in `palette/commands.ts` and `lib/openTab.ts`.

## 3. IPC

- `src/shared/contract.ts` is a single runtime object of `invoke`, `send` and `event` entries on channels named `orbital:<name>`.
- The preload builds `window.orbital` automatically from the contract.
- Main handlers live in `main/ipc/*.ts` and use typed `handle()` and `listen()`.
- PTY output flows from `runtime.ts:47–50` to `webContents.send`. In the renderer, `lib/terminalStream.ts` runs one shared subscription and demultiplexes it by tab id.
- A chat stream would follow the same pattern: an `invoke` each for send, interrupt and permission reply, an `event` carrying `{ tabId, seq, event }`, and a renderer fan-out.

## 4. Hooks → status

- `docs/claude-code-hooks.md` and `src/main/services/agents/claude-hooks.ts`.
- Hooks are installed opt-in into `<profile>/settings.json`, as `orbital hook <Event> --orbital-managed`.
- `orbital hook` passes each event over the control pipe to `dispatch.ts:337`, which calls `hookFired`. `hookEventToStatus` (`status.ts:245`) turns the event into a status.
- A chat tab can report status straight from SDK events through `statusReported` or `hookFired`. Hooks still fire inside SDK-run sessions when the profile has them installed, so the subprocess env must carry `ORBITAL_TERMINAL_ID` (or the hooks must be ignored for chat tabs) to avoid double counting.

## 5. Rendering we can reuse

- **Already in the deps:** `marked` 18, `shiki` 4.3 and `mermaid` 12. There is no sanitizer (DOMPurify) and no React-markdown library.
- **Markdown pipeline:**
  - `EditorTab.tsx:906` runs `marked.parse`.
  - `lib/markdownCode.ts` (`enhanceMarkdownCode`) applies shiki and mermaid.
  - `lib/markdownAssets.ts` (`resolveMarkdownImages`) resolves relative images.
- **Highlighting:** `lib/highlight.ts`.
- **Diffs:** `components/body/DiffView.tsx` takes a `FileDiff`. A chat view would build one from the old and new strings of an Edit or Write tool call.
- **Opening things:**
  - File refs open through `lib/openTab.ts` and `lib/openFiles.ts`, which call `createTab(..., 'editor', { filePath })`.
  - URLs open through `main/ipc/shell.ts`, which creates a browser tab.

## 6. Renderer stack

React 18, electron-vite, Zustand 5 (`store.ts`), Tailwind v4 with token classes (`bg-pane`, `text-faint`) and lucide icons. Main pushes the full `AppState` to the renderer.

## 7. Remote access

`docs/remote-access.md` is decided but not started. It forwards the whole contract over Tailscale and WebSocket, and mirrors terminals by snapshot plus a sequence cut-point. A chat tab fits if it uses only contract entries and keeps an append-only, sequence-numbered event log in main, served as a snapshot plus a tail. File and image access must also go through contract calls, not local paths.

## Plug-in shape

1. Either add a new `chat` tab type, or put a `view: 'terminal' | 'chat'` flag on `agent` tabs.
2. Add a main service, `services/agents/chat.ts`, that reuses the profile and session resolution from `spawnAgent`. Factor out everything before `terminals.prepare`.
3. Add contract entries plus a renderer fan-out modelled on `terminalStream.ts`.
4. Build `ChatTab.tsx` on top of `marked`, `markdownCode`, `highlight` and `DiffView`.
5. Report status from the agent's events directly.
