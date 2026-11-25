# Claude UI research

Research for a rich chat view in Orbital that still runs the real Claude Code harness underneath. Gathered 2026-11-25.

| Doc | What's in it |
|---|---|
| [PROPOSAL.md](PROPOSAL.md) | **Start here.** Recommended approach, architecture, phases, risks, open questions |
| [orca.md](orca.md) | stablyai/orca @ `ebd7a8b`: Agent SDK chat plus terminal-backed chat, auth, inline visuals, ACP |
| [t3code.md](t3code.md) | pingdotgg/t3code @ `dc5ae5c`: Agent SDK + `codex app-server`, normalized event model, injected MCP for HTML artifacts |
| [claude-code-integration-surfaces.md](claude-code-integration-surfaces.md) | Every way to run Claude Code under a custom UI (stream-json, SDK, transcripts, hooks, IDE channel, mods), feature gaps, and the auth policy with quotes |
| [spike-phase0.md](spike-phase0.md) | Phase 0 spike results: every SDK assumption checked against the real CLI, plus two packaging fixes |
| [multi-agent-protocols.md](multi-agent-protocols.md) | ACP, Codex app-server, OpenCode/Gemini/Cursor/Amp headless modes, other GUIs, and a proposed normalized event model with a mapping table |
| [orbital-integration-points.md](orbital-integration-points.md) | Where this plugs into Orbital: launch, tabs, IPC contract, hooks/status, reusable rendering, remote access |

Screenshots are in [`screenshots/`](screenshots/): Orca (7), T3 Code (3), Vibe Kanban, and claudecodeui.

Policy quotes were checked by hand against code.claude.com on 2026-11-25. Code claims for Orca and T3 Code were spot-checked against the cloned sources.
