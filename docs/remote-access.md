# Remote access

**Status:** decided, not started.
**Date:** December 2026 (v2). Replaces the September 2026 version.
**Applies to:** Orbital v1.54+ (Projects / Worktrees / panes / tabs, chat view, delegation).

The job: run Orbital on several machines (the desktop, Windows PCs or VMs,
headless Linux boxes in a homelab), drive all of them from the desktop as if
they were one install, and leave the house with a phone that can check in on
any agent, answer it, and start new work. Built for public use from the start,
with a hosted service, sign-in, and a free and a paid plan.

The September version solved a narrower problem: one owner, one host, a laptop
client, Tailscale required, a window per host. Most of its transport and
terminal work carries over. What changed is listed in "Changed from v1" near
the end.

## Decisions

1. Every machine runs an Orbital **host**. The desktop and the phone are
   **clients**. Clients connect to each host directly and merge what they see.
   There is no hub for data: a host that is off is just offline.
2. The host is a Node **host core** pulled out of the Electron main process.
   The desktop app embeds it. Linux runs it as a daemon.
3. One protocol: the existing IPC contract, split into host operations and
   client operations, with a versioned handshake.
4. The desktop **merges all hosts into one rail**. The same repo on two hosts
   is one project. Each worktree shows its host. Layout belongs to the client.
   Tasks belong to a host.
5. The phone client is a **PWA** served from the service's domain, reusing the
   chat components. Notifications are **Web Push**. A native app comes later
   if it is needed.
6. A **hosted Orbital service** on Cloudflare (Workers, D1, Durable Objects)
   handles sign-in, the device registry, presence, connection setup, TURN
   credentials, the relay, and push. It stores no code, chats, or tasks.
   Hosted only: no self-hosted option.
7. Sign-in is **Better Auth** inside the service: email magic link, Google,
   GitHub, and a device-code flow for headless hosts and the CLI.
8. Connections try **direct, then peer-to-peer, then TURN, then relay**, behind
   one stream interface.
9. Every device has its own key. **New devices are approved from a device you
   already trust**, and every connection is **encrypted end to end** between
   client and host. The service only ever carries ciphertext.
10. **Free and Pro plans.** Free is direct connections only, a limited number
    of hosts, and no remote dev server preview. Pro adds the paths that cost
    money. Limits that protect the bill are enforced by the service.
11. The rail gets more compact, since hosts make it busier.

The rest of this document is the reasoning and the concrete shape of each.

## 1. What must work

**Desktop**

- Projects from every host in one rail. The same repo cloned on the desktop and
  on `linux-1` is one project row, and each worktree is labeled with its host.
- A remote worktree does everything a local one does: terminals, agent tabs in
  terminal or chat view, git panel, editor, files, and dev server preview.
- Create worktrees and start agents on any host from the desktop.

**Phone**

- One list of agents across all hosts, with status.
- Open a chat, read it, reply, approve or deny permission requests, answer
  questions, interrupt a turn.
- A push notification when an agent needs you or finishes.
- Start an agent: pick a host and project, type a prompt. This creates a
  worktree and starts the agent.
- Add a task at any time, optionally starting it right away.
- Works with the desktop off. Each host stands alone.

**Not in scope**

- Terminals, git, files, and preview on the phone.
- Cross-host delegation (a parent agent on the desktop starting children on
  `linux-1`). It falls out of host-to-host calls on the same protocol later.
- A self-hosted service.
- A central task store. Tasks belong to a host for now. The ids leave room for
  a central store later (section 5).

## 2. Topology

```
            ┌──────────────── Orbital service (Cloudflare) ────────────────┐
            │  Better Auth · device registry · presence · signaling        │
            │  TURN credentials · relay (Durable Object per host) · push   │
            └───────▲──────────────────▲───────────────────────▲──────────┘
     outbound WS    │                  │                       │  HTTPS / WS
   (presence,       │                  │                       │
    signaling,      │                  │                       │
    relay)          │                  │                       │
   ┌────────────────┴──┐   ┌───────────┴───────┐      ┌────────┴─────────┐
   │ Host: desktop     │   │ Host: linux-1     │      │ Client: phone    │
   │ (embedded in the  │   │ (daemon, no       │      │ (PWA)            │
   │  desktop app)     │   │  display)         │      └──────────────────┘
   └────────▲──────────┘   └─────────▲─────────┘
            │  in-process            │  direct / P2P / TURN / relay
   ┌────────┴────────────────────────┴─────────┐
   │ Client: desktop app (merged rail)         │
   └───────────────────────────────────────────┘
```

Every host keeps one outbound WebSocket to its own Durable Object in the
service. That connection is its presence (online means connected), its
signaling channel for peer-to-peer setup, its relay path when nothing better
works, and where it hands off push notifications. Hosts never need an inbound
port open to the internet.

The desktop's own host runs inside the desktop app and is reached in process,
through the same connection interface the client uses for remote hosts. The
desktop is not a special case, just a host whose transport is a function call.

## 3. Host runtime

Headless Linux rules out running the Electron app as the host: there is no
display, Chromium is a heavy thing to put on a server, and `safeStorage` has no
keyring to use. So the host becomes a Node package.

- **Host core.** Everything that owns state or processes: the database,
  repositories and worktrees, git, terminals (node-pty), chat sessions and
  drivers, the delegation service, the `orbital` MCP server, tasks, and the
  control channel. About 16 service files import Electron today, mostly for
  paths, `safeStorage`, icons, and menus. Those imports move behind a small
  platform interface with an Electron implementation and a Node one.
- **Desktop app.** Embeds the host core in its main process and keeps
  everything that is Electron by nature: windows, tray, menus, the alert icon,
  auto-update, and the client side of the protocol.
- **Linux daemon.** `orbital-host`, shipped as an npm package and a Docker
  image, with a systemd unit. Signs in with `orbital host login` (section 7).
- **Native modules.** node-pty and better-sqlite3 are built twice: for
  Electron's ABI (today's `electron-rebuild`) and for Node's. The Claude Agent
  SDK already runs under plain Node.
- **Secrets on Linux.** There is no keyring to lean on. The device private key
  and any per-profile API keys live in a file readable only by the service
  user (`0600`), with an optional path from an environment variable for people
  who mount secrets.
- **Claude Code on each host.** Every host needs Claude Code installed and
  signed in. On a headless host, do it from a remote terminal tab or over SSH.
  Orbital still never touches Claude credentials.

Host lifecycle on a desktop machine is unchanged from v1. A "Run as host"
setting adds a login item and a tray icon, hides to the tray when the last
window closes, and holds `powerSaveBlocker` while a client is attached. On
Linux, systemd owns the lifecycle.

## 4. Protocol

`src/shared/contract.ts` already states every IPC operation once, with its
kind, as a runtime value: about 150 today (132 requests, plus one-way messages
and pushed events). That stays the protocol. Two changes make it work across
hosts.

**Host operations vs client operations.** Each operation gets a scope.

- Host-scoped: anything about a repo, worktree, tab, terminal, chat, task, git,
  files, agent profiles, or the dev server registry on that machine.
- Client-scoped: rail layout and folders, window state, zoom, appearance,
  shortcuts, which hosts the client knows about, and shell hand-offs like
  `openExternal` (links open on the machine you are sitting at).

The renderer still calls the preload bridge as it does today. The client's
main process routes each host-scoped call to the host that owns the entity.
Ids are UUIDs, so routing is a lookup from entity id to host, filled in as
state arrives. Pushed events come back tagged with their host id, and the
client merges them into one store.

**Versioned handshake.** Hosts auto-update on their own schedules, so a v1.60
desktop will talk to a v1.58 Linux box, and the PWA (one build, served by the
service) talks to all of them. The first message on every connection carries
`protocolVersion`, the app version, and a list of capability flags. The client
hides or disables what a host does not support rather than failing. Breaking
protocol changes bump the version and keep the previous one served for at
least one release.

**Streams.** As in v1, each logical stream is its own connection over whatever
transport was chosen (section 9): one control stream per client per host, one
stream per attached terminal, and one per proxied browser connection. The v1
backpressure rule stands: pause the source when the destination's buffered
amount passes 1 MB, resume below 256 KB. Terminals re-attach from the host's
headless mirror snapshot, as remounting tabs already do. Multiple clients on
one terminal are mirrored.

**The phone uses a documented subset**: the agent list and statuses, chat
snapshot and events, send, respond, interrupt, model and permission mode,
worktree creation with a prompt, and tasks. Chat events are already numbered
per tab and stored in SQLite, so a client that was away asks for events after
the last sequence it saw.

## 5. Merged rail

**Project identity.** A project is matched across hosts by its normalized
`origin` URL (scheme, credentials, `.git` suffix, and case removed). Repos with
no remote, or with different remotes that are really the same project, can be
linked by hand. Each worktree row carries its host's name and a small online
or offline dot.

**Layout is per client.** Rail order, folders, and which projects are shown
move out of the host database into the client's own storage. The desktop and
the phone each arrange their own view. Workspace YAML export keeps working and
describes the client's layout plus the hosts and projects it refers to.

**Agent profiles stay per host.** A profile points at that machine's Claude or
Codex config directory, so it cannot be shared. Starting an agent on a host
offers that host's profiles.

**Tasks belong to a host.** Adding a task picks a host (defaulting to the host
of the project's root worktree). A task id becomes host plus number, shown
with a short host prefix (`L1-42`). Clients merge the boards. Moving a task to
another host is an explicit action that creates it there and archives the
original. "Start automatically" starts it on its own host as soon as it is
created. The host-plus-number id is also where a central task store would slot
in later without renumbering anything.

**Offline hosts.** Their projects and worktrees stay in the rail, dimmed, from
the client's last known state. Actions on them are disabled until the host is
back.

**Native dialogs.** On a remote host, a native dialog would open on a screen
nobody is looking at. Actions that use one (add project, import, file pickers)
get remote-friendly versions: type or browse a path through a host-side folder
listing, or clone a repo onto the host.

**Compact rail.** Hosts make the rail busier, so it gets denser: tighter rows,
host shown as a short badge rather than a line, collapsed folders by default.
This is independent work and can ship first.

## 6. Phone client and notifications

**The PWA.** Served from the service's domain (for example `app.orbital.dev`),
so there is one origin, one install, and one place for its storage, no matter
which hosts are up. It reuses the renderer's chat components (`ChatView`,
`RequestCards`) behind a different bridge that speaks the protocol instead of
Electron IPC. It is a separate, mobile-first shell, not the desktop renderer
squeezed down.

**iPhone specifics.**

- Push only works once the PWA is added to the Home Screen (iOS 16.4 or
  later). Since iOS 26, adding a site to the Home Screen opens it as a web app
  by default, so install is Share, then Add to Home Screen.
- iOS suspends the app's connections in the background. On return, the app
  reconnects and catches each open chat up from its last sequence number.
- The app icon badge shows how many agents need you (Badging API).

**Notifications.** A host emits one transport-neutral event when an agent
needs attention or finishes: which host, which tab, what happened, and a deep
link. Today's in-app alerts consume the same event.

- **Web Push first.** The phone subscribes once and registers the subscription
  with the service. The host encrypts the notification payload to that
  subscription's keys (which it receives from the phone over an encrypted
  connection), and the service signs the request (VAPID) and forwards it. The
  service never sees what the notification says. A host that has not yet
  received the phone's keys sends a content-free notice instead ("An agent on
  linux-1 needs you").
- **Declarative Web Push** (iOS 18.4+) puts the notification in the payload
  itself, so it shows even if the service worker never runs. Use it where
  supported.
- **Subscriptions can quietly disappear on iOS.** The app re-subscribes on
  every launch and re-registers. The service deletes a subscription when the
  push service reports it gone.
- **No action buttons.** Approving means tapping into the chat. That is the
  main thing a native app would add.
- **Native app later.** A React Native or Swift app in this repo, receiving the
  same event through APNs, which the service already sits in front of.

## 7. The service

Cloudflare Workers with D1 and Durable Objects. One Durable Object per host,
holding that host's outbound WebSocket. It stores accounts, devices, approvals,
push subscriptions, plans, and usage counters. It does not store or see code,
chats, tasks, or terminal output.

**Sign-in (Better Auth).**

- Email magic link, Google, and GitHub. Magic links need an email provider
  (open question).
- Desktop app: sign in through the system browser with PKCE, returning through
  a loopback port or an `orbital://` link.
- Headless host and CLI: `orbital host login` uses Better Auth's device
  authorization plugin (RFC 8628). It prints a short code, and you approve it
  on the phone or desktop.
- PWA: an ordinary session on its own origin.

Signing in says who you are. It does not let a device connect to your hosts.
That takes approval (section 8).

**Data, roughly.** Better Auth owns its user and session tables. Orbital adds:

```
devices      (id, user_id, name, kind: host|desktop|phone, pubkey,
              approved_by_device, approval_sig, revoked_at, last_seen,
              lan_addrs, created_at)
push_subs    (id, device_id, endpoint, created_at)
usage        (user_id, month, relay_bytes, turn_bytes)
```

Subscriptions come from Better Auth's Stripe plugin, which adds its own table.

**Abuse limits.** Rate limits on magic-link sends per address and per IP, on
device-code requests, and on signaling messages per device.

## 8. Devices, trust, and encryption

A device with access to a host has a shell on that host. That is the feature,
and it means a stolen Google session, or a breach of the service itself, must
not turn into access.

**Device keys.** Every device generates its own key pair on first run and
never shares the private half. On Windows and macOS it is stored with
`safeStorage`. On Linux it is the `0600` file from section 3. In the PWA it is
a non-extractable WebCrypto key in IndexedDB (Ed25519 where the browser
supports it, P-256 otherwise).

**Approval, signed by devices, not by the service.**

- The first device on an account is trusted when you sign in on it.
- Every later device, host or client, must be approved from a device you
  already trust. The approving device shows the new device's name and key
  fingerprint, and signs an approval over the new device's public key. This
  is always on.
- A host accepts a connection only if the client's key chains back, through
  signed approvals, to a device that host already trusts. The service stores
  and delivers approvals but cannot forge one. If the service is compromised,
  it can block connections. It cannot add a device.
- Revocation works the same way: signed by a trusted device, delivered through
  the service, cached by every host. A revoked device's open streams are closed.

**End to end.** Every stream runs a Noise handshake (the IK or XX pattern) with
the two devices' static keys, on top of whatever transport carries it: a
direct socket, a WebRTC data channel, TURN, or the relay. One encryption layer
for every path keeps the code simple, and it means WebRTC's DTLS fingerprints,
which arrive through the service's signaling, do not have to be trusted.

## 9. Connectivity

One stream interface: open a stream to a host, get a duplex byte stream with
backpressure. Behind it, four paths, tried in this order.

| Path | What it is | Who pays | Plan |
| --- | --- | --- | --- |
| Direct | A socket to the host's LAN address, or an address the user supplies (a Tailscale IP, a port forward) | Nobody | Free |
| Peer-to-peer | A WebRTC data channel, with signaling through the service and STUN for public addresses | Nearly nobody | Pro |
| TURN | The same data channel relayed by a TURN server, including TURN over TLS on 443 | You, per GB | Pro |
| Relay | The host's Durable Object pipes bytes between the two WebSockets | You, per request and duration | Pro |

**Fallback order is not build order.** The relay is the simplest path and
always works, so it gets built early (behind an internal flag) even though it
is tried last.

**Connecting.** The client starts direct and peer-to-peer attempts in parallel
with short timeouts, takes the first that completes the handshake, and falls
back to TURN, then relay. It keeps probing for a better path in the background
and migrates streams when one appears (leaving home moves a session from
direct to TURN, coming home moves it back).

**"Direct" from a browser is WebRTC limited to LAN.** A PWA served over HTTPS
cannot open a plain `ws://` connection to a LAN address (mixed content), and
the host has no certificate for its LAN IP. So for the phone, direct means a
WebRTC data channel that uses only local (host) ICE candidates. The service
hands Free accounts an ICE configuration with no STUN or TURN servers, which
limits them to local candidates. Browsers mask local addresses behind mDNS
names, which usually resolve on the same network; this needs testing on iOS.
The desktop app does not have this restriction and connects directly with a
WebSocket.

**WebRTC on hosts.** Browsers have it built in. A host without Chromium needs
node-datachannel (libdatachannel, a third native module next to node-pty and
better-sqlite3) or werift (pure TypeScript, slower). Open question; measure
both.

**TURN credentials** are short-lived and per device, issued by the service only
to Pro accounts.

**TURN and relay overlap.** TURN over TLS on 443 already gets through most
strict networks. The relay only adds coverage where WebRTC is blocked
outright. If scope needs cutting, the relay is the first candidate to defer as
a Pro path, but it stays as the internal path for early development.

**Dev server preview.** Unchanged from v1 on the desktop: a remote host's
browser tabs use a dedicated partition with `setProxy` and `<-loopback>`
pointed at a local listener, and the host side is a real HTTP proxy, so
`localhost` inside the tab means the host. Proxy streams ride whatever path
the host is on. Preview on a remote host is Pro. The phone has no preview.

## 10. Plans and limits

| | Free | Pro |
| --- | --- | --- |
| Paths | Direct only (LAN or your own VPN) | Direct, peer-to-peer, TURN, relay |
| Hosts | A small number (exact count open) | More |
| Client devices | Unlimited | Unlimited |
| Phone app and push | Yes | Yes |
| Remote dev server preview | No | Yes |
| Relayed data | None | Monthly cap per account |

Free covers "my desktop and my homelab, at home," and anyone who already runs
their own VPN. Reaching hosts from anywhere is the upgrade. Push being free is
deliberate: it costs nothing to send, and the notification that arrives while
you are away is the natural moment to upgrade.

**Enforcement.** Orbital is MIT-licensed, so a patched client can skip any check
that lives in the client. Limits that protect the bill are enforced by the
service. Product limits on paths that never touch the service are enforced by
the host, and are soft.

| Limit | Enforced by | Strength |
| --- | --- | --- |
| Host count | Device registry refuses to approve another host | Hard |
| Peer-to-peer | ICE config without STUN for Free accounts; signaling rate limits | Soft (a client could bring its own STUN server, which costs you nothing) |
| TURN | Credentials issued only to Pro | Hard, if the TURN provider reports usage per credential. Otherwise run coturn with per-user quotas |
| Relay | Durable Object checks the plan and counts bytes | Hard |
| Preview on direct | Host checks a signed plan claim from the service | Soft (costs you nothing) |

**Billing.** Stripe through Better Auth's Stripe plugin, one subscription per
account. The plan claim hosts check is a short-lived token signed by the
service, refreshed over the host's outbound connection.

## 11. Changed from v1

- **Tailscale is no longer required.** It becomes one way to get a direct path.
  Public users get everything through the service.
- **Pairing codes are gone.** Accounts plus device approval signed by trusted
  devices replace them. The v1 nonce challenge survives inside the Noise
  handshake.
- **One window per host became a merged rail.** That is the most expensive
  change in this document. The v1 forwarder idea (walk `contract.ts`) survives
  as the router.
- **"No broker" became a hosted service.** v1 rejected a Cloudflare broker as
  infrastructure one owner does not need. Public use, sign-in, the phone, push,
  and paid plans all need it. It stays out of the data path whenever a direct
  or peer-to-peer path works.
- **The browser client moved from "on the shelf" to the phone app,** served by
  the service instead of by a host behind Cloudflare Tunnel and Access.
- **TLS-free WebSockets over WireGuard** became Noise on every stream, because
  most paths no longer run inside a tailnet.

## Rejected

**Running the full Electron app headless on Linux.** It would avoid the host
core extraction, but it puts Chromium on servers, has no keyring for
`safeStorage`, and keeps the desktop's own host a special case.

**A separate, smaller API for the phone.** Two protocols to version. The phone
uses a documented subset of the one protocol instead.

**Syncing tasks across hosts.** A replicated board survives any host being off,
but it is the most code here and the hardest to get right. Host-owned tasks
with host-plus-number ids leave the door open to a central store later.

**Shared workspaces owned by hosts.** Merging layouts from several hosts has
no right answer. Layout is per client.

**Self-hosting the service.** Supporting other people's deployments is a
product of its own. Hosted only.

**WorkOS AuthKit, Clerk, Supabase Auth.** All workable. Better Auth keeps users,
devices, and approvals in one D1 database next to the code that uses them,
has device-code sign-in built in, and has no per-user cost. Clerk's device flow
was not confirmed. Supabase brings a Postgres the service does not otherwise
need.

**ntfy, Pushover, Home Assistant, chat bots for notifications.** Each needs a
third-party app or account per user. Web Push needs nothing but the PWA, and
APNs covers the native app later.

**A native phone app first.** Better background behavior and action buttons,
at the cost of App Store review, an Apple Developer account, and a second
codebase. Not until the PWA proves the gap matters.

**iroh.** Still a good fit technically, but the phone is a browser, so WebRTC
is required anyway, and two peer-to-peer stacks is one too many.

**Persistent terminals.** Still dropped. Hosts keep running, so there is
nothing to persist across.

## Staging

M0. Compact rail. Independent; can ship any time.

M1. Host core extraction. Electron imports behind a platform interface. The
desktop talks to its own host through the connection interface. Contract
operations get scopes. Layout moves to client storage. The protocol handshake
exists, even with one host.

M2. Service skeleton. Better Auth (magic link, Google, GitHub), the device
registry, signed device approval, the host's outbound connection to its
Durable Object, presence, and `orbital host login`.

M3. Secure streams. Noise on the stream interface, direct WebSocket for the
desktop, and the relay behind an internal flag. A second Windows host appears
in the desktop's merged rail with chat, status, git, editor, and files.

M4. Phone PWA and Web Push. Agent list, chat, approvals, start an agent, tasks.
Uses the relay internally.

M5. Full desktop parity. Remote terminals with mirrored attach, and dev server
preview through the proxy partition.

M6. Peer-to-peer and TURN. WebRTC on hosts and clients, LAN-only ICE for Free,
TURN credentials, path migration.

M7. Headless Linux. `orbital-host` packaged for npm and Docker, a systemd unit,
file-based secrets.

M8. Plans. Stripe, plan claims, host limits, relay and TURN metering, abuse
limits.

Nothing is public before M8. Until then, remote access is behind
`ORBITAL_REMOTE=1` and an allowlist of accounts on the service.

## Still open

- Email provider for magic links.
- node-datachannel or werift on hosts.
- TURN provider, and whether it reports usage per credential (otherwise coturn).
- Exact Free host count, the Pro price, and the monthly relayed-data cap.
- Ed25519 support in WebCrypto on the iOS versions we target, or P-256
  everywhere.
- Whether mDNS-masked local candidates connect reliably on iOS for LAN-only
  WebRTC.
- Which settings beyond layout should be per client (appearance, shortcuts)
  and which stay per host.
- Cross-host delegation, once hosts can call each other.
- A central task store, if host-owned tasks get in the way.
- Domain name for the service and the PWA.

## Sources

- [Better Auth: Device Authorization plugin](https://better-auth.com/docs/plugins/device-authorization): RFC 8628 device flow for CLIs and limited-input devices.
- [Better Auth: Stripe plugin](https://better-auth.com/docs/plugins/stripe): subscriptions, one active subscription per reference.
- [better-auth-cloudflare](https://github.com/zpg6/better-auth-cloudflare): Better Auth on Workers with D1.
- [WebKit: Web Push for Web Apps on iOS and iPadOS](https://webkit.org/?p=13878): Home Screen requirement.
- [Apple: Sending web push notifications in web apps and browsers](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).
- [MobiLoud: Progressive Web Apps on iOS](https://www.mobiloud.com/blog/progressive-web-apps-ios): iOS 18.4 Declarative Web Push, iOS 26 Home Screen default.
- [WorkOS pricing](https://workos.com/pricing), [Clerk pricing](https://clerk.com/pricing), [Supabase pricing](https://supabase.com/pricing): the auth alternatives considered.
- [Chromium proxy documentation](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md): implicit localhost bypass and the `<-loopback>` rule.
- [Electron ProxyConfig](https://www.electronjs.org/docs/latest/api/structures/proxy-config) and [session API](https://www.electronjs.org/docs/latest/api/session): `setProxy` fields and rule syntax.
- [Noise Protocol Framework](https://noiseprotocol.org/noise.html): handshake patterns.