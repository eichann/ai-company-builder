---
paths:
  - "client/shared/plugin-bridge.ts"
  - "client/src/features/plugins/**"
  - "client/electron/features/plugins/protocol.ts"
  - "server/src/routes/plugin-bridge.ts"
  - "server/src/services/plugin-bridge.ts"
  - "shared/types/plugin-bridge.ts"
  - "server/tests/integration/plugin-bridge.test.ts"
  - "client/electron/features/plugins/bridge-ipc.ts"
  - "client/shared/plugin-bridge-ops.ts"
  - "client/shared/plugin-screens.ts"
  - "client/electron/features/plugins/screens.ts"
  - "client/src/app/pluginSlots.tsx"
  - "shared/core/plugin-file-kinds.ts"
  - "client/tests/plugin-screens.test.ts"
  - "client/tests/ui/plugin-slots.spec.ts"
  - "client/electron/app-session-exits.ts"
  - "client/tests/app-session-exits.test.ts"
  - "client/tests/frame-leak-electron.test.ts"
  - "client/tests/frame-leak-harness/**"
---


# A plugin's screen in a frame and its bridge (stage 4b, lanes A and B: A5 / A6 / B6)

A plugin's `ui/` runs in a frame served by `acb-plugin://` with a CSP that allows no network; it
never reaches `window.electronAPI` or storage. It talks only through a narrow bridge handed over
once; every bridge call is limited to the overlap of the person's permission, what the company
allowed and the operation's own scope (`via`). Approving and sending happen only on the core
app's cards. A5 (this file's first part) built the mechanism; A6 places frames (tab, record
section, file menu); B6 is the server's check.

## The frame: an iframe, not a WebContentsView

`client/src/features/plugins/components/PluginFrame.tsx`: `<iframe sandbox="allow-scripts"
allow="" referrerPolicy="no-referrer">` in the main window. Chosen over a `WebContentsView`
(design 節目5 §2-3): the core app's popups (peek, menus) stay on top, no size syncing, and the
isolation needed holds in an iframe — measured in Electron 45: the frame runs in **its own
renderer process** (site isolation for the custom scheme), its origin is opaque (no
`allow-same-origin`): `localStorage`, `indexedDB`, `document.cookie`, `parent.document`,
`parent.electronAPI` all throw `SecurityError`; the preload runs only in the main frame
(no `nodeIntegrationInSubFrames`), so the frame has no `electronAPI` of its own; popups and top
navigation are refused by the sandbox. Never add `allow-same-origin` (with `allow-scripts` it can
remove its own sandbox), `allow-popups`, `allow-forms`, `allow-top-navigation*` or
`allow-downloads`. Revisit a `WebContentsView` only for third-party plugins.

- **One frame per page.** `PluginFrame` keys the frame by its address; a new plugin or entry
  mounts a new frame. A frame showing a plugin's page navigates nowhere — not even within its
  package (`pluginFrameNavigationAllowed`, wired in `electron-adapter.ts`
  `keepAppPageInWindow` on `will-frame-navigate`); its `window.open` is denied without opening
  the browser; `will-navigate` to `acb-plugin:` is refused.
- **Permissions**: `permission-policy.ts` grants nothing to any page but the app's own, so the
  frame gets no device, clipboard or notification (`ipc-permissions.test.ts`).
- The app's CSP (`client/index.html`) allows `frame-src acb-plugin:`.

## What leaves the computer (the app session's exits, 2026-12-04)

The frame shares the main window's session (the default one), where the CSP holds every request but not WebRTC
or `<link rel=dns-prefetch>`. Measured in Electron 45 before the guard (`frame-leak-electron.test.ts`, design
「自分専用の画面」 stage 0): STUN to 127.0.0.1, ::1 and the LAN address; **ICE checks to any address the page
names, carrying the page's own bytes (its ufrag)** — the LAN address reached; TURN over UDP; TURN over TCP and
TLS to a host by name (a public host in real use) and to the LAN address; the names below looked up. The guard
(`electron-adapter.ts` `closeAppSessionExits`, names in `app-session-exits.ts`, called in `main.ts` before any
window):

- every page on the default session gets WebRTC `disable_non_proxied_udp` (`web-contents-created`): no UDP;
- the default session's proxy is a PAC script: https on the default port to the hosts of the app page's CSP
  (`client/index.html`, `APP_SESSION_WEB_HOSTS`, kept equal by `app-session-exits.test.ts`; another port — a TURN
  server a page names there — is not) direct, **every other connection to the shell's refusing proxy**, no
  fallback (keep the script a fixed string that cannot throw: Chromium goes DIRECT when a PAC script fails) (loopback is never proxied: the dev server and the chat server stay
  direct). Adding a web host to the app page's CSP means adding it here too — the app's own page reaches
  nothing else on the web from its session (main's server calls use Node's fetch, not this session);
- `servePluginFiles` answers 404 until the proxy is set, and for the whole run if it could not be.

After the guard: no connection or datagram leaves the computer; the CSP still holds fetch, XHR, WebSocket,
EventSource, beacon, image, script, style, font, media, preload, prefetch; the sandbox and the navigation lock hold
popups, forms, top and own navigation; service workers throw. `<link rel=preconnect>` never connects in Electron
(its network hints handler only emits the session's `preconnect` event). Not observed even without any guard (the
positive control): ICE over TCP to a page-named candidate, and an mDNS query for a page-named `.local` candidate.

**DNS prefetch is closed app-wide (2026-12-04, Electron 45.2.1)**: `electron-adapter.ts` `applyBlinkSettings` (called
in `main.ts` before `app.whenReady()`) sets `--blink-settings=dnsPrefetchingEnabled=false`, which Chromium hands to
every renderer process (the plugin frame's, a document view's, the browser window's). Blink checks that setting before
every DNS prefetch (`<link rel=dns-prefetch>`; a `Link:` header's and an anchor's go through the same check in
Blink's source, not measured here). Measured with and without it (`frame-leak-electron.test.ts` "DNS routes"):
without it, 27 ways for a script to get a link element into its document
(createElement / createElementNS, an XML document's root, `rel` set after insertion by setAttribute / relList / the
attribute node, another document's element adopted, innerHTML / insertAdjacentHTML / outerHTML (also upper case, also
with the page's built-ins replaced), an HTML or XML document's innerHTML, a shadow root's innerHTML or child, DOMParser
HTML and XML, createContextualFragment, setHTMLUnsafe, parseHTMLUnsafe, XSLT, a customized built-in `link`, an
iframe's `srcdoc`, a link inserted and removed in the same task — so no MutationObserver can catch it) plus a link in
the delivered HTML each made the resolver look up the page's name — in the plugin frame and in a view with the HTML
viewer's guards alike, whatever the session proxy and despite `X-DNS-Prefetch-Control: off` (measured 2026-12-04;
the test's control run now repeats it on a session without guards) —; with it, none did in the plugin frame, the
room or that session (each route checked to have made its link) — also
after the web preferences changed (theme, zoom, throttling). Navigations a page starts (anchor click, meta refresh,
`location`, `window.open`) looked nothing up in the frame or the room; speculation rules nothing even unguarded.
**Keep the switch written in that one place** (Chromium keeps only the last `blink-settings` value: a second
`appendSwitch('blink-settings', …)` would silently drop it; `tests/blink-settings-one-place.test.ts`). Nothing is asked
of plugin pages: `<link rel=stylesheet>`, Trusted Types policies of their libraries and innerHTML work as before. (A
page-side guard was prototyped first — no `<link>` in the HTML, Trusted Types, a preload — and dropped: it cost those
freedoms and was a list of known routes.) Not measured on Windows or Linux (the test runs on macOS).

**Not protected (honestly), measured**: (1) **WebRTC's server names** — the TURN / STUN server names of an
`RTCPeerConnection` are looked up by Chromium's resolver (the proxy and the WebRTC policy apply after the lookup; no
CSP directive stops it — CSP `webrtc 'block'` had no effect in Chromium 156, a one-off check 2026-12-04, not in the test), so a page can put bytes
into names that the system's resolver sends out to the name's own DNS server. (2) **Loopback** — TURN over TCP to
127.0.0.1 / ::1 connects directly (Chromium never proxies loopback): it reaches a program listening on this computer
only. Taking the WebRTC constructors away before the page's scripts (a preload's `executeInMainWorld`) closes both, but
the plugin iframe has no preload of its own (giving it the main window's would put the app's bridge in reach); closing
them for plugins means moving the frame to a view of its own (the room of 「自分専用の画面」). A view doing so needs
`nodeIntegrationInSubFrames: true` so the preload runs in child frames too (measured: a `srcdoc` child's own script
otherwise keeps `RTCPeerConnection` and its TURN name is looked up), with any bridge exposed to the main frame only.
The test pins the looked-up names to exactly these, so a new path (or one that closed) shows.

Tests: `client/tests/frame-leak-electron.test.ts` (real Electron, `tests/frame-leak-harness/main.ts`: the real
`acb-plugin://` server and CSP in an iframe as `PluginFrame` makes it, the app's web preferences, window guards and
Blink settings; catchers by name through `host-rules`, by loopback and LAN address, UDP, the mDNS group, and a
DNS-over-HTTPS server the resolver is pointed at, with a positive control per session; macOS half of CI) — each part
mutation-checked, with a positive control (the same page on a session without guards reaches the UDP and TCP
catchers and the resolver; a second, short run without the Blink settings looks up every DNS route's name): without
the WebRTC policy, UDP to every address; without the proxy, TURN over TCP by name; without the wait, the page served
before the proxy; without the Blink settings, every DNS route. The same file measures the room prototype (see
「自分専用の画面」): loopback at most and WebRTC's names; without WebRTC constructors, nothing.

## `acb-plugin://<ref>/ui/<file>`

`client/electron/features/plugins/protocol.ts` (no Electron; the shell's `servePluginFiles`
calls `protocol.handle`). The host is the **ref of a trusted copy** the gate made (P4,
`plugin-trust.md` "P4": 32 lowercase hex, random per copy), never the package's name or version: a
frame can name no other package, version or company, and a ref stops answering the moment its copy
is dropped (revoked, stale, turned off, another account). Each copy is its own origin.

- Scheme privileges (`registerLocalFileScheme`, one list with `local-file`): `standard`,
  `secure`, `corsEnabled` (module scripts load in CORS mode from the opaque origin; the answer
  says `Access-Control-Allow-Origin: null`). Never `bypassCSP`, `supportFetchAPI`, `stream`,
  `allowServiceWorkers`.
- Served: only a `ui/` file a package may hold (`parsePluginFrameUrl`: no `%` escapes, `\`,
  `..`, user-info, port, other folders — `plugin.yaml`, `steps/`, `types/` are never served), from
  the copy `gate.resolve(ref)` still holds. Everything else is 404.
- **Served from memory, never the disk**: the gate read the whole folder once (only regular files,
  no links, only package paths, no folding collisions) and checked it against the fingerprint it was
  kept with — and, when signatures are required, the company's signed list — before any file of it is
  used. A file changed on disk afterwards changes nothing that is served; the next copy refuses the
  folder.
- **CSP on every answer** (`pluginFrameCsp`): `default-src 'none'`, no `connect-src` (fetch,
  XHR, WebSocket, EventSource, beacons refused); `script-src` / `style-src` / `img-src` /
  `font-src` only this version's `ui/` base (not `'self'`, which would cover every version of
  the plugin); inline styles allowed, inline scripts not; `frame-src`, `child-src`,
  `worker-src`, `object-src`, `form-action`, `base-uri` `'none'`. Plus `nosniff`, `no-store`,
  `no-referrer`.

## The bridge (`bridge: 1`)

- **Handed once**: the host (`client/src/features/plugins/bridge-host.ts`) makes one
  `MessageChannel` on the frame's first `load` and posts one end with
  `{ type: 'acb-bridge', bridge: 1 }` (target `*`: the origin is opaque). A second load gets
  nothing. The host reads only that port; nothing listens to the window's `message` events, so
  `parent.postMessage` reaches nothing.
- **Messages**: `{ id, op, args }` and nothing else (`parseBridgeMessage`); answers
  `{ id, ok: true, data } | { id, ok: false, error: { code, message } }`. At most 8 calls in
  flight per frame (`BUSY`).
- **Ops**: the server's `PLUGIN_BRIDGE_OPS` (`shared/types/plugin-bridge.ts`, B6: `records.query`,
  `records.get`, `records.act`, `approvals.request` — asking only, approving is not on the bridge)
  plus `ui.open` (record, file or the record's consultation; opened by the core screen, never sent
  to the server). The app reads each op's arguments with exactly the keys B6's service takes
  (`client/shared/plugin-bridge-ops.ts` `parseBridgeCall`: no actor, provenance, attachments,
  `via` or plugin name). Adding an op is a reasoned, one-at-a-time decision made on both ends
  (reading a linked deliverable's pinned version comes with C7, server first). Not on the
  bridge: files, network, keys, other plugins, approving, sending, running the AI,
  notifications, settings.
- **Main** (`features/plugins/bridge-ipc.ts`, `plugins:bridge`, main window only) reads the call
  again, refuses a frame whose copy the gate no longer holds for that company and package (the
  call names `{ id, version, frame }`, `PluginFrameRef`; `opened`), and sends B6's
  `PluginBridgeRequest` — `{ pluginId, version, op, args }` — to
  `POST /api/companies/:companyId/plugin-bridge` with the member's session. `pluginId` /
  `version` are the frame the host created: the frame never names itself. Server codes and words
  (`PLUGIN_BRIDGE_REFUSED`, `VERSION_CONFLICT`…) reach the frame as they are; a 5xx or no server
  is a generic `FAILED` / `OFFLINE`. Nothing of a call's arguments or answer is logged.

## Tests

- `client/tests/plugin-frame-protocol.test.ts` — only `ui/` files of a listed, verified
  package's copy; traversal / escapes / another ref refused; a folder that does not match its
  fingerprint (or a link) never opened; the bytes served are the copy's; the CSP's directives;
  `keptPackage`. Signatures: `plugin-gate.test.ts`.
- `client/tests/plugin-bridge.test.ts` — the app's ops are exactly the server's plus `ui.open`;
  unknown ops and extra keys refused; main sends B6's request with the session and refuses
  before the server (a frame the gate does not hold, `ui.open`, bad args); `PLUGIN_BRIDGE_REFUSED`
  reaches the frame; navigation rule.
- `client/src/features/plugins/bridge-host.test.ts` — port handed once; only bridge ops reach
  main; `ui.open` stays local.
- `client/tests/ui/plugin-frame.spec.ts` (Chromium, page `tests/plugin-frame-ui.html`) — with
  the real CSP and sandbox: fetch / XHR / WebSocket / beacon / outside image reach nothing,
  storage / cookies / `parent.electronAPI` throw, inline and other-version scripts do not run;
  one port; window messages reach nothing. Mutation-checked (CSP `default-src *`, adding
  `allow-same-origin`).
- `ipc-window-links.test.ts` (scheme privileges, frame navigation, popups),
  `ipc-permissions.test.ts` (a plugin page gets no permission).

## The four slots (A6, design 節目5 §2-1 and §40)

Where a plugin's screens appear. The core draws every slot's place, label, icon and menu; the
plugin's own content only ever runs in `PluginFrame`. The slot parts load lazily
(`components/LazyPluginSlots.tsx`, inside `<Suspense>`): the renderer JS loaded at start has a budget
(`scripts/check-bundle-size.mjs`), so keep the declaration parser and frame code out of it. Styling follows the existing tabs and cards
(the owner's visual pass comes later).

- **Which plugins** (`plugins:screens`, `electron/features/plugins/screens.ts`, main window
  only): the `current` versions the company's agent policy lists, each read from its trusted
  copy's own `plugin.yaml` (`protocol.ts` `declaration` → `gate.open`: listed for this company now,
  the whole folder verified against its fingerprint and, when required, the signed list; the screens
  carry the copy's ref as `plugin.frame`) and
  `screensOfPackage` (same file — the parser stays in main, `client/shared/plugin-screens.ts` is
  types only: contract-2 business plugin, same id and version, `ui.bridge` this app speaks, every
  entry a verified file). Turned off, stopped by the
  operator (no longer listed — the store removes it), a pinned-only version, another company or a
  folder that does not match → no slot. The store tells the renderer (`plugins:changed`) only when
  what a company keeps changed (`store.ts` `onChanged`), so an equal policy never loops; the gate
  tells it too when it drops a copy (`onDropped`).
- ① **Left tab** (`ui.tab`): a `wide` `Destination` made into a `LeftPanel` (`pluginTabId` = `plugin:<id>`, so an upgrade keeps the
  chosen tab), placed by the frame after the core's tabs (`renderer-structure.md` "Destinations"); the declared label, the icon from a short bundled list
  (`pluginIcons.ts`, anything else the plugin mark); content = the frame at `entry`.
- ② **Peek** (`ui.peek`): drawn by the core, never a frame (plugins.md: no `entry`) — on hovering
  or focusing the plugin's tab, the member's task-list items whose type implements the declared
  interface (`TaskListItem.implements`, from `/records/types`) in the group (`mine` = あなたの番 +
  引き受け待ち, `waiting` = ほかの人の番・返事待ち, `ai_turn` = AI の番; `peekItems`). `mine`'s count is
  the tab's badge. An item opens the record card (`record.open`).
- ③ **Record card section** (`ui.record_sections`): in `RecordCard` and `TaskCard` for a record
  of that type (`renderSections`, `recordSectionsFor`), after the fields; one frame per section.
- ④ **File action** (`ui.file_actions`, syntax in plugins.md): items in the file tree's right-click
  menu (`treeMenuItems` `extraItems`) for the declared file kinds (`fileActionsFor`; none on a
  not-downloaded folder, outside the company folder, under `.git` / `.backups`); choosing one opens
  the frame in a dialog. The path is the company-relative path of an entry in the member's own
  tree — a private folder appears there only for its readers, so no name reaches a non-reader.
- **Context in the hello** (`BridgeFrameContext`, handed once with the port): `{ slot: 'tab' }`,
  `{ slot: 'record_section', recordId }` (only the id: the frame reads the record with
  `records.get`, under B6's checks), `{ slot: 'file_action', path, isFolder }`. A frame is keyed
  by its address and context: another record or file is a new frame.
- `ui.open` from a frame: the core opens it where it always would (`record.open`, `file.open`
  inside the company folder, `chat.consultAbout` for a record in the member's list, else its card).
- A slot whose plugin is gone hides (the tab falls back to the first tab, sections vanish, the
  file action dialog closes); a tab that cannot show its screen says so calmly
  (`PluginCalmMessage`). Inside the frame, bridge refusals reach the plugin as answers.

Tests: `client/src/features/plugins/model.test.ts` (slot selection, file kinds),
`client/tests/plugin-screens.test.ts` (only verified, listed, current packages; a changed folder;
no change → no event), `bridge-host.test.ts` (the hello's context),
`client/tests/ui/plugin-slots.spec.ts` with the test package `client/tests/fixtures/plugins/slots-sample`
(all four slots, the frame's context and bridge call, turning the plugin off), `tasks-list.test.ts`
(`implements` on items), server `plugin-contract-v2.test.ts` (`file_actions` syntax).

## The server end (B6 「橋の関所」, `services/plugin-bridge.ts`)

```
POST /api/companies/:companyId/plugin-bridge   { pluginId, version, op, args }   the member's session
```

Contract: `shared/types/plugin-bridge.ts` (`PluginBridgeRequest`, `PLUGIN_BRIDGE_OPS`,
`PLUGIN_BRIDGE_REFUSED`). The app's main process (A5) sends each call for the frame with the
member's session; `pluginId` / `version` are the package it opened the frame from. Route guards:
`companyMember` + `body(zod)` (another shape → 400 fixed text; non-members 404).

| op | args | answer |
|---|---|---|
| `records.query` | `{ type, state?, fields?, linkedTo?, link?, sort?, text?, limit?, offset?, countOnly? }` | 200 `RecordQueryResult` |
| `records.get` | `{ recordId }` | 200 `RecordDetail`, links only to records of the plugin's types (no file links); read by `records.detailNow` — one synchronous read, no file facts — after the grant's list is checked once more with no await (`listedNow`: the install on, this version current or pinned, not stopped by the operator as last read — `shelf.stoppedNow`, refreshed by every read of the stop file; Codex round 1, follow-up) and the membership is read again (`memberNow`, second authorization review #3) |
| `records.act` | `{ recordId, action, expectedVersion, note?, args?, links?, decision? }` | 200 `{ record, entry }`; after the engine's await the grant, the membership and the record are asked again (`stillNow`) — any gone → the one refusal, nothing of the record (the write stays done); the record answered is the one read then, and an entry line of a field it no longer shows is left out, as is a `links.*` line naming a record the person does not read (before or after; round 3) |
| `approvals.request` | `{ recordId: string \| null, operation, input }` (`input` = the operation's body) | 202 `{ outcome: 'approval-requested', approval, existing }`; asked again after the request like `records.act`, and the card answered is read again for the person now (`approvalCard` → `approvals.get`, then the grant, membership and record once more with no await; round 3) |

A call passes only in the overlap of three things:

1. **The company's grant**: the version is one `pluginsFor` lists now (contract-2 business plugin,
   turned on, on the shelf for this company, not stopped by the operator, the chosen fingerprint
   — the same list the app keeps packages by, pins included) and its package declares `ui` with
   `bridge: 1` (`PLUGIN_BRIDGE_VERSION`).
2. **The operation's scope**: only records of the plugin's own `types` (no `implements`, no files);
   an action only where its type says `via: [… plugin …]`; a plugin operation only where the
   business plugin's use says `via: [… plugin …]` (in the frame's version, and again in the
   installed one by the operation checks) and **only as an approval request** — there is no
   direct run, so money fields and `prior` writes can only be asked (`prepareApproval` refuses
   `APPROVAL_NOT_NEEDED` for an all-`auto` write). Approving, sending back and sending stay on the
   core's cards (`approvals.md`, `outbound-mail.md`).
3. **The person's rights**: every call runs as the member (actor `human`) through the core's own
   services — read filters, `who`, `expectedVersion`, the step gate.

The bridge's own refusals are **one answer**, 403 `PLUGIN_BRIDGE_REFUSED`
「この画面からはできない操作です」: another company's plugin, one off or stopped, a version without a
screen, an op's key the bridge does not take, a type that is not the plugin's, a record the person
cannot read or that does not exist, an action or operation without `plugin` in `via` (the engine's
`NOT_VIA` and a missing action / operation are mapped to it). After the bridge let a call through,
the service's own refusal answers (`VERSION_CONFLICT`, `NOT_ALLOWED`…): the person may see that
record anyway.

**Ledger**: the actor carries `via: { plugin, version }` (set by the bridge service only; a body's
`via` is never read). `record_ledger.via` (JSON, `db/schema/plugin-bridge.ts`) keeps it on the
action's entry and on an approval request's first entry; `ledgerCause` answers `plugin` for a
person's entry with `via` (`person` without) — the person's authority, the plugin's button.

## `via`: where an action or operation may be called from (plan §5-13)

`shared/core/record-types.ts` `ACTION_VIA` = `screen` (the core's screens and the member's
consultation) / `plugin` (a plugin's screen) / `run` (an automated run, S10b). A type's action and
a contract-2 business plugin's operation use may say `via: [...]`; absent = `[screen, run]`
(`DEFAULT_ACTION_VIA`), so nothing existing changed. `plugin` on an action with `approval: prior`
is refused by the parser and by the engine. Enforced for every caller: the engine's `act`
(`callVia(actor)`, 403 `NOT_VIA`) and the plugin operation checks (`recordChecks` /
`newRecordChecks`, after the step gate).

Tests: `server/tests/integration/plugin-bridge.test.ts` (grant: listed version, screen, off,
stopped, other company; scope: types, action `via`, operation `via` and request-only; `who`; the
ledger's `via` and cause, a forged body ignored; `via` for the core's screens and runs),
`plugin-run-gate.test.ts` "an operation's via", `tests/unit/record-types.test.ts` and
`plugin-contract-v2.test.ts` (syntax) — each guard mutation-checked.
