# Chat

Chat is a second way to look at an agent tab. The terminal shows the agent's
TUI. Chat shows the same conversation as messages, tool cards, diffs and
artifacts. You can flip a tab between the two at any time.

Chat does not replace your agent. It drives the Claude Code you already have
installed, so your own settings, skills, MCP servers, hooks, `CLAUDE.md` files
and permission rules all apply. Nothing about your setup moves into Orbital.

## What you need

- Your own Claude Code install.
- Either a Claude Code login (subscription) or your own Console API key.

Orbital talks to Claude Code through the Claude Agent SDK. It does not bundle a
Claude binary and does not provide access to Claude. Your use is covered by
Anthropic's [Usage Policy](https://www.anthropic.com/legal/aup) and
[Commercial Terms](https://www.anthropic.com/legal/commercial-terms), the same
as in the terminal.

## Billing

By default, Chat uses the login Claude Code already has for that profile. A
Pro or Max subscription bills as it does in the terminal.

You can instead set a Console API key per profile in Settings. When a key is
set it takes precedence over the login, and usage bills to your Console
account. The key is stored encrypted with the OS keychain (Electron
`safeStorage`) and is never shown again after you save it, only its last four
characters. If the keychain is unavailable on your machine, keys can't be
stored.

Orbital never reads, stores, logs or sends your claude.ai credentials or
tokens. Logging in happens in Claude Code (`claude auth login`), not in Orbital.

Cost figures shown on a subscription are estimates at API prices. They tell you
roughly how much a session would have cost, not what you were charged.

## Chat and terminal on one session

Both views are the same Claude session. Switching does not start a new
conversation.

- Terminal to Chat: Orbital reads the session's transcript so the turns you
  took in the terminal show up as messages. This is best effort. Very long
  sessions show only the most recent 2000 items, and tool output is trimmed.
  Slash commands appear as plain `/command` lines, and system-injected text is
  hidden.
- Chat to Terminal: the terminal resumes the same session id.

If a turn is running or a permission request is open when you switch, Orbital
asks first. Switching anyway interrupts the turn.

## Artifacts

When the agent writes an HTML or Markdown file for you to look at, Chat shows
it as an artifact.

- Artifacts are local. HTML renders in a sandboxed frame with no access to
  Orbital, your files or your cookies.
- Links open in your browser, not inside the frame.
- Publishing to claude.ai is optional. It goes through Claude Code's own
  tooling, and only when that tooling is available in your setup. Orbital does
  not upload anything itself.

## Where your data goes

- Sessions are stored by Claude Code, in the profile's projects folder:
  `<profile config dir>/projects/<project slug>/<session id>.jsonl`. Orbital
  reads these files and does not keep a second copy.
- Messages go from Claude Code to Anthropic, exactly as in the terminal.
- API keys stay in the OS keychain and are only passed to the Claude process
  you started.
- Orbital sends no telemetry about your chats.

## Other agents (experimental)

Codex and agents that speak the Agent Client Protocol (ACP) can use Chat too.
These are experimental. Expect missing features and rough edges compared with
Claude, and fall back to the terminal view when something looks wrong. Setup,
billing and data handling for those agents are theirs, not Orbital's.

## Setup check

Before a tab opens in Chat, Orbital checks the profile's agent. The result is
cached and you can re-run it from the message.

| Message | What it means | What to do |
|---|---|---|
| Not installed | Orbital can't find the `claude` command. | Install Claude Code, then re-check. |
| Logged out | Claude Code has no valid login for this profile, or the API key was rejected. | Run `claude` and `/login` in a terminal tab, or fix the key in Settings. |
| Rate limited | The account hit a usage limit. | Wait for the reset, or switch to an API key. |
| Timed out | The check got no answer in time. | Check your network and re-check. |
| Failed | Something else went wrong. | Read the message. It includes the underlying error. |
| Not supported | This agent has no Chat driver. | Use the terminal view. |

If the check has already failed, new tabs open in the terminal view. If it
fails after a tab opened in Chat, the tab switches to the terminal and leaves
the reason in the conversation, so a problem here never blocks you from working.
