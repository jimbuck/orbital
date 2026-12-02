# Agent delegation: parents, children, and one conversation to talk to

Status: phases 1 and 2 built, and the main-process half of phase 4 (`remove_worktree`, `orbital worktree remove`, the merged-children query); phase 3 (UI) next.

## The goal

You start one prompt in a chat-view agent, at the project level or in any repo: "go work on this". That agent splits the work up. It opens worktrees, in other repos too if needed, and starts child agents in them. Children can start their own children. You can click into any worktree and watch its agent. But the only conversation you have to talk to is the one you started. Everything the children need to say goes up the tree to it, and it can check on them whenever it likes.

## What exists today

- **Starting an agent.** `orbital worktree new [--repo] [--task] --prompt "<text>"` opens a worktree and starts an agent with a first prompt (`src/main/control/dispatch.ts`, `worktree-new`). `orbital tab new agent --prompt` does the same in a worktree that already exists.
- **Chat tabs start straight away.** `createTabInWorktree` launches a chat tab as soon as it is created (`src/main/tabs.ts:29`), before the CLI call returns.
- **Agent status.** Every agent tab has a status: `idle | working | needs_attention | error | done`. A chat tab's status is derived by `chatStatusOf` (`session-service.ts:123`). It is `needs_attention` while a request is open and `working` during a turn, otherwise `idle` or `error`. Chat tabs never report `done`.
- **Identity.** CLI calls carry `ORBITAL_WORKTREE_ID` and `ORBITAL_TERMINAL_ID` from the environment. `validateEnvIds` (`control/helpers.ts:63`) checks that they belong to this workspace, not that the caller really is that tab. Any process can claim any tab id.
- **The MCP server.** Chat-view agents get a per-tab `orbital` MCP server (`orbital-mcp.ts`) with its own bearer token. A tool call there really does come from that tab.
- **Sending into a session.** `ChatSessionService.send()` refuses while a turn is running (`session-service.ts:286`). A permission prompt or a question from the agent is held *inside* the running turn, so a stuck agent can't be sent a new message. It can only be answered through `respond()`.
- **Permission modes per provider.**
  - Claude: `default | acceptEdits | plan | auto | bypassPermissions`. The Claude picker deliberately hides bypass.
  - Codex: `codexPolicyFor` (`codex-app-server.ts:102`) maps `acceptEdits` to workspace-write with approval on request, and `bypassPermissions` to full access. Every other mode, `auto` included, falls through to read-only.
- **ACP drivers** ignore the appended system prompt, and drop HTTP MCP servers unless the agent advertises `mcpCapabilities.http`.
- **Closing a tab** disposes its session and wipes its event log. After an app restart, running turns come back as `interrupted`, and sessions start lazily.

What's missing:
- **No record of who started whom.**
- **No way for a child to report back.**
- **No way to see an agent's progress from outside it**, beyond worktree status.
- **No way to message a running agent** except by typing into it in the UI.

## Design

### 1. The delegation record

A child is started through the parent's `delegate` MCP tool. Orbital writes the delegation record first, then creates the child's tab with the delegation in its config:

```ts
TabConfig.delegation = { id, parentTabId, rootTabId, depth }
```

The child's first start (its briefing and its permission mode) reads from that, so no race is possible. CLI calls never create delegations: `worktree new --prompt` from a shell stays exactly as it is today.

Table `delegations`:

| field | meaning |
|---|---|
| `id`, `seq` | a short handle per project (`@3`), like task numbers |
| `parent_tab_id` | the parent; `ON DELETE SET NULL` |
| `child_tab_id` | the child; `ON DELETE SET NULL` |
| `root_tab_id` | the top of the tree; `ON DELETE SET NULL` |
| `depth` | 1 for a direct child |
| `brief` | the prompt it was given |
| `outcome` | `null` while open, then `reported | blocked | failed | cancelled | orphaned` |
| `result` | the child's final report |
| `auto_wakes` | how many times this delegation has woken its parent automatically |
| `created_at`, `updated_at` | |

Live state is **not** stored. "Running" or "needs attention" is read from the child tab's own status, so it can't drift out of sync.

Table `delegation_messages` holds everything moving along the tree, in either direction:

| field | meaning |
|---|---|
| `id` | |
| `delegation_id` | |
| `direction` | `up` (report) or `down` (steer) |
| `kind` | `done | blocked | failed | progress | steer | answer` |
| `text` | |
| `created_at` | |
| `delivered_at` | `null` until delivered |

A tab's undelivered messages are its inbox. There is no separate inbox table.

**Who can be a child.** Children are chat-view agents on the **Claude or Codex** drivers. They are started in the chat view whatever `agentDefaultView` says. ACP agents get neither the briefing nor the MCP server today, so they can't be children until that changes.

**Limits** are settings:
- maximum depth, default 3;
- maximum open children per root, default 6;
- maximum automatic wakes per delegation, default 5;
- maximum automatic wakes per root, default 30.

When a limit is hit, the tool fails with a message the agent can act on. When a wake cap is hit, the root asks you whether to continue.

How you answer: the root shows a notice saying delivery is paused. Any message you send in the root resets the wake counters of its whole tree (every delegation's, and so the root's total), and updates the caps held back anywhere in the tree are retried. A message typed into a child delivers what waits for that child, but doesn't reset anything: the caps guard the tree, and the root is where you steer it.

### 2. Permissions for children

A child that stops on every permission prompt is useless, so children run unattended, but not without limits:

- **Claude children** run in `auto`, the classifier mode. It runs unattended but refuses clearly risky actions.
- **Codex children** run in `acceptEdits` (workspace-write, approval on request). Codex has no `auto`. Its escalation requests take the escalation path (section 5).
- **No child ever gets `bypassPermissions`**, whatever its parent runs in. The picker hides bypass for a reason, and a tree of unattended agents is the last place to bring it back.
- **Mapped per provider.** The child's start options set the mode explicitly. Today nothing sets a permission mode at start (`withSessionChoices`), so this is new.
- **Edits stay in the child's worktree.** It works in its own worktree, so its edits can't touch the parent's checkout.
- **Children can't ask the human.** `AskUserQuestion` and `ExitPlanMode` are auto-denied in children with the message "You can't ask the user. Call `report` with `blocked` and your question."

The setting `delegation.childPermissionMode` lets you tighten this (for example to `acceptEdits` for Claude too). It never loosens it beyond the above.

### 3. Tools

The tools that change state are **MCP-only**. The MCP server's per-tab token is the only identity Orbital can trust. A CLI call can claim any tab id, so it can't be allowed to steer or stop agents.

| MCP tool | who | what |
|---|---|---|
| `delegate` | any chat agent | open a worktree (or use an existing one) and start a child with a brief; returns the handle |
| `list_agents` | parent | its children, or the whole subtree: handle, worktree, repo, branch, live status, outcome, last activity, last report |
| `agent_status` | ancestor | the delegation, git summary (files changed, ahead/behind), and the last N transcript items |
| `message_agent` | ancestor | steer a child, or answer its open question (section 5) |
| `stop_agent` | ancestor | interrupt a child and mark it `cancelled` |
| `report` | child | `done`, `blocked` or `progress`, with text, to its parent |

Ancestor tools reject a handle outside the caller's subtree.

The CLI gets read-only twins for you and for scripts: `orbital agents [--all]`, `orbital agent show @3`, and `orbital agent wait @3 [...]`. A spoofed tab id there only leaks status, never control. Even so, these commands are scoped to the caller's project.

### 4. Delivery between turns

Messages are delivered to a tab **between its turns**, never mid-turn:

- **Batched.** When a tab's turn ends and it has undelivered messages that wake it, Orbital sends one message batching all of them. If the tab is idle when a message arrives, delivery happens straight away:

  ```
  [Orbital] Updates from your agents:
  - @3 (api-auth, raptor) finished: "<report>"
  - @4 (ui-login) is blocked: "<question>"
  ```

- **Only some messages wake.**
  - `done`, `blocked`, `failed` and `steer` wake the receiver.
  - `progress` waits and rides along with the next delivery, so a chatty child can't burn its parent's turns.
- **A cap on wakes.** Every automatic wake counts against the wake caps (section 1). A parent and child steering and reporting back and forth can't loop forever.
- **One send at a time.** `ChatSessionService` serializes sends, whether from you, from delivery, or from a steer. Two sends can't both pass the "no turn running" check while the session is still starting. Today the ACP driver throws in that case.
- **`ChatInput` gets an `origin`**: `human | delegation-brief | steer | agent-update`. Each driver records it on the `user` item it emits. The chat can then draw agent updates as their own item, not as if you typed them. Every driver (Claude, Codex, ACP) has to pass it through.
- **If you type while updates are pending**, they're sent with your message, still shown as their own item.
- **If the parent is in the terminal view**, `send` can't run. Messages stay undelivered, and the tab shows a badge with the count. They're delivered when it's back in the chat view.

**Waiting.** A parent delegates, then ends its turn. Reports wake it. There's no polling, and no tokens are spent while children work.

### 5. Auto-report and escalation

A child must never leave its parent waiting because the model forgot to call `report`. But a report must not fire for the wrong reasons either.

**Auto-report** happens only when **all** of these hold:
- The turn ended as `done`, so a turn that was interrupted (stopped, restarted, view switch) or errored doesn't count.
- The turn was started by a `delegation-brief`, `steer` or `answer`. A turn you typed into the child yourself stays between you and the child.
- The child didn't already call `report` in that turn.

When it fires, the child's last assistant message becomes a `done` report, marked as auto-generated. If that last message ends in a question, it's sent as `blocked`.

**Other endings:**
- A turn that ends in `error` becomes a `failed` message.
- A child that gets a permission or question request is `needs_attention` through its live status. The parent is woken with a `blocked` message holding the request's text.

**Answering a blocked child.** `message_agent` to a child with an open request answers that request through `respond()` instead of queuing a new message:

| Open request | What `message_agent` does |
|---|---|
| A question | The text is the answer. |
| A permission request | It's denied, with the text as the reason, and the child carries on with that guidance. |

To *approve* a permission request instead, call `message_agent` with `approve: true`, but only for tools the child's mode would allow anyway. A parent can never approve beyond the child's mode.

Orbital approves only where it can tell for sure what the mode allows: reads (`Read`, `Glob`, `Grep`, `LS`), and in `acceptEdits` or `auto`, edits (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) to a file inside the child's worktree. Everything else turns on permission rules and a classifier Orbital can't see, so `approve` is refused with the reason, and so is every Codex request (Codex only asks to go beyond its sandbox). The parent can still deny with guidance, or escalate.

**Escalation.** If the parent can't answer, it calls `report` with `blocked`, and the question moves up a level. At the root, the question shows up in your conversation. The root's attention badge counts every child in its tree that needs attention.

### 6. Closing, restarts and orphans

- **The parent tab closes.** Orbital asks whether to stop its children or leave them running. Stopped children are marked `cancelled`. Children left running are marked `orphaned`: their reports go to the nearest living ancestor, or to the root, or are just kept on the delegation if none is left.
- **A child tab closes.** The delegation is marked `cancelled`, and its parent gets a `failed` message: "@3 was closed".
- **Snapshot the transcript.** Before a child's event log is wiped on close, its last few transcript items are copied onto the delegation, so `agent_status` still has something to show.
- **App restart.** On startup, Orbital reconciles every open delegation:
  - A child whose last turn was `interrupted` gets a one-line "You were interrupted by an app restart. Continue." steer. It counts against the wake cap.
  - Undelivered messages are delivered once their receivers start.
  - A parent whose tab is gone is handled as a closed parent: its children are orphaned, without asking.

### 7. The briefing

The briefing goes in the appended system prompt, which both Claude and Codex support.

**For a parent** (any chat agent):
- Delegate with `delegate`, giving each child a self-contained brief, because a child sees only its prompt.
- End your turn after delegating: reports arrive as messages.
- Check in with `list_agents` / `agent_status`, and steer or answer with `message_agent`.
- Review a child's branch before merging it.

**For a child:**
- "You were started by @parent to do X. You can't talk to the human; your parent is your only contact."
- "When you finish, call `report` with `done` and a summary the parent can act on: what changed, the branch, what's left."
- "If you're stuck, call `report` with `blocked` and a specific question."

### 8. UI

- **Root chat.** A "Subagents" card shows the live tree: handle, worktree, status dot, last report. Clicking a row jumps to that worktree's agent tab. "Delegated to @3" and agent-update items appear inline in the parent's transcript.
- **Child chat.** A header line says "Started by @parent" and links back.
- **Undelivered-message badge** on a tab in the terminal view (section 4).

Rail markers and nesting are deferred: the card covers the need.

### 9. Wrapping up a child

When a child finishes, its work is on a branch. The parent reviews it and then merges it or opens a PR.

What's missing:
- A `remove_worktree` MCP tool, and `orbital worktree remove <name>` for you. Both are ancestor-only when the worktree belongs to a delegation. `removeWorktree` already exists in `worktree-lifecycle.ts`.
- An offer to remove a finished root's child worktrees whose branches are merged.

## Phases

1. **Delegate, report, deliver.** This is the smallest loop that works end to end, with a kill switch.
   - `delegations` and `delegation_messages` tables and migration.
   - `TabConfig.delegation`, and children started in the chat view with the mapped permission mode.
   - `AskUserQuestion` / `ExitPlanMode` auto-denied in children.
   - Limits.
   - `ChatInput.origin` through all drivers, and serialized sends.
   - MCP tools: `delegate`, `list_agents`, `agent_status`, `report`, `stop_agent`.
   - Auto-report under the rules in section 5.
   - Delivery between turns, with wake rules and caps.
   - Parent and child briefings.
   - Read-only CLI: `agents`, `agent show`.
2. **Steer, answer, escalate, recover.**
   - `message_agent`, including answering open requests.
   - `blocked` wakes from live `needs_attention`.
   - The root attention badge.
   - Close and orphan handling, and the transcript snapshot.
   - Restart reconciliation.
   - `orbital agent wait`.
3. **UI.** The Subagents card, the "Started by" header, inline update items, and the undelivered-message badge.
4. **Lifecycle.** `remove_worktree` / `orbital worktree remove`, and cleanup when a root finishes.

Each phase lands as its own set of commits with tests:
- a database test for the migration;
- `orbital-mcp` tests for each tool, including the subtree check;
- session-service tests for:
  - serialized sends;
  - delivery and wake caps;
  - every auto-report rule, including interrupted turns and turns you typed;
- a driver test for each provider's `origin` and permission-mode mapping;
- dispatch tests for the read-only CLI.

## Decisions

1. Messages arrive **between the receiver's turns**, never mid-turn. The one exception is answering an open request, which goes through `respond()`.
2. Children run **unattended but bounded**: `auto` for Claude, `acceptEdits` for Codex, never `bypassPermissions`. They can't ask the human, and anything that still blocks goes up the tree.
3. **Chat view only.** Roots and children are chat-view agents. Children are limited to the Claude and Codex drivers.
4. **MCP tools** carry everything that changes state, because the MCP token is the only trusted identity. The CLI is read-only.
