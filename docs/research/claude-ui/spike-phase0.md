# Phase 0 spike: results

Run 2026-11-25 on Windows 11. Versions: Claude Code 2.1.332 (native `claude.exe`, Max subscription login on a non-default `CLAUDE_CONFIG_DIR`), `@anthropic-ai/claude-agent-sdk` 0.3.332, Node 26, Electron via electron-vite. Model for real calls: `haiku`. Cost was about $0.005 per turn at API prices, on the subscription.

Code:

- `src/main/services/agents/chat/claude-sdk.ts` (launch, env, options and auth status), with 24 unit tests.
- `scripts/spike/` (a harness bundled to CommonJS like the main process, run against the real CLI: `node scripts/spike/run.mjs <outDir> [claudePath]`).

## Results

| Check | Result |
|---|---|
| Lazy ESM import from the CommonJS main bundle | **Pass.** electron-vite keeps `import("@anthropic-ai/claude-agent-sdk")` as a real dynamic import in `out/main/index.js`. The esbuild-bundled harness loads it too. |
| Subscription auth through the profile | **Pass.** `CLAUDE_CONFIG_DIR` set to the profile, inherited `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`/`CLAUDE_CODE_OAUTH_TOKEN` stripped. The `init` message reports `apiKeySource: "none"`, so the CLI used its own stored login. Orbital read no credentials. |
| `claude auth status` | **Pass.** JSON by default (`--json`). We keep `loggedIn`, `authMethod` (`claude.ai` → subscription) and `subscriptionType`, and drop email and org. |
| Full harness loaded | **Pass.** `claude_code` preset and all setting sources give 121 tools, 19 MCP servers, 153 slash commands, 114 skills and 8 plugins, the same as the terminal. `supportedCommands()` returned 153. |
| Minted session id | **Pass.** `sessionId` is honoured, and the result's `session_id` matches. |
| CLI resumes an SDK session | **Pass.** `claude -p --resume <id>` recalled a word set in the SDK turn. |
| SDK resumes a CLI session | **Pass.** `resume: <id>` recalled a word set by `claude -p --session-id`. |
| `canUseTool` | **Pass.** The callback received the `Write` call. A deny came back as a `tool_result` with `is_error: true` and `tool_result_meta[].non_execution_kind: "permission-rule"`. No file was written, and the model replied DENIED. |
| `interrupt()` | **Pass, with a caveat.** Generation stopped at 70 of 300, but the result reports `subtype: "success"`, so the driver must remember it interrupted. Catch the `interrupt()` promise: it rejects with "Query closed before response received" if the query ends first. |
| Bundled platform binary not needed | **Pass.** The whole suite ran with `@anthropic-ai/claude-agent-sdk-win32-x64` renamed away. |
| npm `.cmd` shim | **Pass.** Orbital's resolver returns `cmd.exe /c claude.cmd`. `resolveClaudeLaunch` reads npm's shim and spawns its target (`node_modules\@anthropic-ai\claude-code\bin\claude.exe`) directly, so cmd.exe never re-parses the SDK's argv. The full suite passed through an npm-shaped shim. A shim it can't read gives an error pointing to Settings → Agent. |
| Packaging | **Pass after two fixes.** (1) `electron-builder.yml` excludes `@anthropic-ai/claude-agent-sdk-*`, so the 385 MB binary isn't shipped. (2) `sdk.mjs` imports `zod` and `core.mjs` imports `@modelcontextprotocol/sdk` at runtime, but npm doesn't record auto-installed peers in `package.json`, so electron-builder left them out. The packaged app would have failed on first use. Both are now direct dependencies. `@anthropic-ai/sdk` is types-only and stays out. Verified by importing the SDK from inside the packaged `app.asar` under Orbital's own Electron runtime. |
| PTY resume | Covered by the CLI resume checks: an interactive `claude --resume` reads the same session file. Do a quick manual pass in the app during phase 1. |

## Findings that change the design

- **Hooks fire inside SDK sessions.** The profile's SessionStart hooks ran four times per session, all exiting 0. The chat tab must still pass Orbital's `ORBITAL_*` vars, so the agent can use the `orbital` CLI. So `status.ts` should ignore hook events from chat-view tabs, and let the driver's events own their status.
- **The stream event set to map.** Note there's no separate `tool_progress` event; tool output arrives as a later `user` message.
  - `system`: `init`, `status`, `hook_started`, `hook_response`, `thinking_tokens`
  - `stream_event`: `message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`. The block kinds are `text`, `thinking` and `tool_use`; the delta kinds are `text_delta`, `thinking_delta`, `signature_delta` and `input_json_delta`.
  - `assistant`: whole blocks.
  - `user`: `tool_result`, with `tool_use_result` and `tool_result_meta`.
  - `rate_limit_event`
  - `result`
- **Usage meter for free.** `rate_limit_event.rate_limit_info` carries `status`, `resetsAt` and `rateLimitType` (for example `seven_day`).
- **The `init` message is rich.** It includes `slash_commands`, `terminal_slash_commands`, `skills`, `agents`, `memory_paths`, `fast_mode_state` and `capabilities`, which is enough to fill the composer's menus without extra calls.
- **The dependency cost.** It adds `zod` and `@modelcontextprotocol/sdk` (plus `express`, `hono` and similar through the MCP SDK). The packaged asar grew from 210 MB to 226 MB. Two new high advisories (`fast-uri`, `ip-address`) were cleared with patch updates. The remaining `npm audit` items were already on `main`.

## Not checked

- macOS and Linux spawning. The same code path applies without shims there; check it in CI.
- The SDK/CLI version-drift policy. The versions match today (0.3.332 / 2.1.332). Phase 1 should log both at session start, and warn on a large gap.
