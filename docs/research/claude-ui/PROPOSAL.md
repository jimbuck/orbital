# Proposal: a rich chat view over Claude Code in Orbital

Status: draft, 2026-11-25. Based on the research docs in this folder, which are indexed in [README.md](README.md).

## The short version

We would drive the user's own installed `claude` binary through the **Claude Agent SDK**. We set it up so the session runs the full Claude Code harness:

- `pathToClaudeCodeExecutable`: the profile's `claude`
- `systemPrompt: { type: 'preset', preset: 'claude_code' }`
- `settingSources: ['user', 'project', 'local']`
- the profile's `CLAUDE_CONFIG_DIR`

We render its event stream in a new chat view inside the agent tab. Orca and T3 Code both arrived at this design independently. In practice it's the same binary, login, CLAUDE.md, skills, hooks, MCP servers and session files as the terminal, with a UI we control.

The chat view and the terminal view are two views of **one session**, with a per-tab toggle and chat as the default. Claude Code's session file is shared, so switching to terminal closes the SDK process and runs `claude --resume <id>` in a PTY. Switching back resumes the same session in the SDK. That covers anything the TUI does and the SDK doesn't.

Every agent goes through one Orbital `AgentDriver` interface and a normalized event model. Claude uses the SDK driver. Codex uses `codex app-server`. Every other agent goes through one generic ACP driver.

## How the reference apps do it

| | Orca | T3 Code | Proposed for Orbital |
|---|---|---|---|
| Claude transport | Agent SDK `query()`, streaming input | Agent SDK `query()`, one process per thread | Agent SDK `query()` |
| Binary | user's `claude` via `pathToClaudeCodeExecutable`, bundled one excluded | user's `claude` by default | profile's `execPath` (already resolved by `agents/executable.ts`) |
| Real-harness settings | `claude_code` preset and all setting sources | same | same |
| Auth | strips API-key/token env vars so the CLI's own OAuth login is used; one config dir per account | user's `claude auth login`, `CLAUDE_CONFIG_DIR` per account; API key optional | same as Orca. Orbital profiles already map to `CLAUDE_CONFIG_DIR`. Optional API key per profile |
| Permissions | `canUseTool` → cards; AskUserQuestion / ExitPlanMode become cards | same | same |
| Second mode | terminal-backed chat: tails the transcript JSONL, hooks POST to Orca, sends input as keystrokes | none | not built. Use **one session, two views** instead (see below) |
| Markdown | react-markdown + remark-gfm + sanitize + Shiki + KaTeX | WASM renderer + `@pierre/diffs` | existing `marked` + `markdownCode` (Shiki, mermaid) + `markdownAssets`, plus **DOMPurify** |
| Artifacts | skill tells Claude to write HTML to a scratch dir and emit `::orca-visual{file=…}`; shown in a sandboxed iframe | injected HTTP MCP server with `html_render` / `html_preview` tools; shown in an iframe | injected **Orbital MCP server** (structured tools), shown in a sandboxed iframe or a side pane |
| Codex | `codex app-server` | `codex app-server` | `codex app-server` |
| Others | ~18 over ACP | capability-gated providers | ACP driver |
| State | per-conversation stores | SQLite event log + projections, served over WebSocket | append-only per-tab event log in main: snapshot + seq tail (fits the remote-access design) |

Screenshots: [Orca chat or terminal](screenshots/orca-chat-or-terminal.jpg) · [Orca hero](screenshots/orca-hero.jpg) · [T3 Code desktop](screenshots/t3code-app-desktop.webp) · [Vibe Kanban](screenshots/vibe-kanban-workspace.png) · [claudecodeui](screenshots/claudecodeui-desktop-main.png)

## The subscription question

From [legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance) (fetched 2026-11-25, checked by hand):

> Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow.

> Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription…

The Agent SDK overview adds: *"Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."*

We follow the internal *Building on Claude Code: an integration guide* (terms checked 2026-10-23, kept outside this repo). Read with the quotes above, it settles the question:

- **Personal use.** Running the user's own installed `claude` with their own subscription is ordinary individual use, and that's fine.
- **Open source or shared builds.** Orbital is MIT-licensed and published, so this case applies. Driving the user's unmodified `claude`, signed in through Claude Code's own `/login`, is a recognized second mode. It sits in a gray area. These conditions apply:
  - **The API key path is first-class**, not a fallback.
  - **Orbital never presents subscription use as its own login feature.** The setup screen only checks the result of `claude auth status`, and shows the command to run or opens a terminal tab for it.
  - **Asking Anthropic is optional,** only if it matters to the project. It no longer blocks anything.
- **Never, in any build.** No claude.ai login UI or webview, no reading `.credentials.json` or token files, no storing or passing `CLAUDE_CODE_OAUTH_TOKEN`, no bundled key, no proxying through an Orbital account.

The SDK path in this proposal meets all of that: the user's own unmodified binary, Claude Code's own login, Orbital touching no credentials, and an API key as an equal choice. Keeping the terminal view one click away remains good UX, but it's no longer what keeps us within the terms.

The guide's "isolate every call" baseline (`settingSources: []`, `tools: []`, an empty cwd) is meant for embedded calls over app data. Orbital's chat runs a coding agent in the user's own repo, so we deliberately load the full harness: `claude_code` preset, all setting sources, the default tools, and a real cwd. That's the whole point of the feature, and it's the same context the terminal tab already gets. We apply the isolated baseline to any **one-shot** Orbital calls, such as naming a tab or summarizing a task.

If Anthropic's terms ever close the SDK path, there's a fallback that stays clearly allowed. The TUI keeps running in a PTY, and an **Orbital mod** feeds the chat view. Mods run inside the real TUI process. They see each saved row (prompt, response block, tool result) through `session.append`, can `$.http.fetch` to a localhost endpoint, and can `$.prompt.submit`. That gives us a rendered mirror plus prompt injection with no keystroke hacking. The limits: no token streaming (whole blocks only), and the permission prompt itself stays in the TUI. It's the same event model, just a different driver, so the UI work carries over.

## Engineering rules (from the integration guide)

These go into `ClaudeSdkDriver` and the settings UI from day one:

- **SDK loading and the binary**
  - The SDK lives only in the main process. Orbital's main bundle is CommonJS (no `"type": "module"`), and the SDK is ESM-only, so load it with `await import('@anthropic-ai/claude-agent-sdk')`.
  - **Don't ship a CLI.** Exclude the SDK's per-platform binary packages. The guide shows pnpm overrides. Orbital uses npm, so in the spike check whether npm `overrides` can drop them, or exclude them from `electron-builder.yml` `files`.
  - Always set `pathToClaudeCodeExecutable` to the profile's resolved `execPath`.
- **Windows.** Prefer `claude.exe`. If only a `.cmd` shim exists, supply `spawnClaudeCodeProcess` that runs it via `cmd.exe /d /s /c` with careful quoting and `windowsHide: true`. `agents/executable.ts` already knows about shims.
- **Env**
  - Build a **fresh env object for every query** as `{ ...process.env, CLAUDE_CONFIG_DIR, ...profile.env, ...orbitalVars }`. `env` replaces the child's environment rather than merging, and the SDK mutates the object.
  - Tag traffic with `CLAUDE_AGENT_SDK_CLIENT_APP=orbital/<version>`.
- **Never `--bare`.**
- **Argv safety.** Check model and effort values against `^[A-Za-z0-9][\w.:\-[\]]*$` before they become flags.
- **Narrow IPC.** Expose only `chatSend`, `chatInterrupt`, `chatRespond` and similar. Never a generic "run Claude with these options" channel.
- **API keys**
  - Per profile. Accept only `sk-ant-api…`. **Reject `sk-ant-oat…`** with an explanation.
  - Encrypt with Electron `safeStorage` (not used in Orbital yet). The renderer only ever sees "set" plus the last four characters.
  - When a key is set, say so in the UI, and name it in auth errors.
- **Billing display.** Read `authMethod` from `claude auth status`. On a subscription (`claude.ai`), label `total_cost_usd` as an API-price estimate, or hide it.
- **Setup check per profile.** Run `claude --version`, then `claude auth status`, then a tiny real call on a cheap model. Keep the chat view disabled, with a clear reason, until it passes.
- **Errors by what the user must do.** Use the SDK's `error` field and `api_error_status`, with stderr only as a last resort. The buckets are missing, logged out, rate-limited (wait/retry), timeout and failed (stderr excerpt).
- **Sessions.** `persistSession: true`. If a resume fails with "no conversation found", drop the id and start fresh.
- **Untrusted output.** Sanitize rendered markdown (DOMPurify). HTML artifacts go only in the sandboxed iframe, never into the app DOM.
- **Testability.** Inject `query` and the spawn function, so driver tests feed fake message streams.
- **Branding.** The feature is called something like "Chat", not "Claude Code …". No Claude Code look-alike visuals. Docs say Orbital *uses* Claude Code and needs the user's own install and login, or their own API key.

## Architecture

```
renderer (React)                         main (Electron)
┌──────────────────────────┐   contract  ┌───────────────────────────────────────┐
│ AgentTab                 │  invoke/evt │ ChatSessionService (per tab)          │
│ ├─ view: chat | terminal │◄───────────►│ ├─ event log (seq, SQLite)            │
│ ├─ ChatView              │  snapshot + │ ├─ status → status.ts (no hooks)      │
│ │  ├─ MessageBlock (md)  │  seq tail   │ └─ AgentDriver                        │
│ │  ├─ ToolCard / Diff    │             │     ├─ ClaudeSdkDriver ──► user's     │
│ │  ├─ PermissionCard     │             │     │    `claude` (stream-json)       │
│ │  ├─ PlanCard / Todo    │             │     ├─ CodexAppServerDriver ──► codex │
│ │  └─ ArtifactFrame      │             │     ├─ AcpDriver ──► gemini/cursor/…  │
│ └─ TerminalTab (xterm)   │             │     └─ (fallback) ClaudeModDriver     │
│ SidePane: artifact/file  │             │ OrbitalMcpServer (http, per session)  │
└──────────────────────────┘             └───────────────────────────────────────┘
```

### Driver interface

```ts
interface AgentDriver {
  readonly capabilities: {
    streaming: boolean; images: boolean; permissions: boolean; planMode: boolean
    interrupt: boolean; resume: boolean; fork: boolean; setModel: boolean
    slashCommands: boolean; terminalView: boolean   // can the same session open in a PTY?
  }
  start(opts: { cwd: string; sessionId?: string; profile: AgentConfig; env: Env; mcp: McpServerConfig[] }): Promise<void>
  send(input: { text: string; images?: ImageRef[]; files?: string[] }): void
  interrupt(): Promise<void>
  respond(requestId: string, answer: PermissionAnswer | QuestionAnswer): void
  setModel?(id: string): Promise<void>
  setPermissionMode?(mode: PermissionMode): Promise<void>
  commands?(): Promise<SlashCommand[]>
  stop(): Promise<void>
  on(listener: (e: AgentEvent) => void): () => void
}
```

### Event model

The full proposal, with an SDK / app-server / ACP mapping table, is in [multi-agent-protocols.md §5](multi-agent-protocols.md#5-recommended-normalized-event-model). The core idea, taken from T3 Code, is to **upsert whole items by id** rather than emit fine-grained deltas. That keeps replay, remote clients and remounts simple.

```ts
type AgentEvent =
  | { t: 'session'; state: 'starting' | 'ready' | 'ended'; sessionId: string; model?: string }
  | { t: 'turn'; turnId: string; state: 'running' | 'done' | 'interrupted' | 'error'; usage?: Usage }
  | { t: 'item'; item: TurnItem }            // upsert by item.id
  | { t: 'delta'; itemId: string; text: string } // streaming text/thinking, folded into item
  | { t: 'request'; req: PermissionRequest | QuestionRequest | PlanApproval }
  | { t: 'notice'; level: 'info' | 'warn' | 'error'; text: string }

type TurnItem =
  | { kind: 'user'; id: string; text: string; images?: ImageRef[] }
  | { kind: 'assistant'; id: string; markdown: string; final: boolean }
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'tool'; id: string; tool: string; toolKind: 'read'|'edit'|'exec'|'search'|'fetch'|'mcp'|'other'
      status: 'pending'|'running'|'ok'|'error'; input: unknown; output?: ToolOutput; diff?: FileDiff }
  | { kind: 'plan'; id: string; entries: { text: string; status: 'pending'|'active'|'done' }[] }
  | { kind: 'subagent'; id: string; title: string; items: string[] }
  | { kind: 'artifact'; id: string; title: string; source: { html: string } | { file: string } | { url: string } }
```

## How the user's goals map to the pieces

| Goal | How |
|---|---|
| Formatted markdown | `marked` per **completed** block (memoized). Only the streaming tail re-parses. `enhanceMarkdownCode` for Shiki and mermaid. DOMPurify before injecting. |
| Images | Inbound: paste or drag into the composer, sent to the SDK as base64 image blocks. Outbound: relative image links resolved through `resolveMarkdownImages`. Read-tool results on image files render as thumbnails. |
| Links | `http(s)` opens an Orbital browser tab; modifier-click opens externally. claude.ai artifact links open in a browser tab. |
| File references | Linkify `path`, `path:line` and `path:line:col` after a batched existence check over IPC (Orca's approach). Clicking opens the editor tab at that line. Edit/Write tool cards render through the existing `DiffView`. |
| Artifacts inline or to the side | Orbital injects a per-session HTTP MCP server (T3's pattern) with `show_artifact({ title, html? , file? , url? })` and `open_file({ path, line? })`. The tool result becomes an `artifact` item, shown inline in a sandboxed iframe (strict CSP, no same-origin, theme vars injected) with "Open beside", which docks it in a side pane. A small bundled skill tells Claude when to use it. A structured tool beats Orca's text directive because there's nothing to parse and it works for any MCP-capable agent. |
| Still Claude Code | Same binary, preset, setting sources and config dir. Hooks still fire, so either set `ORBITAL_TERMINAL_ID` in the SDK child env or tag hook events from chat tabs and let the driver's events own status. |
| Other agents | Codex and ACP drivers emit the same events. The UI only checks `capabilities`, never the agent's name. |

## What it looks like in Orbital's code

From [orbital-integration-points.md](orbital-integration-points.md):

1. **Session spec.** Factor the part of `spawnAgent` before `terminals.prepare` (profile, env layering, briefing, add-dirs, session id) into a pure `resolveAgentSession()` that both the PTY path and the chat path call.
2. **Tab.** Add `view: 'terminal' | 'chat'` to agent-tab `TabConfig` rather than a new `TabType`. It persists as JSON with no migration. The toggle swaps in place (see Decisions). `isPtyTabType` splits into `ownsPty(tab)` and `hasAgentStatus(tab)`.
3. **Service.** Add `src/main/services/agents/chat/` with `ChatSessionService`, the drivers, an event log (new `chat_events` table: `tab_id, seq, event_json`), and `OrbitalMcpServer`.
4. **Contract.** Add `chatSend`, `chatInterrupt`, `chatRespond`, `chatSetModel`, `chatSnapshot(tabId) → { items, seq }` and `evtChatEvent { tabId, seq, event }`. Add a renderer fan-out cloned from `lib/terminalStream.ts`. Remote access forwards all of this automatically.
5. **Renderer.** Add `components/body/chat/` with `ChatView`, `MessageBlock`, `ToolCard`, `PermissionCard`, `PlanCard`, `ArtifactFrame`, `Composer` (slash-command menu from `driver.commands()`, @-file mentions via the existing ripgrep search) and a Zustand slice per tab.
6. **Status.** The driver's events go straight to `statusReported`: a running turn is `working`, a pending request is `needs_attention`, a finished turn is `idle`.

## Phases

0. **Spike (1–2 days).** Run `ClaudeSdkDriver` headless in main, logging events. Verify:
   - subscription auth through the profile's `execPath` and `CLAUDE_CONFIG_DIR`, with a fresh env per query
   - lazy ESM import from the CommonJS main bundle
   - Windows `.cmd` shim handling through `spawnClaudeCodeProcess`
   - that excluding the SDK's platform binaries works under npm and electron-builder
   - the SDK version against the user's auto-updating CLI version
   - that `--resume` in a PTY picks up an SDK-created session and vice versa
   - parsing `claude auth status` JSON for `authMethod`
1. **Chat MVP.** Per-profile setup check and API-key setting (safeStorage), streaming markdown, collapsed tool cards, permission cards, interrupt, resume, model and permission-mode pickers, status integration, in-place chat/terminal toggle with the session-ownership lock, chat as the default view.
2. **Rich content.** DiffView for edits, file-ref linking, image paste in and render out, AskUserQuestion / plan / todo cards, subagent grouping, slash-command menu, usage meter.
3. **Artifacts.** `OrbitalMcpServer`, artifact iframe and side pane, the bundled skill, and "Publish to claude.ai" through the Claude session's own tooling.
4. **Other agents.** `CodexAppServerDriver` (generate types with `codex app-server generate-ts`), then `AcpDriver` with fs and terminal capabilities backed by Orbital's node-pty.
5. **Remote and polish.** Snapshot + seq over the remote-access transport, history hydration from the transcript for sessions started in the terminal, search within a conversation.

## Risks

- **Policy.** Settled for now by the integration guide (see above). Re-read the linked terms before each public release, and keep the mod driver in mind as the fallback.
- **SDK/CLI version drift.** The SDK pins a CLI version, but we point it at the user's auto-updating binary, so the control protocol could drift. Orca pins the SDK and accepts this risk. We should check `claude --version` at spawn, warn on a large gap, and offer the SDK's bundled binary in API-key mode.
- **`--bare` becoming the default for `-p`.** The docs say this is coming, and `--bare` skips OAuth. The SDK passes explicit flags, so watch the SDK changelog.
- **Transcript format is internal.** Use it only for best-effort history of terminal-born sessions. Live data comes from the driver.
- **Scope creep.** Orca's chat code is over 200k lines. Keep phase 1 small, reuse Orbital's existing markdown, diff and editor pieces, and let the terminal view cover the long tail.

## Decisions (2026-11-25)

1. **Per-tab toggle, swapped in place.** Agent tabs carry `view: 'chat' | 'terminal'`, and the user can flip it at any time on the same session. The swap works like this:
   - **One owner at a time.** `ChatSessionService` holds a per-session lock, so the SDK process and the PTY never both have the session open.
   - **Chat → terminal.** If a turn is running or a request is pending, ask "Interrupt and switch?" first. Then `interrupt()`, wait for the result message, close the query and confirm the child has exited. Then `startPtyTab` with `--resume <id>`.
   - **Terminal → chat.** If the TUI is mid-turn (status `working` or `needs_attention`), ask first. Then end the PTY, wait for its exit, and start the SDK query with `resume: <id>`.
   - **History.** On entering chat, rebuild history from the session transcript (best effort), so turns taken in the terminal show up. Leaving chat keeps its event log for the next return.
   - **PTY plumbing checks the view.** Split `isPtyTabType()` into `ownsPty(tab)` (agent tab whose view is terminal) and `hasAgentStatus(tab)`, across its 11 call sites. Boot resume branches on `view`.
2. **New Claude tabs default to chat.** If a profile's setup check fails (no CLI, not logged in), or the agent's driver has no chat support, the tab opens in terminal and says why. A setting can change the default.
3. **Artifacts stay local, with an option to publish to claude.ai.** Artifacts render from local files in the sandboxed frame or side pane. "Publish" is an explicit per-artifact action. **Orbital must not call claude.ai itself**, because that would mean handling the user's claude.ai credentials. Instead, the action asks the Claude session to publish through Claude Code's own tooling and auth, using a fixed instruction that names the artifact file. The returned link is stored on the artifact item. It works only on subscription profiles where Claude Code has that capability; otherwise the button is hidden. Check that capability in phase 3.

Out of scope for now: Claude Code Remote Control from the chat view. The terminal view still supports it as it does today.
