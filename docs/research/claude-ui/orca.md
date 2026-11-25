# Orca (stablyai/orca): how it puts a chat UI on Claude Code

- Repo: https://github.com/stablyai/orca (site: https://orca.dev)
- Commit read: `ebd7a8bbf1bb9f60da97edc2d8b20517b731727f` (2026-11-25)
- License: MIT, "Copyright (c) 2026 Lovecast Inc."
- Stack: Electron + React + Tailwind, `node-pty`, `@xterm/xterm` 6 beta, `@anthropic-ai/claude-agent-sdk` pinned at `0.3.330` (`package.json`)
- Scale: about 27k lines in `src/main/claude`, 126k in `src/main/native-chat`, and 96k in `src/renderer/src/components/native-chat` (tests and fixtures excluded). This is not a small project to copy from.

File paths below are relative to the repo root.

## Overview

Orca is an "agent IDE". It is a desktop cockpit that runs coding-agent CLIs (Claude Code, Codex and about 40 others) in parallel git worktrees. It adds orchestration (a coordinator agent that starts workers), review tools, a built-in browser, a mobile companion app, remote hosts and "bots" that answer from Slack, Linear or GitHub. On the surface it covers the same ground as Orbital, with far more breadth.

For our question, the important feature is **"Chat or Terminal"**: any supported agent can run either as a raw TUI in a terminal or in Orca's own chat UI ("native chat"), and a conversation can move between the two.

![Orca main window: coordinator chat, worker chats, and the mobile app](screenshots/orca-hero.jpg)

![The same Claude conversation in Orca's chat UI (left) and the Claude Code TUI (right)](screenshots/orca-chat-or-terminal.jpg)

## Feature set (README + docs/site/content/docs)

- **Chat UI or terminal** for each agent, chosen per agent under Settings → Agents (**Chat | CLI**). Fresh installs default to Terminal. You can continue a conversation in the other mode (`docs/site/content/docs/agents/native-chat.mdx`).
- **Orchestration**: a coordinator agent splits the work, starts worker agents in their own worktrees and collects their results.
- **Parallel worktrees**, plus GitHub/Linear task lists that start a workspace for each task.
- **Review AI output**: diff review with notes on specific lines that are sent back to the agent; commit and PR message drafting; failing checks or PR comments sent back to the agent.
- **Design mode**: click an element in the built-in browser to copy its HTML, styles and selector into the agent chat.
- **Orca CLI** (`orca ...`): agents can create worktrees, start workers, drive the browser, schedule automations and share artifacts.
- **Run anywhere**: a Remote Orca Server (`orcad`), SSH hosts or per-worktree cloud VMs.
- **Mobile app** (iOS and Android): notifications and replies in a chat view.
- **Bots**: Slack, Linear or GitHub requests run on your own Claude Code or Codex.
- **Accounts**: multiple Claude and Codex accounts with hot-swap; usage and rate-limit display in the status bar.
- **Plugins**: themes, editors, panels.
- **Composer**: `/` slash commands and skills (agent-aware), `@` file mentions, model, effort and permission-mode pills, file and image attachments, voice input, a queue, and drafts persisted to IndexedDB.

![Annotate AI diffs](screenshots/orca-annotate-ai-diffs.jpg)
![Orchestration](screenshots/orca-orchestration.jpg)
![Parallel worktrees](screenshots/orca-parallel-worktrees.jpg)
![Git integration](screenshots/orca-git-integration.jpg)
![Design mode](screenshots/orca-design-mode.jpg)

## Architecture

Orca has **two separate chat paths** for Claude:

1. **Structured chat** (new chats when the agent is set to "Chat"): Orca drives Claude Code headlessly through the **Claude Agent SDK**, using the SDK's streaming-input `query()`. The SDK spawns **the user's own installed `claude` CLI** in stream-json mode, and Orca renders the SDK messages itself. No terminal is involved.
2. **Terminal-backed chat** (a chat *view* over an existing terminal session): Claude Code's TUI runs in a PTY as usual. Orca **tails the session's `~/.claude/projects/**/<session>.jsonl` transcript** and renders it as chat. Global **hooks** report status, the session id and the transcript path. When you send from the chat composer, Orca **types into the PTY**: it clears the line, writes the body, then sends Enter after a delay. Approvals are answered by keystrokes such as `1`.

```mermaid
flowchart LR
  subgraph Renderer["Renderer (React)"]
    NC["Native chat UI<br/>react-markdown + shiki<br/>tool cards / diffs / visuals"]
    XT["xterm.js terminal pane"]
  end
  subgraph Main["Electron main / orcad runtime"]
    SA["Claude structured adapter<br/>src/main/claude/structured/*"]
    SDK["@anthropic-ai/claude-agent-sdk query()<br/>canUseTool, setModel, interrupt..."]
    TW["Transcript watcher<br/>src/main/native-chat/transcript-*"]
    HS["Hook HTTP listener<br/>src/main/agent-hooks"]
  end
  subgraph Daemon["Terminal daemon (node-pty)"]
    PTY["claude (TUI)"]
  end
  CLI1["user's claude CLI<br/>--output-format stream-json<br/>--input-format stream-json"]
  SA --> SDK -->|spawnClaudeCodeProcess| CLI1
  CLI1 -->|SDK messages + control_request| SDK --> SA -->|journal items over IPC| NC
  NC -->|send / interrupt / model / approve| SA
  XT <--> PTY
  PTY -->|writes ~/.claude/projects/*.jsonl| TW --> NC
  PTY -->|hooks in ~/.claude/settings.json curl POST| HS --> NC
  NC -->|"keystrokes (clear, body, Enter, '1')"| PTY
```

PTYs live in a separate terminal daemon (`src/main/daemon/`, which has its own `AGENTS.md`). The structured sessions run in the main/runtime process. The same runtime can be served headless by `orcad` (`src/main/orcad/`) for remote and mobile use.

## Claude integration in detail

### Structured chat = Agent SDK, but on the user's CLI binary

Core file: `src/main/claude/claude-stream-json-connection.ts`.

```ts
// lazy import so only structured Claude pays for it
claudeAgentSdk ??= import('@anthropic-ai/claude-agent-sdk')
...
const inbox = createClaudeUserMessageQueue()          // async-iterable prompt stream
const session = query({
  prompt: inbox.messages,                             // streaming input mode
  options: {
    ...launch.options,
    cwd: launch.cwd,
    env: withOrcaClaudeChatEntrypoint(env, process.platform), // CLAUDE_CODE_ENTRYPOINT=orca
    pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable, // user's installed claude
    spawnClaudeCodeProcess: spawner.spawn,            // Orca owns the child process
    canUseTool, onUserDialog
  }
})
for await (const msg of session) handlers.onMessage(msg)
```

Points to note:

- **The SDK's bundled Claude binary is not used.** A comment in `claude-structured-launch-resolution.ts` says: *"Always Orca's resolved user CLI: the SDK's bundled binaries are excluded from the install."* As a result, chat mode runs the same Claude Code version, settings, plugins, skills, MCP config and login that the user's terminal runs.
- **Orca owns process spawning** through the SDK's `spawnClaudeCodeProcess` hook (`src/main/claude/child-process/claude-agent-sdk-process-spawn.ts`). This lets Orca handle Windows `.cmd` quoting, prove that the process tree has exited, and kill orphaned children.
- Base options (`src/main/claude/structured/launch/claude-structured-launch-resolution.ts`):

  ```ts
  export const CLAUDE_STRUCTURED_BASE_OPTIONS = {
    includePartialMessages: true,                       // token streaming
    systemPrompt: { type: 'preset', preset: 'claude_code' }, // stock Claude Code prompt
    settingSources: ['user', 'project', 'local'],       // load the user's CLAUDE.md/settings/hooks
    supportedDialogKinds: [],
    extraArgs: { 'replay-user-messages': null }
  }
  ```

  Each launch adds `resume: <id>` when a transcript exists, otherwise `sessionId: <uuid>`. A rewind fork uses `resume + resumeSessionAt + forkSession`. Other per-launch additions are `permissionMode`, `additionalDirectories` (attachment store, chat scratch folder), `plugins: [{type:'local', path: <bundled visuals plugin>}]` and passthrough of the user's configured CLI args.
- Env set on the child: `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` (an authoritative idle frame, used to close turns), `CLAUDE_CODE_ARTIFACT=1` (comment: *"SDK entrypoints hide Claude's Artifact tools unless this is set"*, `launch/claude-artifact-env.ts`), `CLAUDE_CODE_ENTRYPOINT=orca`, and `ORCA_CHAT_SCRATCH_DIR`.
- **Live controls** go through SDK control requests, wrapped with timeouts in `src/main/claude/sdk-transport/claude-agent-sdk-control-requests.ts`:
  - `interrupt({cancelQueued})`, `cancelAsyncMessage`
  - `setModel`, `setPermissionMode`, `applyFlagSettings({effortLevel, fastMode})`
  - `supportedModels`, `getContextUsage`, `getSettings`, `renameSession`
  - `stopTask`, `backgroundTasks`
  - MCP: status, reconnect, toggle, authenticate, OAuth callback
  - `setPromptSuggestionsPaused`

  Several of these are runtime methods missing from the SDK's `Query` type, and Orca feature-detects them.
- **Model list and slash-command catalog** come from the installed CLI. `src/main/claude/command-catalog/claude-command-catalog-probe.ts` writes a raw `{"type":"control_request","request":{"subtype":"initialize"}}` to a short-lived `claude` process's stdin. That lists the commands without spending an API turn. The docs say the model choices "come from the installed Claude CLI on that host (not a hardcoded list)".
- **Slash commands at runtime** are sent as plain user text (for example `/compact ...`) in a user message (`structured/turns/claude-structured-command-dispatch.ts`).
- **Images** in the composer become Anthropic `image` content blocks, either base64 or URL (`structured/dispatch/claude-structured-dispatch-content.ts`).
- The `journal/` folder turns SDK messages (stream events, assistant/user/tool results, `result`, retries, rate limits) into Orca's own persisted "journal" items. The renderer draws those items. Mobile and remote clients reuse them.

### Permission prompts and plan mode

`src/main/claude/structured/permissions/claude-structured-inbound-control.ts` uses the SDK **`canUseTool`** callback, not `--permission-prompt-tool` and not hooks:

```ts
const USER_ANSWERED_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])
const canUseTool: CanUseTool = (toolName, input, options) => {
  if (fullAccess && !needsUserAnswer(toolName, options))
    return Promise.resolve({ behavior: 'allow', updatedInput: input, toolUseID })
  return new Promise((resolve) => {
    const prompt = deps.prompts.register({ toolName, input, suggestions: options.suggestions, settle: resolve, ... })
    options.signal.addEventListener('abort', cancel, { once: true }) // settle(null) = no reply
    deps.emit({ type: 'prompt', sessionId, prompt })                  // -> UI card
  })
}
```

- `AskUserQuestion` becomes an interactive question card. `ExitPlanMode` becomes a plan-approval card. Even in Full access mode, Orca does not answer these two on the user's behalf.
- After a plan is approved, Orca calls `setPermissionMode` to leave plan mode (`permissions/claude-plan-approval-mode.ts`).
- Permission modes map as follows (`launch/claude-structured-permission-options.ts`): `ask → default`, `accept-edits → acceptEdits`, `auto → auto`, `full-access → --dangerously-skip-permissions` (passed as a raw extra arg because older binaries reject the SDK's typed bypass flag), and `own` omits the mode so the user's `defaultMode` applies.
- `onUserDialog` always returns `cancelled`.

### Terminal-backed chat: transcripts + hooks + keystrokes

- **Hooks**: Orca installs managed hooks into `~/.claude/settings.json` (per config dir) for these events: `SessionStart`, `UserPromptSubmit`, `Stop`, `StopFailure`, `SubagentStart/Stop`, `TeammateIdle`, `PreToolUse`, `PostToolUse(Failure)`, `PermissionRequest`, `PostCompact`, `SessionEnd`, `Elicitation`. See `src/main/claude/hooks/claude-managed-hook-events.ts`.
  - The hook is a generated `.sh`/`.cmd` script that curls the payload to Orca's local HTTP listener (`src/main/claude/hooks/hook-script.ts`). Endpoint coordinates are re-sourced from `{userData}/agent-hooks/endpoint.env|.cmd`, so terminals survive an Orca restart.
  - For `PermissionRequest` and `PreToolUse`, the script prints Orca's decision back to Claude Code, holding up to about 122 s (`claude-hook-decision-script.ts`). Orca, a coordinator agent or a person can answer a terminal agent's permission request this way.
  - A status-line script emits OSC title events for state dots.
- **Transcript tailing**: `src/main/native-chat/transcript-watch.ts`, `transcript-reader.ts` and `transcript-decoding/transcript-line-decoders-claude.ts` parse Claude's JSONL into chat messages. For example, edit diffs come from `toolUseResult.structuredPatch`. The exact path comes from the hook payload's `transcript_path`, with a polling fallback that searches by session id.
- **Sending**: `src/renderer/src/components/native-chat/session/terminal/send/native-chat-pty-send-queue.ts` runs a per-PTY queue of "clear, body, delayed Enter" so sends don't interleave. Stop sends Esc; the comment notes that Esc-Esc at an idle prompt means rewind in Claude. Approvals send `'1'` (`src/shared/native-chat/native-chat-agent-support.ts`). There is also an ANSI-stripping scrollback scrape fallback (`.../assembly/native-chat-scrape-fallback.ts`).

### Switching between modes

"Continue in terminal" and "Continue in chat" **copy** the conversation. `src/main/claude/transcripts/claude-conversation-copy.ts` writes a new transcript, and the new side resumes it (`claude --resume` or the SDK's `resume`). A session is never shared live between a PTY and the SDK.

## Auth

**Subscription login is the default. Orca never handles tokens itself in chat mode. It runs the user's `claude` binary and lets that binary use its own stored credentials.**

- Docs (`agents/claude-code.mdx`): "Log in once from any terminal. Orca picks up `~/.claude` automatically."
- Env scrubbing (`src/main/claude/child-process/claude-child-process-environment.ts`, `src/main/claude-accounts/runtime-auth/environment.ts`): the inherited env loses `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK` and auth-like `ANTHROPIC_CUSTOM_HEADERS`. The comment reads: *"Always supply scrubbed env to prevent ambient auth leaks."* Keys from the launch's own configured env are re-applied after scrubbing.
- `src/main/claude/configuration/claude-rejected-api-key.ts`: *"Non-interactive Claude bills even rejected API keys; omit them to match the TUI's login."* It reads `customApiKeyResponses` from Claude's global config and drops `ANTHROPIC_API_KEY` if the user rejected that key in the TUI. In practice, an API key the user approved in the TUI still works, and the OAuth login is used otherwise.
- **Multiple accounts**: each managed account is its own `CLAUDE_CONFIG_DIR`. Sign-in runs `claude auth login --claudeai` with that config dir (`src/main/claude-accounts/sign-in/claude-login-session.ts`), capturing the link for a "copy link" flow. Account switching changes which config dir a launch pins (`claude-structured-auth-policy.ts`, `launch/claude-config-dir-pin.ts`). Usage numbers are fetched "with your existing Claude Code login" (`agents/usage-tracking.mdx`). I did not trace the exact endpoint.

## Rendering

- **Markdown**: `react-markdown` 10 + `remark-gfm`, `remark-math`/`rehype-katex`, `rehype-raw` + `rehype-sanitize`, and `remend`, which repairs half-streamed markdown. The shared component is `src/renderer/src/components/comment-markdown/CommentMarkdown.tsx`, wrapped by `native-chat/markdown/NativeChatMarkdown.tsx`. Streaming text renders block by block, so an append re-parses only the tail, with an optional word fade-in (`NativeChatPacedMarkdown.tsx`).
- **Code highlighting**: Shiki 4 core with an incremental TextMate tokenizer and scheduler (`src/renderer/src/lib/syntax-highlighting/*`). Mermaid and Monaco are also dependencies, used elsewhere in the app.
- **Tool calls**: compact one-line "tool lines" grouped into collapsible "work runs" ("Worked for 4s >"). Code is in `native-chat/tools/lines`, `tools/runs`, `tools/tasks` (background tasks, subagent "crew" strip, docked task list) and `tools/pull-requests` (opened-PR cards).
- **Diffs**: `native-chat/tools/diffs/NativeChatDiffCard.tsx`, `NativeChatDiffView.tsx`, and a per-turn diff rollup. They use their own diff model (`src/shared/native-chat/tools/native-chat-diff.ts`, LCS-based) and the `diff` package.
- **Images**: markdown images and *links to image files on the host* are auto-expanded into an image paragraph (`markdown/native-chat-markdown-file-destinations.ts`). Images load through an app-specific protocol (`media/images/*`, `src/main/media/media-preview-protocol.ts`) and get a gallery and actions menu.
- **File refs and links**: a remark plugin rewrites `file:` destinations before sanitizing. Plain-text paths that exist in the workspace get linkified (`linkifyFilePaths`, existence checked over IPC). The click behavior (popover of actions vs. open) follows the terminal link setting (`links/actions/*`). Web and GitHub links get hover previews (`links/previews/NativeChatLinkPeek.tsx`, `NativeChatGitHubLinkPeek.tsx`).
- **Inline visuals (artifacts in chat)** is the most transferable idea:
  - Orca ships a tiny Claude plugin, `resources/native-chat-visuals/` (`.claude-plugin/plugin.json` + `skills/orca-chat-visuals/SKILL.md`), and loads it with the SDK `plugins` option.
  - The skill tells Claude to write a self-contained HTML file (512 KB max) into `$ORCA_CHAT_SCRATCH_DIR`, then put a directive line in its reply: `::orca-visual{file="latency-by-region-7c1e.html" title="Latency by region"}`.
  - The renderer parses the directive (`src/shared/native-chat/visuals/native-chat-visual-directive.ts`, at most 8 per message) and shows the file in an `<iframe sandbox="allow-scripts" srcDoc=...>`. That iframe has a strict CSP set in `native-chat-visual-shell.ts` (CDN allowlist, no network), auto-height, and live theme tokens (`--background`, `--chart-1..5`, ...) published into it (`media/visuals/*`).
  - Agents that can't load skills get the same instructions as a system-prompt section (`nativeChatVisualsSection`).
- Separately, `CLAUDE_CODE_ARTIFACT=1` enables Claude Code's own Artifact tools in SDK mode. I found no Orca-specific renderer for those tool calls (grep for `'Artifact'` in native-chat: not found). Orca's "artifacts" product feature is something different: public share links for HTML/Markdown via `orca artifacts share`.

## Multi-agent design

- A `StructuredAgentRegistry` (`src/main/native-chat/agent-session-wire/providers/structured-agent-registry.ts`) maps each agent to a `StructuredAgentSessionAdapter`. Capabilities such as fork, compact, rewind and thread goal are declared per agent and checked against the adapter's methods.
- Adapters found:
  - **Claude**: Agent SDK, `src/main/claude/structured/claude-structured-session-adapter.ts`.
  - **Codex**: `codex app-server` JSON-RPC, `src/main/codex/app-server/*` and `src/main/codex/structured/session-lifecycle/codex-structured-session-adapter.ts`.
  - **ACP** (Agent Client Protocol), with per-agent "dialects", `src/main/acp/*`: Grok, OpenCode/OpenCode2 (`opencode acp`), OMP, Antigravity, Copilot, Kimi, Cursor, Hermes, Kiro, Goose, Auggie, Kilo, MiMo, Droid, Qwen Code, Cline, Devin, CodeBuddy (`src/main/acp/launch/acp-launch-registry.ts`).
  - **Pi**: RPC, `src/main/pi/rpc/rpc-session-adapter.ts`.
- Terminal-backed transcript chat is supported for claude, openclaude, codex, grok, omp, opencode/opencode2 and zcode (`src/shared/native-chat/native-chat-agent-support.ts`).
- Gemini CLI: not found in the agent list (`src/shared/agent-launch/catalog/tui-agent.ts`). Google's entry is "Antigravity" over ACP.
- Any other CLI runs as a plain terminal agent.

## Session features (Claude, structured)

| Feature | How |
|---|---|
| Resume | SDK `resume: <sessionId>`; fresh chats get a deterministic `sessionId` derived from Orca's id |
| Rewind / fork | `resume` + `resumeSessionAt: <entryUuid>` + `forkSession: true` (`claude-rewind-fork.ts`) |
| Interrupt | `query.interrupt({cancelQueued})`; queued messages can be withdrawn with `cancelAsyncMessage` |
| Model switch | `query.setModel`; models listed from the CLI |
| Effort / fast mode | `query.applyFlagSettings({effortLevel \| fastMode})`, version-gated |
| Plan mode | permission mode + `ExitPlanMode` approval card + `setPermissionMode` after approval |
| Slash commands | catalog via `initialize` control request; invoked as user text |
| Context meter | `query.getContextUsage({detail:'summary'})` |
| MCP panel | `mcpServerStatus/reconnect/toggle/authenticate` |
| Subagents / background tasks | stream messages + `stopTask` / `backgroundTasks` |

## What's worth stealing

1. **The Agent SDK pointed at the user's own `claude` binary** (`pathToClaudeCodeExecutable` + `settingSources: ['user','project','local']` + `systemPrompt: {preset:'claude_code'}`). This is the cleanest way to keep the real harness, the subscription login, and the user's CLAUDE.md, hooks, skills and MCP, while getting typed messages, `canUseTool` and live controls.
2. **Scrub auth env vars** before spawning, and honor Claude's own `customApiKeyResponses`. This stops a stray `ANTHROPIC_API_KEY` from silently switching a Max user to API billing.
3. **Per-account `CLAUDE_CONFIG_DIR`** plus `claude auth login --claudeai` for multi-account support.
4. **The `initialize` control-request probe** for the slash-command and model lists, with no API turn spent.
5. **The inline-visual pattern**: a bundled skill/plugin, a per-chat scratch dir in env, a one-line `::directive{file=...}` in markdown, and a sandboxed `srcDoc` iframe with CSP and theme tokens. It is cheap and agent-agnostic, and it maps directly to our "artifacts inline or in a side panel" goal.
6. **Rewrite file links before sanitizing**, check that linkified paths exist, and auto-expand images that the agent links to.
7. **Use `canUseTool` for approvals.** Treat `AskUserQuestion` and `ExitPlanMode` as cards the user must answer, even in bypass mode.
8. **For the terminal mode we already have**: hook `transcript_path` + JSONL tail gives a read-only "chat view" of a TUI session. A `PermissionRequest` hook that blocks and prints a decision lets the cockpit approve on the TUI's behalf.

## What to avoid

- **Driving a TUI by synthesizing keystrokes** (clear → body → delayed Enter → `'1'` to approve, Esc to stop). Orca needs a per-PTY send queue, scrape fallbacks and many race comments to make it work, and it is inherently fragile. Use it only as the bridge for an already-running terminal session.
- **Sharing one live session between the PTY and the SDK.** Orca never does this; switching modes copies the transcript and resumes in a new process. Do the same.
- **Scope creep.** Orca's chat stack alone is over 200k lines and has bots, mobile, remote and 40 agents. Copy the Claude path and the visual and link ideas, not the generality.
- **Relying on undeclared SDK `Query` methods** (`getSettings`, `cancelAsyncMessage`, `renameSession`, `mcpAuthenticate`, ...). Orca feature-detects each one. If we use them we must too, and pin the SDK version, as Orca does with `0.3.330`.
- **Defaulting to bypass flags.** Orca pre-fills `--dangerously-skip-permissions` for terminal launches by default (`agents/supported.mdx`). It's a convenience we shouldn't copy without an explicit opt-in.
