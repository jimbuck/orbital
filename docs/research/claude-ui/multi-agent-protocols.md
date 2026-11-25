# Multi-agent protocols for a rich chat UI

Research for the Orbital chat UI: Claude Code comes first, but the layer under the UI should not be tied to Claude. Gathered 2026-11-25 from primary sources: protocol docs, official CLI docs, and adapter and GUI source on GitHub. Anything I couldn't verify is marked **not confirmed**.

## TL;DR

- Three structured surfaces cover almost every agent:
  1. **ACP**, the Agent Client Protocol: JSON-RPC 2.0 over stdio. It is the de facto multi-agent standard, with 52 agents in the registry.
  2. **Claude Agent SDK / `stream-json`**: Claude's native protocol. Amp and Cursor copy its shape closely.
  3. **Codex `app-server`**: JSON-RPC over JSONL, with a thread/turn/item model.
- An ACP adapter exists for both Claude and Codex, and both adapters now live under the `agentclientprotocol` GitHub org. Each one wraps the vendor's native surface: Claude's adapter wraps the Agent SDK, Codex's wraps `app-server`. So ACP is a translation layer over the native protocols, not a replacement for them.
- Recommendation for Orbital: put a **normalized event model** of our own in the main process (see §5). Drivers:
  - **Claude**: the Agent SDK directly. It has the richest surface: partial messages, `canUseTool`, hooks, and subagent attribution.
  - **Codex**: `codex app-server` directly, or `codex-acp`.
  - **Everything else**: one generic **ACP driver**. That covers Gemini CLI, Copilot CLI, Cursor (`agent acp`), OpenCode, Goose, Kiro, Qwen, Cline, Factory Droid, and more.
- ACP's update vocabulary is the best starting point for the normalized model. It already has message chunks, thought chunks, tool calls with `kind`/`status`/diff content, plans, and permission options.

---

## 1. Agent Client Protocol (ACP)

Spec: <https://agentclientprotocol.com/protocol/overview>. Page index: <https://agentclientprotocol.com/llms.txt>. Agent list: <https://agentclientprotocol.com/overview/agents>.

### Transport and lifecycle

- JSON-RPC 2.0. The agent runs as a **subprocess of the client** and talks over stdio, newline-delimited.
- File paths must be absolute and line numbers are 1-based. Custom methods start with `_`, and custom data goes in `_meta`.
- Lifecycle: `initialize`, then `authenticate` if the agent advertises methods, then `session/new` (or `session/load`), then repeated `session/prompt` calls. Each prompt streams `session/update` notifications and ends with a `stopReason`.
- Methods:
  - **Agent side**: `initialize`, `authenticate`, `session/new`, `session/prompt`, `session/cancel` (a notification). Optional: `session/load`, `session/set_mode`, `logout`.
  - **Client side**: `session/request_permission` (baseline). Optional: `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`, `elicitation/create`.
- **ACP v2 is in Preview.** It adds `session/list`, `session/resume` with replay, `session/fork`, `session/close`, `session/delete`, cursors, `idempotencyKey` on prompts, and more. See <https://agentclientprotocol.com/protocol/v2/overview>.

`initialize`. The client advertises fs, terminal, and auth capabilities. The agent answers with prompt and MCP capabilities and its `authMethods` ([initialization](https://agentclientprotocol.com/protocol/initialization)):

```json
{ "jsonrpc": "2.0", "id": 0, "method": "initialize",
  "params": { "protocolVersion": 1,
    "clientCapabilities": { "auth": { "terminal": true },
      "fs": { "readTextFile": true, "writeTextFile": true }, "terminal": true },
    "clientInfo": { "name": "my-client", "title": "My Client", "version": "1.0.0" } } }

{ "jsonrpc": "2.0", "id": 0, "result": { "protocolVersion": 1,
    "agentCapabilities": { "loadSession": true,
      "promptCapabilities": { "image": true, "audio": true, "embeddedContext": true },
      "mcpCapabilities": { "http": true, "sse": true } },
    "agentInfo": { "name": "my-agent", "title": "My Agent", "version": "1.0.0" },
    "authMethods": [] } }
```

`session/prompt`. The prompt is an array of content blocks: text, image, audio, `resource`, or `resource_link` ([prompt turn](https://agentclientprotocol.com/protocol/prompt-turn)):

```json
{ "jsonrpc": "2.0", "id": 2, "method": "session/prompt",
  "params": { "sessionId": "sess_abc123def456",
    "prompt": [ { "type": "text", "text": "Can you analyze this code for potential issues?" },
      { "type": "resource", "resource": { "uri": "file:///home/user/project/main.py",
          "mimeType": "text/x-python", "text": "def process_data(items): ..." } } ] } }
```

**Stop reasons**: `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`.

### `session/update` variants

The current list from the spec:

- `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`
- `tool_call`, `tool_call_update`
- `plan`, `plan_update`, `plan_removed`
- `available_commands_update` (slash commands), `current_mode_update`, `config_option_update`
- `session_info_update`, `usage_update`, `notice`
- `compaction_update`, `compaction_summary_chunk`
- `subagent_update`, `session_message`, `session_message_chunk`

A chunk carries an optional `messageId`, and chunks that share one belong to the same message.

**Plan**: the whole list is resent on each update ([agent plan](https://agentclientprotocol.com/protocol/agent-plan)).

```json
{ "jsonrpc": "2.0", "method": "session/update",
  "params": { "sessionId": "sess_abc123def456",
    "update": { "sessionUpdate": "plan",
      "entries": [ { "content": "Check for syntax errors", "priority": "high", "status": "pending" },
                   { "content": "Suggest improvements", "priority": "low", "status": "pending" } ] } } }
```

### Tool calls

Source: [tool calls](https://agentclientprotocol.com/protocol/tool-calls).

```json
{ "jsonrpc": "2.0", "method": "session/update",
  "params": { "sessionId": "sess_abc123def456",
    "update": { "sessionUpdate": "tool_call", "toolCallId": "call_001",
      "title": "Reading configuration file", "name": "read_file",
      "kind": "read", "status": "pending" } } }
```

- `kind`: `read | edit | delete | move | search | execute | think | fetch | switch_mode | other`. Clients use it for icons and layout.
- `status`: `pending`, then `in_progress`, then `completed | failed`. A call stays `pending` while its input streams in or while it waits for approval.
- `tool_call_update` carries the same `toolCallId` and patches any field. It can also carry `locations` (path plus line, which drives "follow the agent" in the editor) and `rawInput`/`rawOutput`.
- Tool call `content` items:

  ```json
  { "type": "content", "content": { "type": "text", "text": "Analysis complete. Found 3 issues." } }
  { "type": "diff", "path": "/home/user/project/src/config.json",
    "oldText": "{\n  \"debug\": false\n}", "newText": "{\n  \"debug\": true\n}" }
  { "type": "terminal", "terminalId": "term_xyz789" }
  ```

### Permission requests

The agent sends this request to the client:

```json
{ "jsonrpc": "2.0", "id": 5, "method": "session/request_permission",
  "params": { "sessionId": "sess_abc123def456", "toolCall": { "toolCallId": "call_001" },
    "options": [ { "optionId": "allow-once", "name": "Allow once", "kind": "allow_once" },
                 { "optionId": "reject-once", "name": "Reject", "kind": "reject_once" } ] } }
```

The client answers with `{ "outcome": { "outcome": "selected", "optionId": "allow-once" } }`, or with `{ "outcome": { "outcome": "cancelled" } }`. The client **must** send `cancelled` for every request still pending after a `session/cancel`.

- Option kinds: `allow_once | allow_always | reject_once | reject_always`.
- **The agent owns remembered decisions.** `kind` is only a UI hint, and the option `name` describes the scope.

### fs and terminal capabilities

If the client advertises `fs.readTextFile`/`writeTextFile`, the agent may read and write through the client. This lets an editor serve unsaved buffers and record edits for review. If the client advertises `terminal`, the agent may ask it to spawn commands (`terminal/create`, `terminal/output`, and the rest) and embed `{type:"terminal"}` in a tool call so the client streams live output.

For Orbital, this fits node-pty well: we could run agent shell commands in our own PTYs. Both capabilities are optional, and agents fall back to their own fs and shell.

### Who speaks ACP

The registry lists 52 agents ([agents page](https://agentclientprotocol.com/overview/agents)).

| Agent | How | Launch |
|---|---|---|
| Gemini CLI | native | `gemini --acp` ([acp-mode.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md)). Older builds used `--experimental-acp`, which Vibe Kanban still pins for 0.29.x. |
| GitHub Copilot CLI | native, **public preview** | `copilot --acp [--stdio]` or `--acp --port 3000` (TCP on 127.0.0.1). See the [docs](https://docs.github.com/en/copilot/reference/acp-server). |
| Cursor CLI | native | `agent acp`. Auth method `cursor_login`, or `CURSOR_API_KEY`. Modes are `agent`, `plan`, `ask`. Extensions: `cursor/ask_question`, `cursor/create_plan`, `cursor/update_todos`. See the [docs](https://cursor.com/docs/cli/acp). |
| OpenCode, Goose, Kiro CLI, Qwen Code, Cline, Factory Droid, Junie, Augment, Kimi CLI, Mistral Vibe, OpenHands, Docker cagent, and others | native | per agent |
| **Claude (Claude Agent)** | adapter | [`agentclientprotocol/claude-agent-acp`](https://github.com/agentclientprotocol/claude-agent-acp), npm `@agentclientprotocol/claude-agent-acp` |
| **Codex CLI** | adapter | [`agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp), npm `@agentclientprotocol/codex-acp` |
| Pi, Bub, generic LLMs | adapter | see the registry |

> Gemini CLI note: the README now says Gemini CLI targets **Gemini Code Assist Standard/Enterprise** only. Free and Google AI Pro/Ultra users moved to **Antigravity CLI** (`agy`) on 2026-06-18. Whether `agy` speaks ACP: **not confirmed**.

### The Claude adapter (claude-agent-acp)

History: the package was `@zed-industries/claude-code-acp`, then `zed-industries/claude-agent-acp`. It is now `@agentclientprotocol/claude-agent-acp`, and the old GitHub URL redirects.

- **Internals.** The README says it "implements an ACP agent by using the official Claude Agent SDK". The source imports `@anthropic-ai/claude-agent-sdk` types, and its `sdk-to-acp.ts` maps SDK messages to `session/update` (for example, thinking becomes `agent_thought_chunk`). So it runs the real `claude` CLI underneath.
  - `claude-cli.ts` resolves the binary in this order: `CLAUDE_CODE_EXECUTABLE`, then the CLI shipped next to a standalone build, then the SDK's platform package.
  - MCP servers and settings are passed to the CLI over stdin in the SDK's initialize request, or in argv for a user-supplied CLI.
  - The ACP v2 agent in `src/v2/` "runs straight on Claude Code instead of translating to v1."
- **Features**:
  - @-mentions, images, and tool calls with permission requests
  - edit review, TODO lists mapped to ACP plans, and nested subagent transcripts
  - interactive and background terminals, and slash commands
  - client MCP servers, including MCP-over-ACP
  - prompt suggestions and session cursors/fork
  - a large set of JetBrains "AIR" `_meta` extensions
- **Auth** (`src/auth-methods.ts`). The adapter advertises **terminal auth methods** and does not run its own OAuth. The client runs the adapter's own command, which delegates to the Claude CLI login:
  - `claude-ai-login`: "Claude Subscription", args `["--cli","auth","login","--claudeai"]`. On SSH or with `NO_BROWSER` it becomes `claude-login`, which runs the TUI `claude /login`.
  - `console-login`: "Anthropic Console (API usage billing)", args `["--cli","auth","login","--console"]`.
  - Both also appear in `_meta["terminal-auth"]` as `{command, args, label}`, for clients that read that key.
  - A `--hide-claude-auth` flag hides the claude.ai method and refuses turns that a Free/Pro/Max/Team plan would pay for. The comment reads: "this integration must never bill a claude.ai subscription, except a Claude Enterprise plan". Some host integrations need that guard; see the policy note in §4.
  - In Zed, the user runs `/login` inside a Claude Agent thread to authenticate "with an API key or with Claude Code where supported" ([Zed external agents](https://zed.dev/docs/ai/external-agents)).

### The Codex adapter (codex-acp)

- It "starts the Codex App Server, translates ACP requests into Codex operations, and maps Codex events back into the client" ([README](https://github.com/agentclientprotocol/codex-acp)).
- It bundles a compatible `@openai/codex`. `CODEX_PATH` overrides the binary.
- Auth is advertised as ACP methods: ChatGPT login (hidden when `NO_BROWSER=1`), API key via `CODEX_API_KEY`/`OPENAI_API_KEY`, or a client-provided gateway.
- It maps command execution, file change, MCP calls, reasoning, plan, web search, token usage, and review events.

---

## 2. OpenAI Codex: `app-server` and `exec --json`

### `codex app-server`

The VS Code extension uses this protocol ([docs](https://learn.chatgpt.com/docs/app-server), formerly developers.openai.com/codex/app-server).

- **Transport.**
  - Default is stdio JSONL. `--listen ws://IP:PORT` (experimental) and `--listen unix://PATH` also exist.
  - The messages are JSON-RPC 2.0 **without the `"jsonrpc"` field**.
  - Handshake: send `initialize` with `clientInfo`, then the `initialized` notification. Opt-in `capabilities.experimentalApi` unlocks gated methods.
- **Schema.** `codex app-server generate-ts --out ./schemas` and `generate-json-schema` emit types for the installed version. Vibe Kanban builds against the Rust crates `codex-app-server-protocol` and `codex-protocol` instead.
- **Model.** A **thread** contains **turns**, and a turn contains **items**.

```json
{ "method": "thread/start", "id": 10, "params": { "model": "gpt-6.1-sol" } }
{ "id": 10, "result": { "thread": { "id": "thr_123" } } }
{ "method": "turn/started", "params": { "turn": { "id": "turn_456" } } }
```

- **Methods** (partial list):
  - threads: `thread/start|resume|fork|read|list|archive|delete|compact/start|rollback`
  - turns: `turn/start` (`threadId`, `input`, optional model/cwd/sandbox overrides), `turn/steer` (adds input mid-turn), `turn/interrupt`
  - other: `review/start`, `model/list`, `command/exec`
  - auth: `account/login/start` (`apiKey | chatgpt | chatgptDeviceCode`), `account/login/completed`, `account/login/cancel`
- **Turn notifications**:
  - `turn/started` and `turn/completed`; `status` is `completed | interrupted | failed`
  - `turn/diff/updated`: `{threadId, turnId, diff}`, an aggregated unified diff for the turn
  - `turn/plan/updated`: `{turnId, explanation?, plan:[{step, status: pending|inProgress|completed}]}`
  - `thread/tokenUsage/updated`
  - `error`, which carries `willRetry` and `codexErrorInfo`: `contextWindowExceeded | usageLimitExceeded | unauthorized | …`
- **Items** use the `ThreadItem` tagged union:
  - `userMessage`, `agentMessage {text, phase?}`, `reasoning {summary, content}`, `plan {text}`
  - `commandExecution {command, cwd, status, aggregatedOutput?, exitCode?, durationMs?}`
  - `fileChange {changes:[{path, kind, diff}], status}`
  - `mcpToolCall`, `dynamicToolCall`, `collabToolCall` (subagents), `webSearch`, `imageView`, `contextCompaction`, review mode enter/exit
  - Lifecycle events: `item/started` (the full item) and `item/completed` (the authoritative final item).
  - Deltas: `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/plan/delta`, `item/commandExecution/outputDelta`.
- **Approvals** are server-to-client requests:
  - `item/commandExecution/requestApproval` carries `{itemId, threadId, turnId, reason?, command?, cwd?, commandActions?, proposedExecpolicyAmendment?, availableDecisions?}`. Decisions: `accept | acceptForSession | decline | cancel | {acceptWithExecpolicyAmendment}`.
  - `item/fileChange/requestApproval` carries `{itemId, threadId, turnId, reason?, grantRoot?}`. Decisions: `accept | acceptForSession | decline | cancel`.
  - Both are followed by `serverRequest/resolved`, then `item/completed` with `status: completed|failed|declined`.
  - Also: `item/permissions/requestApproval` (network/fs grants), `item/tool/requestUserInput`, and `mcpServer/elicitation/request`.
- The **TypeScript `@openai/codex-sdk`** and the Python `openai-codex` both drive local Codex. The Python SDK "controls the local Codex app-server over JSON-RPC". `codex mcp-server` has been **removed** in favor of app-server ([SDK docs](https://learn.chatgpt.com/docs/codex-sdk)).

### `codex exec --json`

This is a one-shot JSONL stream on stdout ([non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)). Events: `thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.*`, `error`. Item type names use snake_case.

```jsonl
{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}
{"type":"turn.started"}
{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}
{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}}
```

It has no interactive approvals, so it's a poor fit for a chat UI. Use app-server for that.

---

## 3. Other agents' headless and structured modes

| Agent | Structured surfaces | Notes |
|---|---|---|
| **OpenCode** | HTTP server plus SSE, embedded SDK, and ACP | `opencode serve --hostname 127.0.0.1 --port 0` (the form Vibe Kanban uses). OpenAPI 3.1 at `/docs/openapi.json`, with 188 operations ([API ref](https://opencode.ai/docs/server/)). Key routes: `POST /api/session`, `POST /api/session/{id}/prompt` (returns once queued), `GET /api/session/{id}/message`, `GET /api/event` (SSE, "volatile": a slow consumer overflows), and `GET /api/experimental/session/{id}/log?follow=true` (durable log). Permissions: `GET /api/session/{id}/permission` and `POST …/permission/{requestID}/reply`. Event types: `session.text.delta`, `session.reasoning.delta`, `session.tool.input.started/delta/ended`, `session.tool.called/progress/success/failed`, `session.usage.updated`, `permission.asked/replied`, `session.idle`, and more. SDKs: the network client `@opencode/client` and the in-process host `@opencode/sdk` (`OpenCode.create()`, `opencode.events.subscribe()`). The older npm name `@opencode-ai/sdk` is still used by CloudCLI. Auth: pairing code via `POST /api/pair`, then `/auth/connect/{code}`. Model credentials come from OpenCode's own provider config. |
| **Gemini CLI** | ACP (`--acp`) and `-p --output-format json\|stream-json` | stream-json events: `init`, `message`, `tool_use`, `tool_result`, `error`, `result`. Exit codes: 0 ok, 1 error, 42 input error, 53 turn limit ([headless.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md)). |
| **GitHub Copilot CLI** | ACP over stdio or TCP (preview) | Server-wide flags: `--available-tools`, `--excluded-tools`, `--effort`, `--sandbox`. Auth is a GitHub sign-in, or BYOK via `COPILOT_PROVIDER_*`. A `-p --output-format json` mode is **not confirmed** from the ACP page. |
| **Cursor CLI** | ACP (`agent acp`) and `-p --output-format json\|stream-json` (`--stream-partial-output` for deltas) | The stream-json shape mirrors Claude's (`system/init`, `user`, `assistant`, `result`), plus `tool_call` events with `subtype: started\|completed` and a `call_id`, and tool-specific payloads such as `readToolCall`/`writeToolCall` ([output format](https://cursor.com/docs/cli/reference/output-format)). Forum reports describe undocumented `connection`/`retry` events, so parsers should be tolerant. |
| **Amp** | `amp -x --stream-json [--stream-json-input] [--stream-json-thinking]`, plus an SDK | The stream is **Claude-stream-json compatible**: `system/init` with `tools`, then `user`/`assistant` with Anthropic content blocks (`tool_use`, `tool_result`), then `result` ([streaming JSON](https://ampcode.com/docs/cli/streaming-json)). Auth: `AMP_API_KEY` (an `sgamp_` access token). ACP support: **not confirmed** (it isn't in the ACP registry list). SDK details: **not confirmed**. |

```jsonl
{"type":"tool_call","subtype":"started","call_id":"toolu_vrtx_01Nn…","tool_call":{"readToolCall":{"args":{"path":"README.md"}}},"session_id":"c6b6…"}
{"type":"tool_call","subtype":"completed","call_id":"toolu_vrtx_01Nn…","tool_call":{"readToolCall":{"args":{"path":"README.md"},"result":{"success":{"content":"# Project…","totalLines":54}}}},"session_id":"c6b6…"}
```

---

## 4. GUIs over Claude Code and how they integrate

**Conductor** (Mac only, closed source; [docs](https://www.conductor.build/docs)). It runs Claude Code, Codex, Cursor, and OpenCode in parallel worktree workspaces. The FAQ says "Conductor comes bundled with its own installation of Claude Code and Codex, so that we can ensure compatibility", installed under `~/Library/Application Support/com.conductor.app/bin`. Auth: "By default, Conductor uses the auth tokens already saved on your machine… if you're logged in with Claude Pro or Max, Conductor uses that". An API-key mode can override that in Settings → Agents. Cursor uses `CURSOR_API_KEY`, and OpenCode uses its provider keys. Whether it drives Claude through the Agent SDK, `stream-json`, or ACP: **not confirmed**. A "Big Terminal Mode" also runs agents as raw terminals.

**Crystal → Nimbalyst** (Electron, MIT; [repo](https://github.com/Nimbalyst/nimbalyst)). Crystal was deprecated in February 2026 and replaced by Nimbalyst. Nimbalyst has a provider abstraction in `packages/runtime/src/ai/server/providers/`:
- `ClaudeCodeProvider`, built on the **Claude Agent SDK `query()`** with a large `canUseTool` handler, per [`docs/claudecodeprovider-architecture.md`](https://github.com/Nimbalyst/nimbalyst/blob/main/docs/claudecodeprovider-architecture.md)
- `ClaudeCodeCliProvider`
- `OpenAICodexProvider` and `OpenAICodexACPProvider`
- `OpenCodeProvider` and `CopilotCLIProvider`

It also depends on node-pty. Auth for Claude is assumed to be the local Claude Code login, because the SDK spawns the CLI; **not confirmed** from its docs. This is the closest architectural match to what Orbital wants.

**opcode** (formerly Claudia; Tauri 2 plus Rust; [repo](https://github.com/winfunc/opcode), was `getAsterisk/opcode`). It spawns the `claude` binary from Rust with `-p … --output-format stream-json --verbose --dangerously-skip-permissions` (in `src-tauri/src/commands/claude.rs`) and renders the JSONL. Permission prompts are bypassed, not shown in the UI. Auth is whatever the installed `claude` is logged into. It is Claude-only.

**Claude Code UI / CloudCLI** (Node web app plus mobile; [repo](https://github.com/siteboon/claudecodeui)). It supports Claude Code, Cursor CLI, Codex, and OpenCode. Per `package.json` it depends on `@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk`, `@opencode-ai/sdk`, and `node-pty`, so each agent has its own SDK driver plus a PTY shell tab. The Cursor integration method is **not confirmed**; it is probably `-p --output-format stream-json`. Auth: "All options use your own AI subscriptions (Claude, Cursor, etc.) — CloudCLI provides the environment, not the AI."

![Claude Code UI (CloudCLI) desktop](screenshots/claudecodeui-desktop-main.png)

**Vibe Kanban** (Rust backend plus web UI; [repo](https://github.com/BloopAI/vibe-kanban)). It has a per-agent executor in `crates/executors/src/executors/`:
- **Claude**: `npx -y @anthropic-ai/claude-code@<pinned> -p --verbose --output-format=stream-json --input-format=stream-json --permission-prompt-tool=stdio`. This is the raw SDK control protocol over stdio, with no Node SDK, and approvals are bridged to the UI.
- **Codex**: `npx -y @openai/codex@<pinned> app-server`.
- **Gemini**: ACP (`--experimental-acp`). **Copilot**: ACP (`--acp`, launched from the ACP registry entry).
- **OpenCode**: `opencode serve --port 0`. **Cursor**: `-p --output-format=stream-json`.
- **Amp, Droid, Qwen**: their own executors. A generic `acp/` harness (v1 and v2) normalizes logs.

Auth: "Make sure you have authenticated with your favourite coding agent". Each CLI's own login is used.

![Vibe Kanban workspace](screenshots/vibe-kanban-workspace.png)

**Zed agent panel** ([docs](https://zed.dev/docs/ai/external-agents)). It is a pure **ACP client**. External agents (Claude Agent, Codex, Gemini CLI, and others) are installed from the **ACP Registry** (`zed: acp registry`). Each agent "runs its own process, auth, and tools." Claude auth happens in the thread via `/login` (API key or Claude Code login). "An Anthropic API key configured for Zed Agent does not automatically configure Claude Agent." Zed can forward its MCP servers over ACP and import existing threads. It doesn't charge for external agents.

### Claude auth policy note (affects Orbital)

From [Claude Code legal & compliance](https://code.claude.com/docs/en/legal-and-compliance):

> Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication… Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow.

and

> Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription…

The same page requires that "The Claude Code binary must not be modified" and that hosts must not "remove, disable, or restrict any authentication method built into it."

What this means for Orbital:
- Orbital should never touch tokens. The user logs in with `claude auth login` or `/login` in a PTY, and Orbital spawns the **unmodified** `claude`, either directly or through the Agent SDK, which runs that binary.
- Whether a distributed GUI driving the SDK on a personal subscription counts as "ordinary use" is a policy question, **not confirmed** here. claude-agent-acp's `--hide-claude-auth` guard shows that some hosts are required to avoid subscription billing. Recheck before shipping widely.

---

## 5. Recommended normalized event model

### Design principles

1. **Item-centric with lifecycles**, like Codex items and ACP tool calls. Every renderable thing is an item with a stable id, a `started → delta* → completed` lifecycle, and an authoritative final snapshot. The UI reduces events into a transcript.
2. **The tool kind is a UI hint, not a schema.** Use ACP's `ToolKind` set. Keep the vendor's raw tool name and input for per-tool renderers (Claude `Edit`, Codex `fileChange`).
3. **Diffs are first-class.** Use both per-call `{path, oldText, newText}` (ACP, Claude Edit/Write) and per-turn unified diffs (Codex `turn/diff/updated`).
4. **Permissions are a request/response pair** with option kinds. The adapter maps a chosen option back to the vendor decision: Claude `PermissionResult`, Codex `accept|acceptForSession|…`, ACP `optionId`.
5. **Subagents nest.** Events carry `parentItemId` (Claude `parent_tool_use_id`/`agent_id`, Codex `collabToolCall`, ACP `subagent_update`).
6. **Every event carries `raw`** in dev builds, for debugging drift. Vendors add event types often.

### TypeScript types

```ts
// ---- identity & envelope -------------------------------------------------
export type AgentId = 'claude' | 'codex' | 'gemini' | 'copilot' | 'cursor' | 'opencode' | 'amp' | (string & {});

export interface EventEnvelope<T extends AgentEvent = AgentEvent> {
  sessionId: string;          // Orbital session id (maps to Claude session_id / Codex threadId / ACP sessionId)
  turnId?: string;            // Codex turn id; synthesized for Claude/ACP (one per prompt)
  seq: number;                // monotonic per session, assigned by the driver
  ts: number;
  parentItemId?: string;      // set for subagent output
  event: T;
  raw?: unknown;              // vendor payload (dev/debug)
}

// ---- session lifecycle ---------------------------------------------------
export interface SessionStarted {
  type: 'session.started';
  agent: AgentId;
  vendorSessionId: string;
  cwd: string;
  model?: string;
  mode?: string;              // permission/agent mode: 'default' | 'plan' | 'acceptEdits' | 'read-only' ...
  capabilities: AgentCapabilities;
  resumed: boolean;
}
export interface AgentCapabilities {
  images: boolean;
  resume: boolean;            // ACP loadSession, Claude resume, Codex thread/resume
  fork: boolean;
  steer: boolean;             // inject input mid-turn (Codex turn/steer, Claude streaming input)
  thinking: boolean;
  modes: { id: string; name: string }[];
  slashCommands: { name: string; description?: string }[];
}
export interface SessionUpdated { type: 'session.updated'; title?: string; model?: string; mode?: string;
  slashCommands?: AgentCapabilities['slashCommands']; }
export interface SessionEnded { type: 'session.ended'; reason: 'exit' | 'closed' | 'error'; exitCode?: number; error?: AgentError; }
export interface AuthRequired { type: 'auth.required';
  methods: { id: string; label: string; kind: 'terminal' | 'browser' | 'apiKey'; command?: string[] }[]; }

// ---- turn lifecycle ------------------------------------------------------
export interface TurnStarted { type: 'turn.started'; userMessageId?: string; }
export interface TurnCompleted {
  type: 'turn.completed';
  stopReason: 'end_turn' | 'max_tokens' | 'max_turns' | 'refusal' | 'cancelled' | 'error';
  error?: AgentError;
  usage?: Usage;
  durationMs?: number;
  costUsd?: number;           // Claude result.total_cost_usd (API-key billing only)
}

// ---- messages & thinking -------------------------------------------------
export interface MessageStarted { type: 'message.started'; itemId: string; role: 'assistant' | 'user'; }
export interface MessageDelta   { type: 'message.delta'; itemId: string; text: string; }
export interface MessageCompleted { type: 'message.completed'; itemId: string; role: 'assistant' | 'user';
  content: ContentBlock[]; phase?: 'commentary' | 'final'; }
export interface ThinkingDelta  { type: 'thinking.delta'; itemId: string; text: string; summary?: boolean; }
export interface ThinkingCompleted { type: 'thinking.completed'; itemId: string; text?: string; redacted?: boolean; }

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data?: string; uri?: string }
  | { type: 'resource'; uri: string; mimeType?: string; text?: string };

// ---- tool calls ----------------------------------------------------------
export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch'
  | 'switch_mode' | 'task' /* subagent */ | 'mcp' | 'other';
export type ToolStatus = 'pending' | 'awaiting_permission' | 'in_progress' | 'completed' | 'failed' | 'declined' | 'cancelled';

export interface ToolCallStarted {
  type: 'tool.started';
  itemId: string;             // Claude tool_use.id / Codex item.id / ACP toolCallId
  name: string;               // vendor tool name: 'Bash', 'Edit', 'commandExecution', 'read_file', 'mcp__srv__tool'
  kind: ToolKind;
  title: string;              // human summary ("Run npm test", "Edit src/app.ts")
  input?: unknown;            // may be partial while streaming
  locations?: { path: string; line?: number }[];
}
export interface ToolCallUpdated {
  type: 'tool.updated';
  itemId: string;
  status?: ToolStatus;
  input?: unknown;            // completed input once streaming finishes
  title?: string;
  outputDelta?: string;       // Codex commandExecution/outputDelta, Claude tool_progress
  content?: ToolContent[];    // append
  locations?: { path: string; line?: number }[];
}
export interface ToolCallCompleted {
  type: 'tool.completed';
  itemId: string;
  status: 'completed' | 'failed' | 'declined' | 'cancelled';
  content: ToolContent[];
  exitCode?: number;
  durationMs?: number;
  error?: string;
}
export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; diff: FileDiff }
  | { type: 'terminal'; terminalId: string }   // Orbital PTY id when we own execution
  | { type: 'image'; mimeType: string; data: string };

// ---- file edits / diffs --------------------------------------------------
export interface FileDiff {
  path: string;               // absolute
  change: 'add' | 'modify' | 'delete' | 'move';
  oldText?: string | null;    // ACP diff / Claude Edit old_string context
  newText?: string;
  unified?: string;           // Codex fileChange.changes[].diff
  movePath?: string;
}
export interface TurnDiffUpdated { type: 'turn.diff'; unified: string; files: string[]; } // Codex turn/diff/updated; synthesized elsewhere from git

// ---- permissions ---------------------------------------------------------
export interface PermissionRequested {
  type: 'permission.requested';
  requestId: string;          // ACP JSON-RPC id / Claude control request_id / Codex server request id
  itemId?: string;            // tool call it gates
  toolName?: string;
  kind: ToolKind | 'network' | 'filesystem';
  title: string;
  detail?: { command?: string; cwd?: string; paths?: string[]; diff?: FileDiff[]; reason?: string; host?: string };
  options: PermissionOption[];
  defaultToNo?: boolean;      // Claude canUseTool defaultToNo
}
export interface PermissionOption {
  id: string;
  label: string;              // describes scope ("Always allow `npm test` in this project")
  kind: 'allow_once' | 'allow_session' | 'allow_always' | 'reject_once' | 'reject_always';
}
export interface PermissionResolved { type: 'permission.resolved'; requestId: string;
  outcome: { selected: string; message?: string } | 'cancelled' | 'auto'; }

// User questions/forms (Claude AskUserQuestion, Codex tool/requestUserInput, ACP elicitation, cursor/ask_question)
export interface InputRequested { type: 'input.requested'; requestId: string; title: string;
  questions: { id: string; prompt: string; options?: { id: string; label: string }[]; multi?: boolean; freeText?: boolean }[]; }

// ---- plan / todos --------------------------------------------------------
export interface PlanUpdated {
  type: 'plan.updated';
  source: 'todo' | 'plan';    // TodoWrite / ACP plan / Codex turn/plan/updated  vs  plan-mode proposal
  entries: { id?: string; content: string; status: 'pending' | 'in_progress' | 'completed';
             priority?: 'high' | 'medium' | 'low'; activeForm?: string }[];
  explanation?: string;
}
export interface PlanProposed { type: 'plan.proposed'; itemId: string; markdown: string; } // Claude ExitPlanMode / Codex plan item

// ---- usage, status, misc -------------------------------------------------
export interface Usage {
  inputTokens: number; outputTokens: number;
  cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number;
  contextWindow?: number; contextUsed?: number;
}
export interface UsageUpdated { type: 'usage.updated'; usage: Usage; rateLimit?: { resetsAt?: number; status: string }; }
export interface Notice { type: 'notice'; level: 'info' | 'warning' | 'error'; message: string;
  code?: 'retrying' | 'compacting' | 'compacted' | 'rate_limited' | 'model_fallback' | (string & {}); }
export interface AgentError { message: string; code?: 'auth' | 'context_window' | 'usage_limit' | 'network' | 'sandbox' | 'unknown'; retrying?: boolean; }

export type AgentEvent =
  | SessionStarted | SessionUpdated | SessionEnded | AuthRequired
  | TurnStarted | TurnCompleted | TurnDiffUpdated
  | MessageStarted | MessageDelta | MessageCompleted | ThinkingDelta | ThinkingCompleted
  | ToolCallStarted | ToolCallUpdated | ToolCallCompleted
  | PermissionRequested | PermissionResolved | InputRequested
  | PlanUpdated | PlanProposed | UsageUpdated | Notice;

// ---- commands (UI -> driver) --------------------------------------------
export type AgentCommand =
  | { type: 'prompt'; content: ContentBlock[]; idempotencyKey?: string }
  | { type: 'steer'; content: ContentBlock[] }          // mid-turn
  | { type: 'cancel' }
  | { type: 'permission.respond'; requestId: string; optionId: string; message?: string }
  | { type: 'input.respond'; requestId: string; answers: Record<string, string | string[]> }
  | { type: 'set_mode'; mode: string }
  | { type: 'set_model'; model: string };

export interface AgentDriver {
  readonly agent: AgentId;
  start(opts: { cwd: string; resume?: string; mode?: string; model?: string; env?: Record<string, string> }): Promise<void>;
  send(cmd: AgentCommand): Promise<void>;
  events(): AsyncIterable<EventEnvelope>;
  dispose(): Promise<void>;
}
```

### Mapping table

| Normalized | Claude Agent SDK / stream-json | Codex app-server | ACP |
|---|---|---|---|
| `session.started` | `system` `subtype:"init"` (session_id, model, tools, permissionMode, slash_commands) | `thread/start` result + `thread/started` | `initialize` + `session/new` result |
| `turn.started` | synthesized on `query()` input / first `stream_event` | `turn/started` | synthesized on `session/prompt` |
| `turn.completed` | `result` (subtype `success`/`error_*`, usage, total_cost_usd, duration_ms) | `turn/completed` (status) | `session/prompt` response `stopReason` |
| `message.delta` | `stream_event` → `content_block_delta` `text_delta` (needs `includePartialMessages`) | `item/agentMessage/delta` | `agent_message_chunk` |
| `message.completed` | `assistant` message text blocks | `item/completed` `agentMessage` | last chunk per `messageId` (synthesize) |
| `thinking.delta` | `stream_event` `thinking_delta`; `assistant` `thinking` block | `item/reasoning/summaryTextDelta` / `textDelta` | `agent_thought_chunk` |
| `tool.started` | `stream_event` `content_block_start` `tool_use`, or `assistant` `tool_use` block | `item/started` (commandExecution, fileChange, mcpToolCall, webSearch…) | `tool_call` |
| `tool.updated` | `input_json_delta`; `tool_progress` | `item/commandExecution/outputDelta` | `tool_call_update` |
| `tool.completed` | `user` message `tool_result` block (by `tool_use_id`) | `item/completed` | `tool_call_update` status `completed`/`failed` |
| `FileDiff` | `Edit`/`Write`/`MultiEdit` tool input (old/new strings) | `fileChange.changes[]` + `turn/diff/updated` | tool content `{type:"diff"}` |
| `permission.requested` | `canUseTool(toolName, input, {toolUseID, suggestions, requestId…})`; raw CLI: `control_request` `can_use_tool` via `--permission-prompt-tool stdio` | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval` | `session/request_permission` |
| `permission.respond` | return `PermissionResult` `{behavior:'allow', updatedInput, updatedPermissions?}` / `{behavior:'deny', message}` | `accept / acceptForSession / decline / cancel` | `{outcome:{outcome:'selected', optionId}}` |
| `input.requested` | `AskUserQuestion` tool via `canUseTool`; elicitation | `item/tool/requestUserInput`, `mcpServer/elicitation/request` | `elicitation/create` |
| `plan.updated` | `TodoWrite` tool input | `turn/plan/updated` | `plan` |
| `plan.proposed` | `ExitPlanMode` tool input | `plan` item (`item/plan/delta`) | (adapter-specific; claude-agent-acp `exit-plan.ts`) |
| `usage.updated` | `assistant.message.usage`, `result.usage`, `SDKRateLimitEvent`, context-usage control request | `thread/tokenUsage/updated` | `usage_update` |
| `notice` | `SDKAPIRetryMessage`, `SDKCompactBoundaryMessage`, `SDKStatusMessage`, model-refusal fallback | `error` (`willRetry`), `warning`, `contextCompaction` item, `model/rerouted` | `notice`, `compaction_update` |
| `parentItemId` | `parent_tool_use_id` / `agent_id` (complete messages only; stream events are main session only) | `collabToolCall` + child thread | `subagent_update` / child session |
| `steer` | streaming-input `query()` (push another `SDKUserMessage`) | `turn/steer` | v1: adapter extension `_session/steering`; not in v1 core |

Claude SDK type excerpts used above ([TS reference](https://code.claude.com/docs/en/agent-sdk/typescript)):

```ts
type SDKPartialAssistantMessage = {
  type: "stream_event";
  event: BetaRawMessageStreamEvent; // From Anthropic SDK
  parent_tool_use_id: string | null;
  uuid: UUID;
  session_id: string;
  ttft_ms?: number;
};

type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; suggestions?: PermissionUpdate[]; blockedPath?: string;
    decisionReason?: string; defaultToNo?: boolean; suppressAlwaysAllowRule?: boolean;
    toolUseID: string; agentID?: string; requestId: string; }
) => Promise<PermissionResult | null>;
```

`SDKMessage` is now a union of about 39 types. The ones a chat UI needs first are `assistant`, `user`, `result`, `system/init`, `stream_event`, `compact_boundary`, `tool_progress`, `task_*` (background tasks and subagents), rate-limit, and API-retry messages. Map the long tail to `notice` or drop it.

### Recommendation for Orbital

1. **Claude driver: `@anthropic-ai/claude-agent-sdk` `query()` in streaming-input mode** inside the Electron main process, with `includePartialMessages: true`, `canUseTool` bridged to the UI, and `cwd` set to the worktree.
   - It spawns the user's installed, unmodified `claude`, so subscription auth stays inside Anthropic's flow.
   - It's richer than going through claude-agent-acp: fewer hops, plus direct hooks, `forwardSubagentText`, and control requests.
   - Fallback if we want no Node SDK dependency: Vibe Kanban's raw `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool=stdio`.
2. **Codex driver: `codex app-server`** over stdio. Generate types with `codex app-server generate-ts` and pin the version.
3. **Generic ACP driver** using `@agentclientprotocol/sdk` (the package Copilot's docs use). It unlocks Gemini, Copilot, Cursor, OpenCode, Goose, Kiro, Qwen, and the rest from one code path. Advertise `terminal: true` and back `terminal/*` with node-pty, so agent commands show up as real Orbital terminals. Advertise `auth.terminal` and run terminal auth methods in a PTY tab.
4. Keep the normalized model **close to ACP's vocabulary**. If we ever expose Orbital as an ACP client of other agents, or ACP v2 matures, the translation stays thin.
5. Store raw vendor transcripts on disk (Claude already writes `~/.claude/projects/...jsonl`). The normalized stream is for rendering, not the source of truth for resume.

## Sources

- ACP: [overview](https://agentclientprotocol.com/protocol/overview), [prompt turn](https://agentclientprotocol.com/protocol/prompt-turn), [tool calls](https://agentclientprotocol.com/protocol/tool-calls), [initialization](https://agentclientprotocol.com/protocol/initialization), [agents](https://agentclientprotocol.com/overview/agents)
- Adapters: [claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) (`src/auth-methods.ts`, `src/claude-cli.ts`, `src/hide-claude-auth.ts`, `src/sdk-to-acp.ts`), [codex-acp](https://github.com/agentclientprotocol/codex-acp)
- Codex: [app-server](https://learn.chatgpt.com/docs/app-server), [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode), [SDK](https://learn.chatgpt.com/docs/codex-sdk)
- Claude: [Agent SDK TS reference](https://code.claude.com/docs/en/agent-sdk/typescript), [legal & compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Others: [OpenCode API](https://opencode.ai/docs/server/), [OpenCode SDK](https://opencode.ai/docs/sdk), [Gemini headless](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md), [Gemini ACP](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md), [Copilot ACP](https://docs.github.com/en/copilot/reference/acp-server), [Cursor ACP](https://cursor.com/docs/cli/acp), [Cursor output format](https://cursor.com/docs/cli/reference/output-format), [Amp execute mode](https://ampcode.com/docs/cli/execute-mode), [Amp streaming JSON](https://ampcode.com/docs/cli/streaming-json)
- GUIs: [Conductor docs](https://www.conductor.build/docs), [Nimbalyst](https://github.com/Nimbalyst/nimbalyst), [opcode](https://github.com/winfunc/opcode), [claudecodeui](https://github.com/siteboon/claudecodeui), [vibe-kanban](https://github.com/BloopAI/vibe-kanban) (`crates/executors/src/executors/*.rs`), [Zed external agents](https://zed.dev/docs/ai/external-agents)
