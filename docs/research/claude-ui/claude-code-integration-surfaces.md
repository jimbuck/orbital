# Claude Code integration surfaces for a custom UI

Research date: 2026-11-25. Sources are Anthropic's docs (code.claude.com, support.claude.com, anthropic.com/legal) and the published `@anthropic-ai/claude-agent-sdk@0.3.332` package. The code.claude.com pages show no "last updated" date, so every quote below is as fetched on 2026-11-25. Where neither the docs nor the package settle something, this file says **not confirmed**.

Checked locally (read-only):

- `claude --version` → `2.1.332 (Claude Code)`
- `npm view @anthropic-ai/claude-agent-sdk version` → `0.3.332`, published 2026-11-25. The package's `manifest.json` pins the bundled CLI at `2.1.332` (build 2026-11-24). The SDK's minor/patch number follows the CLI's (0.3.N bundles 2.1.N).

---

## 1. Auth and policy (read this first)

### What the docs say

**Agent SDK overview** ([code.claude.com/docs/en/agent-sdk/overview](https://code.claude.com/docs/en/agent-sdk/overview)):

> Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead.

The same page's branding rules: products may say "Claude Agent" or "{YourAgentName} Powered by Claude". They may **not** use "Claude Code" or "Claude Code Agent", or "Claude Code-branded ASCII art or visual elements that mimic Claude Code". SDK use falls under the Commercial Terms.

**Legal and compliance → Authentication and credential use** ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance)):

> **OAuth authentication** is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications.
>
> **Developers** building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow.
>
> [...] Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under *Can customers offer Claude Code in their products?* above.
>
> Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice.

**Same page → "Can customers offer Claude Code in their products?"**:

> * **The Claude Code binary must not be modified.** Claude Code must be installed and run as published by Anthropic, and customers may not remove, disable, or restrict any authentication method built into it (including methods that permit signing in with a Claude account or the user's own API key).
> * **Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf.** Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential [...]

The page also says: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."

**Consumer Terms** ([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms), effective Oct 8, 2025) bar accessing the Services "through automated or non-human means, whether through a bot, script, or otherwise", "except when you are accessing our Services via an Anthropic API Key". Pro/Max/Ultra fall under these terms.

**Billing** ([support: Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), [support: Monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)):

- Jun 15, 2026 update: "We've paused the previously-announced changes to Claude Agent SDK usage" and "nothing has changed: Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits."
- Oct 7, 2026 update: Max, Ultra and Team now include monthly API credits ($100 Max, $200 Ultra). "API credits cover claude -p and the Claude Agent SDK when you run them yourself with an API key [...] When you're signed in with your Claude plan instead, claude -p and Agent SDK usage still draw from your plan's usage limits." Also: "Runs started by the Claude Code GitHub Action, an IDE extension or the Claude desktop app count as Claude Code usage [...] even with -p."

**Background from secondary sources, not Anthropic docs:** press reports say Anthropic began enforcing against third-party harnesses on Jan 9, 2026, clarified the docs on Feb 19, 2026, and blocked subscription OAuth tokens in third-party harnesses from Apr 4, 2026 ([The Register, 2026-02-20](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access), [VentureBeat](https://venturebeat.com/technology/anthropic-cracks-down-on-unauthorized-claude-usage-by-third-party-harnesses)). Treat the dates as reported, not confirmed.

### What this means for Orbital

There are two different things here:

| Pattern | Policy read |
|---|---|
| **The app ships its own login**: it runs an OAuth flow, captures or stores tokens, reads `~/.claude/.credentials.json`, or injects `CLAUDE_CODE_OAUTH_TOKEN` it obtained | **Not allowed** without Anthropic approval ("offer claude.ai login", "collect, store, or intermediate Claude.ai credentials or session tokens"). |
| **The app runs the user's installed, unmodified `claude`** in a PTY, and the user signed in through Anthropic's own `/login` | **Explicitly allowed**: "an end user [...] signing in to the unmodified Claude Code binary with their own Claude subscription". This is what Orbital does today. |
| **The app drives the user's installed, already-logged-in `claude` headlessly** (`-p` stream-json, or the Agent SDK pointed at that binary) behind a custom chat UI, on the user's subscription | **Gray / not confirmed.** It works technically: the binary picks up the user's own login, and the app never touches the credential. Anthropic's billing article says "third-party app usage still draw[s] from your subscription limits", which concedes the case exists. But the developer clause ("including those using the Agent SDK, should use API key authentication [...] or route requests through [...] plan credentials on behalf of their users") plausibly covers it. The binary-hosting exception is written for "signing in to the unmodified Claude Code binary", not for a third-party product's UI over its headless mode. Whether a human-driven chat UI counts as "automated or non-human means" is also undefined. |

Recommendations, in order of safety:

1. Never implement login. Never read, copy or store credentials. Let whatever `claude` is on the machine authenticate itself. The user's own `/login`, `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` stays theirs.
2. Offer "use my API key" as a first-class option, passed through as `ANTHROPIC_API_KEY` in the child env. This path is unambiguous. The Oct 2026 credits make it cheaper for Max/Ultra users.
3. Keep the PTY TUI as the default subscription path, which is plainly permitted. Treat a headless chat UI on subscription auth as personal-use or opt-in until Anthropic confirms it. Before distributing it widely, ask Anthropic (sales contact on the legal page).
4. Follow the branding rules. Don't call the panel "Claude Code" and don't mimic its visuals. Plain-text "runs Claude Code" is allowed.

---

## 2. Comparison

Fidelity = how much of real Claude Code (tools, CLAUDE.md, skills, hooks, MCP, slash commands, settings, sessions) the user gets.

| # | Approach | Fidelity | Subscription auth | UI control | Effort | Risk |
|---|---|---|---|---|---|---|
| A | Interactive TUI in a PTY (today) | 100% | Yes, explicitly permitted | Low: terminal cells only | Done | Low |
| B | A + read-only rendered mirror from **hooks + transcript tail** | 100% (input still goes through the TUI) | Yes, same as A | Medium: rich view, but input, approvals and slash commands stay in the TUI | Medium | Medium: the transcript format is "internal [...] changes between versions" |
| C | A + a **mod** (in-process plugin) that streams events to Orbital and can submit prompts | 100% | Yes, same as A | Medium-high: structured events; can inject prompts; can hold tool calls | Medium | Medium: new API (v2.1.287+); users must install a plugin; mods run unsandboxed |
| D | **`claude -p` stream-json** bidirectional, self-implemented protocol | High: same binary and settings; TUI-only commands and mods' drawing are lost | Works technically with the user's login (not with `--bare`). Policy gray | Full | High: the control protocol is documented only through SDK types | High: undocumented wire details; `--bare` "will become the default for `-p` in a future release" |
| E | **Agent SDK** `query()` with streaming input, pointed at the user's `claude` or the bundled one | High (same as D) | Same as D. The SDK docs explicitly say don't offer claude.ai login | Full, typed | Medium | Medium: policy; SDK churn (near-daily releases) |
| F | Implement the **IDE MCP server** (`~/.claude/ide/<port>.lock`) so the TUI sends diffs and selection to Orbital | 100% (augments A) | Yes | Low-medium: diffs, selection, diagnostics only | Medium | Medium-high: the lock-file format and full tool set are undocumented |

The VS Code extension is the first-party precedent for E/D. Its graphical panel runs a bundled copy of the CLI and works with subscription login (§6).

---

## 3. Headless CLI: `claude -p` with stream-json

Docs: [headless](https://code.claude.com/docs/en/headless), [cli-reference](https://code.claude.com/docs/en/cli-reference).

```bash
claude -p \
  --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages \
  --replay-user-messages \
  --permission-mode default \
  --permission-prompt-tool mcp__orbital__approve --mcp-config ./orbital-mcp.json \
  --model opus --append-system-prompt "..." \
  --session-id 3f0c...   # or --resume <id|path.jsonl> / --continue [--fork-session]
```

The SDK spawns exactly this. From `sdk.mjs`, the base argv is `["--output-format","stream-json","--verbose","--input-format","stream-json"]`. With `canUseTool` it adds `--permission-prompt-tool=stdio`, which sends permission prompts over the stdio control channel instead of to an MCP tool. It also adds `--setting-sources`, `--resume`, `--continue`, `--permission-mode`, `--model`, `--mcp-config`, `--tools` and others from the options.

### Input lines (stdin, NDJSON)

User message, same shape as `SDKUserMessage`:

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Describe this"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"..."}}]},"parent_tool_use_id":null,"priority":"next","uuid":"..."}
```

`priority`: `"next"` (default) is read after the current tool calls finish. `"later"` waits for the next turn. `"now"` interrupts, or with `origin:{kind:"human"}` it backgrounds work and reads the message immediately (v2.1.286+).

Control request (from the SDK's `sdk.d.ts`):

```json
{"type":"control_request","request_id":"r1","request":{"subtype":"interrupt","cancel_queued":true}}
{"type":"control_request","request_id":"r2","request":{"subtype":"set_permission_mode","mode":"plan"}}
{"type":"control_request","request_id":"r3","request":{"subtype":"set_model","model":"sonnet"}}
```

Replies use `{"type":"control_response","response":{...}}` and echo `request_id`. `{"type":"control_cancel_request","request_id":...}` withdraws a request. The inner `subtype` union in 0.3.332 includes: `initialize`, `interrupt`, `can_use_tool`, `set_permission_mode`, `set_model`, `set_max_thinking_tokens`, `mcp_status`, `mcp_call`, `mcp_set_servers`, `mcp_reconnect`, `mcp_toggle`, `get_context_usage`, `get_session_cost`, `get_usage`, `list_models`, `rewind_files`, `reload_skills`, `reload_plugins`, `stop_task`, `background_tasks`, `get_task_output`, `file_suggestions`, `elicitation`, `request_user_dialog`, `hook_callback`, `apply_flag_settings`, `update_settings`, `rename_session`, and more.

Permission prompts flow the other way. The CLI sends a `control_request` with `subtype:"can_use_tool"` (`tool_name`, `input`, `permission_suggestions`, `blocked_path`, `decision_reason`...), and the host answers with a `PermissionResult` (`{behavior:"allow",updatedInput}` or `{behavior:"deny",message}`). **Not confirmed**: the docs never describe this envelope as a stable public protocol for non-SDK clients. The SDK types are the only spec. If you go with D, generate types from `sdk.d.ts` and gate features on `system/init.capabilities`.

### Output lines (stdout)

- `{"type":"system","subtype":"init", session_id, cwd, model, tools[], mcp_servers[], permissionMode, slash_commands[], terminal_slash_commands[], skills[], plugins[], apiKeySource, claude_code_version, capabilities[] ...}`. This is the first event, unless SessionStart hook events or `plugin_install` events come before it. `apiKeySource:"none"` means OAuth or subscription auth.
- `{"type":"assistant","message":<BetaMessage with text/thinking/tool_use blocks>,"parent_tool_use_id":null|"toolu_..."}`. `aborted:true` marks a message cut off by an interrupt. `supersedes:[uuid]` says to replace earlier messages.
- `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":...}]},"tool_use_result":...}`. Tool results come back as user messages.
- `{"type":"stream_event","event":<raw API stream event>}`, only with `--include-partial-messages`, and for the main thread only.
- `{"type":"result","subtype":"success"|"error_during_execution"|"error_max_turns"|..., result, session_id, total_cost_usd, usage, modelUsage, permission_denials[], ...}`. Find it by `type`. More messages (task notifications) can follow and start another turn.
- Also `system/api_retry`, `system/compact_boundary`, `system/permission_denied`, `system/local_command_output`, `task_started` / `task_progress` / `task_notification`, `hook_started` / `hook_response` (`--include-hook-events`), `rate_limit_event`, `prompt_suggestion`, and others. The `SDKMessage` union has about 40 members.

Subagents: their messages carry `parent_tool_use_id`. `--forward-subagent-text` adds their text and thinking blocks, so you can rebuild a nested tree.

### Slash commands and skills in `-p`

From the headless page:

> * User-invoked skills and custom commands work. Include `/skill-name` in the prompt string and Claude Code expands it before running.
> * Skills from MCP servers aren't supported.
> * Built-in commands that only run in the terminal interface, such as `/login`, aren't available.
> * `/model`, `/effort`, `/fast`, `/color`, and `/rename` accept the value as an argument [...] `/mcp` with no argument prints a text summary.
> * To change a setting, pass `key=value` to `/config` [...]

`/compact` and `/clear` work in streaming sessions. A built-in that isn't available returns `/theme isn't available in this environment.` with no model turn.

### Other `-p` behaviors to know

- Without `--bare`, `-p` loads hooks, skills, plugins, MCP, CLAUDE.md and auto memory "as an interactive session would". **`--bare` never reads OAuth or the keychain**, so subscription auth fails under it. The docs say "`--bare` [...] will become the default for `-p` in a future release." **Not confirmed**: how to opt out once that ships. This is a direct risk to approach D on subscription auth.
- `-p` skips the workspace trust dialog and per-server `.mcp.json` approval.
- `-p` and SDK sessions are hidden from the `/resume` picker and from plain `claude --continue`, but they resume by ID (`claude --resume <id>`), so the user can carry an Orbital chat into the TUI.
- Running two processes on one session ID writes both into one transcript and can lose messages. Use `--fork-session`.
- Stopping a run: SIGINT or `interrupt()` ends the turn cleanly. SIGTERM exits with 143 and leaves the turn unfinished.

---

## 4. Claude Agent SDK (TypeScript)

Docs: [overview](https://code.claude.com/docs/en/agent-sdk/overview), [TS reference](https://code.claude.com/docs/en/agent-sdk/typescript), [Claude Code features](https://code.claude.com/docs/en/agent-sdk/claude-code-features), [streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode), [user input](https://code.claude.com/docs/en/agent-sdk/user-input), [skills/commands](https://code.claude.com/docs/en/agent-sdk/skills).

### Binary and versions

- The SDK **spawns a Claude Code binary** and talks the stream-json protocol to it. It "bundles a native Claude Code binary for your platform as an optional dependency" (`@anthropic-ai/claude-agent-sdk-win32-x64`, about 380 MB). "The SDK version tracks the bundled Claude Code version." So SDK 0.3.332 runs CLI 2.1.332.
- It does **not** use the `claude` on PATH unless you set `pathToClaudeCodeExecutable`. For Orbital, pointing it at the user's installed `claude` keeps one binary, one auto-update channel, and matches policy (an unmodified binary the user installed). The catch: the SDK's types can run ahead of an older installed CLI, so feature-detect with `capabilities`.
- `spawnClaudeCodeProcess(options)` lets the host spawn the process itself (VM, wrapper, custom env).

### Does it pick up the user's login?

Yes, in practice. The bundled binary is the same CLI, and it reads the same credential store (`%USERPROFILE%\.claude\.credentials.json`, or `$CLAUDE_CONFIG_DIR/.credentials.json`) and the same precedence: cloud provider → `ANTHROPIC_AUTH_TOKEN` → `ANTHROPIC_API_KEY` → `apiKeyHelper` → `CLAUDE_CODE_OAUTH_TOKEN` → profiles → `/login` OAuth ([authentication](https://code.claude.com/docs/en/authentication)). The docs refer to "Terminal, VS Code extension, and Agent SDK logins" and say claude.ai connectors load "when the session authenticates with your claude.ai login", which confirms SDK sessions run on claude.ai logins. `query.accountInfo()` returns `subscriptionType`, `tokenSource` and `apiKeySource`.

Two gotchas:

- `options.env` **replaces** the child environment rather than merging with it. Pass `{...process.env, CLAUDE_CONFIG_DIR, ...}`, or the user's profile dir (for example `~/.claude-personal`) is lost.
- In `-p`/SDK runs, `ANTHROPIC_API_KEY` "is always used when present", so a stray key in the environment silently overrides the subscription.

### Skeleton for a chat UI

```ts
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

const inbox = new AsyncQueue<SDKUserMessage>();          // fed by the renderer
const q = query({
  prompt: inbox,                                          // streaming input = multi-turn, images, interrupt
  options: {
    cwd: worktreePath,
    pathToClaudeCodeExecutable: installedClaudePath,      // the user's own, unmodified binary
    env: { ...process.env },                              // keep CLAUDE_CONFIG_DIR, PATH
    // settingSources omitted = ["user","project","local"], same as the CLI
    systemPrompt: { type: "preset", preset: "claude_code" }, // default is a *minimal* prompt
    includePartialMessages: true,
    resume: savedSessionId,                               // or sessionId: newUuid
    canUseTool: async (tool, input, { suggestions, signal }) =>
      renderer.askPermission(tool, input, suggestions, signal), // incl. AskUserQuestion, ExitPlanMode
    hooks: { PostToolUse: [{ hooks: [async (i) => { renderer.toolDone(i); return {}; }] }] },
  },
});
for await (const msg of q) renderer.push(msg);

// controls (streaming mode only)
await q.interrupt();
await q.setPermissionMode("plan");
await q.setModel("sonnet");
const cmds = await q.supportedCommands();   // for the slash menu
const mcp  = await q.mcpServerStatus();
const ctx  = await q.getContextUsage();
```

Notes:

- **System prompt.** The TS reference lists the `systemPrompt` default as "`undefined` (minimal prompt)". For real Claude Code behavior, pass `{ type: "preset", preset: "claude_code" }` (optionally with `append`). This was not compared against the CLI's prompt byte for byte, so whether the preset is identical to the interactive prompt is **not confirmed**.
- **Settings.** Omitting `settingSources` loads user, project and local settings: CLAUDE.md, rules, skills, commands, agents, settings hooks, `.mcp.json`. Managed policy and `~/.claude.json` always load.
- **`canUseTool`** fires only when the permission flow would prompt. Calls that rules, `allowedTools` or the mode auto-approve never reach it, so use a `PreToolUse` hook to see everything. `AskUserQuestion` goes through `canUseTool`: return `updatedInput: {questions, answers}`. With `toolConfig.askUserQuestion.previewFormat: "html"`, options can carry an HTML preview.
- **Slash commands**: send `/name args` as the prompt text. `system/init.slash_commands` lists what works headless, and `terminal_slash_commands` lists the TUI-only ones.
- **Sessions**: `resume`, `forkSession`, `continue`, `sessionId`. Module helpers include `listSessions`, `getSessionInfo`, `renameSession` and `deleteSession`.
- **Other exports**: `/bridge` and `/browser` (claude.ai remote-session transports, marked `@alpha`) and `/core` (a smaller bundle). The alpha transports aren't relevant to Orbital.

---

## 5. Transcripts and hooks as an event feed

**Transcripts** ([sessions](https://code.claude.com/docs/en/sessions#where-transcripts-are-stored)) live at `~/.claude/projects/<project>/<session-id>.jsonl`, where `<project>` is the cwd with every non-alphanumeric character replaced by `-` (paths over 200 characters are truncated and hashed). The location moves with `CLAUDE_CONFIG_DIR`, and `CLAUDE_CODE_PROJECT_DIR_NAME` can pin the name. Retention defaults to 30 days (`cleanupPeriodDays`). The docs warn:

> The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release.

A local sample from CLI 2.1.332 has records of type `user`, `assistant` (with `message`, `parentUuid`, `isSidechain`, `uuid`, `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version`), `attachment`, `ai-title`, `permission-mode`, `mode`, `file-history-snapshot`, `queue-operation`, `api-request*`, and others. The `message` payloads look like Messages API content blocks, the same ones stream-json emits.

Tailing alongside a live TUI is feasible: the file is append-only JSONL, written continuously. But it is unsupported, has no streaming deltas (whole messages only), and its record types churn. Use it for a read-only mirror, with the parser isolated and every unknown record tolerated.

**Hooks** are the documented feed. Every hook gets `session_id` and `transcript_path`. The events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Notification`, `Stop`, `SubagentStop`, `PreCompact`, `SessionEnd`, ...) carry tool names, inputs and results as JSON. Orbital already uses them for status (see `docs/claude-code-hooks.md`). A robust mirror pairs them: hooks for timing and tool events (stable), and `transcript_path` reads for message text.

---

## 6. Hybrid options and the VS Code precedent

### How the official VS Code panel works ([vs-code](https://code.claude.com/docs/en/vs-code))

- "The extension bundles its own copy of the CLI [...] for the chat panel." The `claudeProcessWrapper` setting swaps in a different `claude` executable. Subscription sign-in works ("no API key is required"). The panel and the CLI share `~/.claude/settings.json` and conversation history, so `claude --resume` picks up panel chats.
- The panel offers only a subset of commands ("Not all built-in Claude Code commands are available in the extension"), and has no `!` bash shortcut and no tab completion.
- The protocol between the panel and its CLI process is **not documented**. The SDK carries entrypoint tags (`sdk-ts`, `sdk-py`, `sdk-cli`), there's a `CLAUDE_CODE_ENTRYPOINT` env var, and the `can_use_tool`/`request_user_dialog` controls exist. All of that points to the same stream-json control protocol the SDK uses, but this is **not confirmed**.
- It is first-party, so its subscription use is "ordinary use of [...] native Anthropic applications". A third-party copy of the design doesn't inherit that status (§1).

### The IDE MCP channel (the reverse direction)

When the extension is active, it runs a local MCP server that the terminal CLI connects to:

- It listens on `127.0.0.1` on a random port (10000-65535), over plain `ws://`.
- Each activation writes a fresh auth token to `~/.claude/ide/<port>.lock` (or `$CLAUDE_CONFIG_DIR/ide/`), mode 0600 in a 0700 dir. The CLI sends the token as the `X-Claude-Code-Ide-Authorization` header.
- The CLI uses the channel to open diffs in the native diff viewer, read the selection or active file for context, and run notebook cells. The only tools visible to the model are `mcp__ide__getDiagnostics` and `mcp__ide__executeCode`.

Orbital could pose as an IDE so the TUI in its PTY sends diffs and selections to Orbital's panels (approach F). **Not confirmed**: the lock-file JSON fields and the non-model MCP tools (openDiff and similar) are undocumented. Doing this means reverse-engineering, and it can break on any release.

### Mods (new, and probably the strongest hybrid)

[Mods](https://code.claude.com/docs/en/plugins/mods/overview) (v2.1.287+) are plugins whose JS/TS handlers run **inside** the interactive Claude Code process. Per the docs, a mod can observe `tool.call`, prompts, turns and token usage. It can "submit a prompt as if you had typed it", hold a tool call while asking the user, and draw panes in the TUI. It reaches the outside world through the mods API (files, processes, network requests).

For Orbital, a small mod could stream structured events over a localhost socket to a rendered side view, and take prompts back from Orbital. The real TUI stays the harness and the subscription path stays the plainly permitted one. Limits: what a mod draws appears in the terminal (and the VS Code panel), not in Orbital's HTML; drawing does nothing under `-p`/SDK; users must install the plugin, which is unsandboxed and policy-controllable by admins; the API is young. **Not confirmed**: whether the mods API exposes full assistant text and streaming deltas, which would be needed for a faithful markdown mirror. Check the [mods reference](https://code.claude.com/docs/en/plugins/mods/reference).

### Overlay/mirror

Keep the PTY and xterm as the source of truth. Render a "reading view" next to it (or toggled over it) from hooks, the transcript, or a mod. Input, approvals and TUI-only commands stay in the terminal, so there is no fidelity loss. The view only has to render: markdown, images, clickable file refs, artifacts.

---

## 7. Gaps in headless/SDK mode compared with the TUI

| Area | Headless / SDK |
|---|---|
| TUI-only commands | Not available: `/login`, `/theme`, `/terminal-setup`, interactive pickers and dialogs. Listed in `init.terminal_slash_commands`. `/config` takes only `key=value`. `/model` etc. need an argument. The host has to rebuild menus with `supportedCommands()`, `supportedModels()` and `mcpServerStatus()`. |
| Auth and onboarding | No `/login` UI. The user signs in with the real CLI (or `claude auth login`) first. |
| Plan mode | Supported: `permissionMode:"plan"` / `setPermissionMode`. Plan approval arrives as an `ExitPlanMode` tool call through `canUseTool`, and the host renders the plan. Resuming in plan mode under `-p` needs `--permission-prompt-tool`. |
| Todo list | No built-in widget. The todo/task tool calls show up as `tool_use` blocks, and the host renders them. |
| Background tasks | `task_started` / `task_progress` / `task_notification` / `background_tasks_changed` messages, plus `stopTask()` and `backgroundTasks()`. The host builds the UI. |
| Subagents | `parent_tool_use_id` on messages, and `--forward-subagent-text` for full text. Partial `stream_event` deltas cover the main thread only. |
| Images | Base64 `image` blocks in streaming input. Single-shot string prompts can't carry them. |
| Permissions | `canUseTool` sees only calls that would prompt. Rule edits go through `updatedPermissions` suggestions. |
| Mods | Their hooks run, but nothing they draw appears. |
| Session picker | `-p`/SDK sessions are hidden from `/resume` and plain `--continue`, but resumable by ID. |
| Trust | No workspace trust dialog; project hooks and `.mcp.json` run in untrusted folders. |
| Titles | A `-p` run started directly from a shell gets no generated title. Not confirmed for SDK sessions. |
| Billing | With an API key, runs are billed as "Agent SDK usage" (covered by the Max/Ultra/Team credits). On a plan login, they draw from plan limits. |

---

## Sources

- https://code.claude.com/docs/en/agent-sdk/overview
- https://code.claude.com/docs/en/legal-and-compliance
- https://code.claude.com/docs/en/authentication
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/agent-sdk/typescript
- https://code.claude.com/docs/en/agent-sdk/claude-code-features
- https://code.claude.com/docs/en/agent-sdk/skills
- https://code.claude.com/docs/en/agent-sdk/user-input
- https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/vs-code
- https://code.claude.com/docs/en/plugins/mods/overview
- https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans
- https://www.anthropic.com/legal/consumer-terms
- `@anthropic-ai/claude-agent-sdk@0.3.332` tarball (`sdk.d.ts`, `sdk.mjs`, `manifest.json`, `README.md`)
- Secondary: The Register 2026-02-20, VentureBeat (harness enforcement timeline)
