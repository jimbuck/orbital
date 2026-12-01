# T3 Code (pingdotgg/t3code)

- Repo: https://github.com/pingdotgg/t3code
- Commit studied: `dc5ae5ce632b47ece3faee01b46bd226911bd2e6` (2026-11-25). Latest release at that time: `v0.1.12`.
- License: MIT for source (`LICENSE`, "Copyright (c) 2026 T3 Tools Inc."). The README and `TRADEMARK.md` reserve the name, logos and icons. A fork must rebrand and say it is unofficial.
- Method: a shallow clone, read only. Nothing was installed or run. Paths below are relative to the repo root.

## Overview

T3 Code calls itself "the open-source control plane for coding agents". It does not emulate a terminal. A long-lived **server** (`apps/server`, Node, written with Effect) owns the agent processes, git, worktrees, checkpoints, terminals and a SQLite event store. **Clients** talk to it over an authenticated WebSocket RPC: the web app (`apps/web`, React), the Electron desktop app (`apps/desktop`, which forks the bundled server as a child process with `ELECTRON_RUN_AS_NODE=1`, see `apps/desktop/src/backend/DesktopBackendConfiguration.ts`), and iOS/Android apps (`apps/mobile`).

Each agent sits behind a provider adapter. The adapter turns the agent's native protocol into one normalized event and turn-item model, and every client renders that model. **The Claude TUI is never shown.** Claude Code runs headless through `@anthropic-ai/claude-agent-sdk`, and T3 renders everything itself.

![T3 Code desktop with a finished Claude thread, plus the phone app approving a Codex command](screenshots/t3code-hero.webp)

![Desktop: a thread running 4 subagents on different providers, with a lineage panel](screenshots/t3code-app-desktop.webp)

![Social card: thread view with the side diff panel](screenshots/t3code-social-card.webp)

## Feature set (README + `docs/user/*`)

- Providers: Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any ACP agent (`docs/user/providers-acp.md`). You can switch model or provider partway through a thread through a "handoff" (a context summary), and one agent can delegate to another (`delegate_task`).
- "Your subscriptions. T3 Code does not resell tokens. It drives the agents you are already signed in to." (README)
- Desktop, web (app.t3.codes) and mobile all share one server. Remote access works over LAN pairing, Tailscale or "T3 Connect" relay (`docs/user/remote-access.md`).
- Git: a thread can have its own worktree. There is a diff review panel, plus commit, push and open-PR buttons. GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo and others are supported (`packages/source-control-*`).
- Checkpoints are hidden git refs (`refs/t3/orchestration-v2/checkpoints`, `apps/server/src/orchestration-v2/CheckpointService.ts:37`). They drive per-turn diffs and restore/rollback.
- Permission modes: Supervised, auto-accept edits, auto and full access (`docs/user/permission-modes.md`). There is also plan mode with proposed-plan cards.
- Steering: you can send while a turn runs. Queued messages and a stash are supported.
- Composer: `@` for files, `$` for skills, `/` for commands. Image, PDF and file attachments. Voice input.
- "Visual replies": the agent publishes a self-contained HTML page that renders inline in the thread above its reply (`docs/user/html-renders.md`). MCP Apps render inline under the tool call.
- Built-in terminal drawer (server-side `node-pty`, client renders through libghostty-vt compiled to WASM). Built-in browser preview with agent automation tools. Device tools (iOS and Android simulators).
- Usage-limit display, idle compaction, scheduled tasks, workflows, triage, secrets (1Password), and an MCP server that outside agents can use (`docs/user/outside-agents.md`).

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>apps/web React]
    D[Electron desktop<br/>apps/desktop]
    M[iOS / Android<br/>apps/mobile]
  end
  CR[packages/client-runtime<br/>shared connection + domain state]
  W & D & M --> CR
  CR <-- "WebSocket, effect/rpc JSON<br/>(contracts = wire types)" --> WS[apps/server/src/ws.ts]

  subgraph Server[apps/server - one per machine/environment]
    WS --> ORCH[Orchestrator<br/>commands -> events, no I/O]
    ORCH --> SINK[EventSink<br/>events + projections + receipts + outbox<br/>in ONE SQLite tx]
    SINK --> EW[EffectWorker<br/>runs outbox side effects]
    EW --> PSM[ProviderSessionManager / TurnStart / TurnControl]
    PSM --> REG[ProviderAdapterRegistry]
    REG --> CA[ClaudeAdapterV2]
    REG --> XA[CodexAdapterV2]
    REG --> AA[ACP / OpenCode / Cursor / ... adapters]
    ING[ProviderEventIngestor] --> ORCH
    CA & XA & AA -- ProviderAdapterV2Event stream --> ING
    MCP[T3 MCP HTTP server<br/>html_render, send_to_user, preview_*, delegate_task...]
    PTY[terminal/ node-pty]
    GIT[vcs/ + checkpointing/]
  end

  CA -- "query() from @anthropic-ai/claude-agent-sdk<br/>spawns user's `claude` binary (stream-json over stdio)" --> CC[(Claude Code CLI)]
  XA -- "JSON-RPC over stdio<br/>`codex app-server`" --> CX[(Codex CLI)]
  CC -- "mcpServers: t3-code (http)" --> MCP
  CX -- MCP --> MCP
```

Key rules from `docs/internals/01_architecture.md`:

- The orchestrator serialises commands and decides events without doing I/O. `EventSink` commits the events, persisted projections, command receipts and outbox effects in one database transaction, then notifies subscribers. `EffectWorker` runs the side effects (start a provider turn, capture a checkpoint) after the commit and feeds the results back as commands. "A command acknowledgement therefore means intent committed, not that provider ... work finished."
- The event log keeps only a bounded replay window. **Projections are the source of truth**, so this is not pure event sourcing.
- A provider turn ending (`completed`) and the follow-up work settling (checkpoint, diff, PR sync) are separate milestones.
- Persistence is SQLite through `node:sqlite` (`apps/server/src/persistence/Sqlite.ts`, `OrchestrationEventStore.ts`, `Migrations/`).
- Transport is `effect/rpc` over WebSocket with JSON serialisation (`apps/server/src/ws.ts:3858`, `RpcServer.makeProtocolWithHttpEffectWebsocket`, `RpcSerialization.layerJson`). Wire types live in `packages/contracts`. Unpersisted deltas (`command_output.delta`, streaming text) go only to clients that are showing that row.

## Provider abstraction

Interface: `packages/provider-core/src/server/ProviderAdapter.ts`. An adapter declares **capabilities** and opens a **session runtime**. Orchestration branches on capabilities, never on provider names (`docs/internals/03_providers.md`).

```ts
// packages/provider-core/src/server/ProviderAdapter.ts (abridged)
class ProviderAdapterV2 { getCapabilities(); planSelectionTransition(); openSession(input) }

interface ProviderAdapterV2SessionRuntime {
  events: Stream<ProviderAdapterV2Event>;
  ensureThread(input); resumeThread(input); injectHistory?(input);
  startTurn(input); resumeTurn?(input); compactThread?(input);
  steerTurn(input); interruptTurn(input);
  applyModelSelection?(input); applyThreadTitle?(input);
  respondToRuntimeRequest(input);          // approvals + questions
  readThreadSnapshot(input); rollbackThread(input); forkThread(input);
  stopTask?/stopSubagent?/unloadThread?/mcpApps?/mcpSignIn?/uploadFeedback? ...
}
```

### Normalized event stream (`ProviderAdapterV2Event`)

The `type` values are `app_thread.created`, `provider_session.updated`, `provider_thread.updated`, `thread_model_selection.updated`, `provider_turn.updated`, `node.updated` (the execution tree: root run, subagent, tool), `subagent.updated`, `message.updated`, **`turn_item.updated`**, `steer.updated` (pending, completed or cancelled), `background_work.updated`/`.lost`, `command_output.delta` (not persisted), `prompt_suggestion.updated`, `runtime_request.updated` (an approval or question), `plan.updated`, and `turn.terminal` (completed, interrupted, cancelled, or failed with a `failure`/`retry`).

Adapters are idempotent: each emits the full current state of an entity (`*.updated`), not patches. Streaming text goes through delta coalescers (`Adapters/ProviderTextDeltaCoalescer.ts`) and is finalised in `turn_item.updated`.

### Turn items (`OrchestrationV2TurnItem`, `packages/contracts/src/orchestrationV2.ts:1907`)

This is what the UI renders. Every item shares base fields (`id, threadId, runId, nodeId, providerThreadId, providerTurnId, nativeItemRef, parentItemId, ordinal, status, title, startedAt, completedAt, toolSurface, toolIcon, toolSource`). It is a discriminated union on `type`:

| type | key fields |
|---|---|
| `user_message` | `text, attachments, inputIntent, modelSwitch?` |
| `assistant_message` | `text, streaming, phase?, delivery?: "async", attachments?` |
| `reasoning` | `text, streaming` |
| `proposed_plan` | `planId, markdown, streaming` |
| `todo_list` | `planId, steps[], explanation?` |
| `user_input_request` | `requestId, questions[]` (from AskUserQuestion) |
| `approval_request` | a runtime-request-backed approval card |
| `file_change` | `fileName, additions, deletions, diffStr?, oldStr?, newStr?, changes[]` |
| `command_execution` | `input, output?, exitCode?, outputIndicatesFailure?, monitor?` |
| `file_search`, `web_search` | pattern / results |
| `dynamic_tool` | `toolName, input, output, viewedImagePath?` (MCP and other tools) |
| `subagent` | `subagentId, origin, driver, childThreadId, prompt, progress, result` |
| `checkpoint`, `compaction`, `handoff`, `fork`, `thread_created` | lifecycle markers |
| `run_interrupt_request/result`, `system_notice`, `error`, `notification` | status rows |
| secret / link / feedback requests | the agent asks the user for a secret, a link or feedback |

`OrchestrationV2RuntimeRequest` (line 1415) models approvals and questions: `kind` (command, file read, file change, `user_input`, `dynamic_tool_call`, `auth_refresh`), `status`, `responseCapability: live | message | not_resumable`, `decision`, `answers`.

The capabilities struct (line 431) has these groups: `sessions, threads, turns, streaming, tools, approvals, planning, subagents, context, checkpointing, identity, runtimePolicy`. Claude's values are in `ClaudeProviderCapabilitiesV2` in `ClaudeAdapterV2.ts`: rollback, fork, interrupt, native resume, active steering and queued messages are all true. `streamsToolOutput` is false.

## Claude Code integration (in detail)

**Method: the official `@anthropic-ai/claude-agent-sdk` `query()` (`"^0.3.321"` in `apps/server/package.json`), pointed at the user's installed `claude` binary.** T3 does not drive a PTY, call `claude -p` directly, or use the raw API. The SDK spawns the CLI and speaks its stream-json protocol over stdio. Main file: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (15,620 lines).

### Launch

`makeClaudeQueryOptions()` (around line 2523) builds the SDK options. Abridged:

```ts
const options: ClaudeAgentSdkQueryOptions = {
  model: compiledSelection.apiModelId,
  tools: claudeAgentSdkQueryToolsForSdk(selectedTools),     // CLAUDE_CODE_PRESET_TOOLS
  permissionMode: ... ?? input.permissionMode ?? "default",
  includePartialMessages: true,                              // token streaming
  promptSuggestions: ...,
  effort: ...,
  ...(input.resume ? { resume: nativeThreadId } : { sessionId: nativeThreadId }),
  ...(resumeSessionAt ? { resumeSessionAt } : {}),           // rollback/truncate
  canUseTool, onUserDialog, onElicitation,                   // approvals + questions
  thinking: { type: "adaptive", display: "summarized" },
  pathToClaudeCodeExecutable: input.settings.binaryPath,     // default "claude"
  env: input.environment,                                    // CLAUDE_CONFIG_DIR etc.
  mcpServers: { "t3-code": { type: "http", url, headers: { Authorization } } },
  systemPrompt: { type: "preset", preset: "claude_code", append: runtimeInstructions + T3 tool instructions },
  hooks: { SubagentStart: [...], Stop: [...] },
  plugins: [...--plugin-dir], extraArgs: { ...other launch args, "thinking-display": "summarized" },
  additionalDirectories: [cwd, ...extraRoots, attachmentsDir],
  cwd,
};
```

- Settings sources: `["user","project","local"]`, or `["project","local"]` when a custom config dir is used (line 6057). The user's CLAUDE.md, settings, skills and plugins therefore apply.
- Spawning: they pass a custom `spawnClaudeCodeProcess` (line 1808) so they can own process groups, track descendants and tail stderr. On Windows they use `SpawnWorker.spawnPiped`. `Drivers/ClaudeExecutable.ts` resolves Windows `.cmd` shims to the real `claude.exe` because "the SDK skips shell and PATH/PATHEXT lookup".
- MCP credentials go through `setMcpServers()` after `initializationResult()` "to keep them out of SDK argv" (lines 1701, 1867).
- On resume they set `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` and `CLAUDE_CODE_RESUME_REASON=user_resume` (line 1730).

### Input (streaming input mode)

The prompt is an `effect` `Queue<SDKUserMessage>` turned into an async stream (line 1694). Each turn, steer or queued message is offered into that same long-lived query. The user content blocks are built around line 3500:

- images → `{type:"image", source:{type:"base64", media_type, data}}`
- PDFs → `{type:"document", source:{type:"base64", media_type:"application/pdf"}}` with a page and byte budget
- other files → their paths are added to the text (attachments stay in an `attachmentsDir` outside the workspace, which is granted through `additionalDirectories`)
- `priority` and `uuid` on the `SDKUserMessage` are used for steering

### Output parsing

`stream_event` partial messages are mapped to items around line 11360. On `message_start` they record usage. `content_block_start`/`content_block_delta` with `thinking`/`thinking_delta` feed reasoning deltas, and `text`/`text_delta` feed assistant deltas. Item ids are `${messageId}:text:${index}`. Full `assistant`/`user`/`result`/`system` messages finalise items, tool calls, token usage and rate-limit info (`ClaudeTurnTokenUsage.ts`, `claudeUsageLimits.ts`).

### Approvals, questions, plan mode

`canUseTool` (line 12887) is installed in every mode because AskUserQuestion and ExitPlanMode need it:

- `AskUserQuestion` → emits `node.updated`, `runtime_request.updated` (kind `user_input`) and `turn_item.updated` (`user_input_request`), then waits on a `Deferred` until the client answers.
- `ExitPlanMode` → the plan markdown becomes a `proposed_plan` item, and the call is **denied** with "The client captured your proposed plan. Stop here and wait for the user's feedback...". Plan mode is the SDK's native `permissionMode: "plan"`.
- Other tools → allowed when no approval is needed. Otherwise a `runtime_request` approval card is shown and the user's decision becomes `PermissionResult` `allow`/`deny`. Claude's own dangerous-`rm` refusals in bypass mode are passed back with an explanatory deny message.
- The mapping from runtime mode to Claude permission mode is in `permissionModeForClaudeRuntimePolicy` (line 3706). approval-required → `default`, auto-accept-edits → `acceptEdits`, auto → `auto`, full-access → `bypassPermissions` (with `allowDangerouslySkipPermissions`), plan → `plan`, read-only sandbox → `dontAsk` plus a read-only tool list. It downgrades when the user's managed settings disable bypass or auto.
- Mid-session changes go through `queryRuntime.setPermissionMode()` and `setModel()` (lines 2020, 2050).

### Interrupt, resume, rollback, fork

- Interrupt calls `queryRuntime.interrupt()` (line 2180). The docs warn against an "early Stop": wait for the provider's turn-started signal before cancelling.
- Resume: T3 chooses the Claude `sessionId` up front, so the native session id is known. Later processes pass `resume: <id>`. Before resuming, a worker reads history with `getSessionMessages` (line 1707, `claudeHistoryWorker.ts`) to choose `resumeSessionAt`.
- Rollback (`rollbackThread`) closes the live query and restarts it with `resumeSessionAt = <message uuid>`, which truncates the conversation. Rolling back to the start allocates a fresh session id. Files are restored separately from the git checkpoint refs, and a revert is rejected if the conversation cannot be rolled back.
- Fork uses the SDK `forkSession()` (line 2231).

### T3's own MCP server

Every Claude session gets `mcpServers["t3-code"]`, an HTTP MCP endpoint on the T3 server with a per-session bearer header (around line 2858; tools in `apps/server/src/mcp/toolkits/*`). This is how the rich features reach the agent:

- `html_render` / `html_preview` (`toolkits/html/tools.ts`): "Show a finished HTML page (chart, diagram, mockup) inline in this thread, above your final reply". `html_preview` returns a headless-Chrome screenshot so the agent can check its page before publishing. **This is T3's artifact mechanism.**
- `send_to_user` (`toolkits/message`): mid-turn text the user must read in full.
- `preview_*` (drive the built-in browser), `device_*`, `delegate_task`, `schedule_task`, PR and issue tools, `request_secret`, `rename`, and others.
- The system prompt append explains these tools (`CLAUDE_SEND_TO_USER_INSTRUCTIONS`, `T3_CODE_ORCHESTRATION_INSTRUCTIONS`).

## Codex integration

**Confirmed: `codex app-server` over stdio JSON-RPC.**

- Launch args: `apps/server/src/provider/codexLaunchArgs.ts`, `codexAppServerArgs = ["app-server", "-c", "thread_unload_delay_secs=0", ...userArgs]`.
- Typed client: `packages/effect-codex-app-server`. Its schemas are generated from `openai/codex` `codex-rs/app-server-protocol` JSON schema at a pinned upstream ref (`scripts/generate.ts`, `UPSTREAM_REF = "687a119f..."`). Output is in `src/_generated/{schema,meta,namespaces}.gen.ts`, and `src/_internal/stdio.ts` handles the child stdio.
- Adapter: `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts` (9,659 lines).
  - Methods it calls: `thread/start` (line 8450), `thread/resume`, `turn/start` (8069), `turn/interrupt`.
  - Notifications it handles: `item/agentMessage/delta` (5238), among others.
  - Server→client requests it answers: `item/commandExecution/requestApproval` (6300), `item/fileChange/requestApproval` (6383), and MCP elicitation (`CodexMcpElicitation.ts`).
- Auth has two paths. One is the existing CLI login (`codex login`, `CODEX_HOME`). The other is a T3-managed "Connect with ChatGPT" flow that shares the ChatGPT plan (`CodexChatGptAuth.ts`, `CodexManagedTokenBroker.ts`, `docs/user/providers-codex.md`).

Other providers: generic ACP (`packages/provider-acp`, `effect-acp`), OpenCode SDK, `@cursor/sdk`, `@muse-code/sdk`, Pi and others, each in `packages/provider-*`.

## Rendering (apps/web)

- **Markdown:** this is not react-markdown. They use **`@pierre/words`**, a WASM markdown→HTML renderer from the "Pierre" project, through their own fork's tarball (`apps/web/deps/README.md`). `apps/web/src/markdown/wordsHast.ts` parses the HTML into hast. They sanitise it (`sanitizeChatHast`), run their own rehype passes (heading ids, local editor links, text direction, chip punctuation), then render with `hast-util-to-jsx-runtime` and component overrides (`components/chat/markdownRenderer.ts`). Rendered elements are cached per text (an LRU of about 500k characters). Math renders as KaTeX/SVG, Mermaid through `MarkdownMermaidCodeBlock.tsx`, and GitHub alerts and `★ Insight` callouts get their own treatment.
- **Syntax highlighting and diffs:** `@pierre/diffs` with the "highlights" WASM lexers. Their comment says these are "10-40x faster than Shiki" (`apps/web/src/lib/syntaxHighlighting.ts`). There is incremental highlighting for streaming code (`lib/incrementalHighlighting.ts`). The diff panel also uses `@pierre/diffs`.
- **File links:** `MarkdownFileLink.tsx` with `.logic.ts`. A link resolves to a workspace-relative path with `:line:col` and offers open in editor, open in the side panel, open media, or copy relative/full path (`@t3tools/shared/fileLinks`, `markdownLinks`, `codexFileCitations`). Thread links and external links have their own components.
- **Images:** `ChatMarkdownMedia.tsx` handles images in markdown, `ExpandedImageDialog.tsx` is the lightbox, and a timeline row kind `viewed-images` shows images the agent read. Tool output images are extracted through `@t3tools/shared/toolOutput` (`toolOutputImages`).
- **Timeline / work log:** `MessagesTimeline.tsx` is virtualised with `@legendapp/list`. Row kinds (`MessagesTimeline.logic.ts:521`): `message`, `work` (grouped tool rows), `work-live`, `working`, `thinking`, `work-toggle`, `turn-fold`/`attempt-fold`, `context-compaction`, `proposed-plan`, `html-render`, `mcp-app`, `event`, `assistant-meta`, `viewed-images`, `worktree-setup`. In the screenshots, tool work collapses behind "Worked for 2m 14s >" and only the final answer stays expanded. The changed-files summary links to the diff.
- **Artifacts:** `HtmlRenderFrame.tsx` and `HtmlRenderDialog.tsx` show a sandboxed iframe that follows the theme, with expand and zoom. `McpAppFrame.tsx` hosts MCP Apps (ext-apps standard).
- Composer: TipTap editor. UI primitives: base-ui with shadcn-style components. State: Zustand plus `@effect/atom-react`. Terminal: libghostty-vt as WASM (`apps/web/scripts/build-libghostty-wasm.sh`) on top of server-side `node-pty` (`apps/server/src/terminal/NodePtyAdapter.ts`).

## Auth and ToS

- **Claude uses the user's own Claude Code login.** `docs/user/providers-claude.md` says: "T3 Code uses Claude Code's login and configuration." The README tells users to run `claude auth login`. Multiple accounts work by setting `CLAUDE_CONFIG_DIR` per provider instance. An API key, OpenRouter or another router is optional, set through per-instance environment variables (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`).
- Auth status comes from the SDK's initialize result `account` fields (`email, subscriptionType, tokenSource, apiKeySource, apiProvider`) in `apps/server/src/provider/ClaudeProvider.ts` (lines 114–225 and 588). The UI shows the plan label (Pro/Max and so on). This is a passive probe that never starts a login.
- `CLAUDE_CODE_OAUTH_TOKEN` appears only in `Drivers/ClaudeSkills.ts` and its test. T3 does not mint or store Claude OAuth tokens. The docs mention `claude setup-token` tokens as a valid instance type (they don't get Claude in Chrome).
- ToS, `docs/user/faq.md`: "Will I get banned for using my subscription? No. We work with all of the labs and T3 Code is within the TOS of Claude Code, Codex, and Google Antigravity." The FAQ also says T3 avoids multi-account auto-switching because "we are risking TOS bans for our users".
- The FAQ also notes that Anthropic's 5-hour meter once charged Agent SDK usage at about 1.7x the rate of using Claude Code directly. It says this was fixed "Since v0.1.7", with tracking issue #24649. The code-level change was not found.
- No Anthropic statement endorsing third-party subscription use was found in the repo. The FAQ claim is T3's own.

## What's worth stealing for Orbital

1. **Agent SDK `query()` with `pathToClaudeCodeExecutable` set to the user's `claude`, `settingSources` set to user/project/local, and the preset `claude_code` system prompt with `append`.** This runs the real harness: CLAUDE.md, skills, plugins, hooks, MCP and the subscription login. It is the integration T3 ships to production, and they claim it is within the ToS.
2. **Streaming input mode with a long-lived prompt queue** gives one process per thread, with steering through `priority`, queued messages, and `setModel`/`setPermissionMode` while running.
3. **Choose the session id up front** (`sessionId`), then use `resume` plus `resumeSessionAt` for resume and rollback, and `forkSession` for forks. Pair this with git-ref checkpoints for file state.
4. **`canUseTool` as the single approval and question hook.** It turns AskUserQuestion into a question card. For ExitPlanMode it captures the plan markdown and denies with a "wait for the user" message.
5. **Inject your own MCP server into the session** (`mcpServers` over HTTP with a bearer token) and tell the model about it through `systemPrompt.append`. Their `html_render` plus `html_preview` pair is a clean way to add artifacts: the agent previews its page with a screenshot, then publishes it inline. Orbital could expose `orbital_render`/`show_artifact` the same way.
6. **A normalized turn-item model** (the table above) and capability flags in place of provider-name checks. Upsert full entities, and send ephemeral deltas only to subscribers.
7. **Rendering details:** a parse cache per message, collapsed "Worked for Xs" work groups, file links with `:line:col` resolved against the workspace, a lightbox for images, and a sandboxed theme-following iframe for HTML artifacts.
8. Windows details that matter for Orbital: resolve `.cmd` shims to `claude.exe` (`ClaudeExecutable.ts`), spawn with `windowsHide`, and own the process tree.

## What to avoid or watch out for

- **Scale and complexity.** The Claude adapter alone is 15.6k lines of Effect-TS. A lot of it handles edge cases: held frames, subagent recovery, background tasks, compaction, usage-limit retries. Don't port it. Use it as a reference for edge cases.
- **The TUI is gone.** T3 replaces the Claude TUI completely. Things that live only in the TUI (some slash commands, `/login`, interactive pickers) need reimplementing or are missing. Orbital's value is that the xterm view still exists. A hybrid would need both a PTY session and an SDK session on the same `sessionId`, and two live writers to one transcript is not something T3 does. **Not found:** any T3 code that attaches a rich UI to an interactive `claude` TUI process.
- The custom markdown stack is a fork's WASM tarball (`@pierre/words`) and patched `@pierre/diffs`. It is fast, but it is a maintenance burden. react-markdown or remark plus Shiki is simpler for Orbital's scale.
- The bounded event log means projections cannot be rebuilt from the log. If Orbital adopts event sourcing, decide early whether to keep the full log.
- Trademark: copy patterns and code under MIT, but never the name or branding.
