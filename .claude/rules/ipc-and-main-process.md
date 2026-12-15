---
paths:
  - "client/electron/main.ts"
  - "client/electron/preload.ts"
  - "client/electron/preload/**"
  - "client/electron/electron-adapter.ts"
  - "client/electron/voice-input.ts"
  - "client/electron/features/**"
  - "client/electron/services/**"
  - "client/electron/ipc/**"
  - "client/electron/allowed-roots.ts"
  - "client/electron/external-url.ts"
  - "client/electron/permission-policy.ts"
  - "client/electron/local-file-protocol.ts"
  - "client/electron/git-search.ts"
  - "client/shared/ipc-contract.ts"
  - "client/shared/ipc/**"
  - "client/tests/ipc-*.test.ts"
  - "client/tests/preload-*.test.ts"
  - "client/tests/ipc-harness/**"
  - "client/eslint.config.mjs"
  - "client/tests/architecture-boundaries.test.ts"
---

# Main process and IPC (client)

Full text: `docs/architecture/main-process-and-ipc.md` (internal).

## Layout (R3 split the 3,220-line `main.ts` into these)

- `electron/features/<domain>/ipc.ts` — one module per IPC domain exporting
  `register<Domain>Ipc(ipc: IpcRegistrar, deps)`. Dependencies are injected (like sync's
  `SyncDeps`): the allowed-roots `PathGuard`, the `WindowPort` for events, the `DesktopShell`
  (`features/ports.ts`), services, stores. Domains: `settings` (config:*, codex:status, claudeSignIn:* — `chat-and-agents.md` "Signing in to Claude Code"), `env`,
  `backups`, `auth` (auth:*, api:*), `chat-history` (chatHistory:*, handoff:*),
  `agent-interactions` (tool approvals), `fs` (fs:*, dialog:selectDirectory,
  editor:backupBeforeOverwrite, editor:backupEdits; editor:saveImage keeps an image pasted or dropped into a document in
  `images/` beside it, main naming and placing it, `files-and-editor.md` "Images in a document"; fs:openVideo hands a `.mp4` / `.mov` file to the OS's app, `files-and-editor.md` "Videos"; company watchers in `fs/watchers.ts`), `git-history`
  (git:preview, diffs, revert, summary, log of a folder or a file, listFiles, grep, getBinaryStatus),
  `sync` (git:sync, git:autoSync, writeAccess:get), `private-folders` (privateFolders:*; `guards.ts`),
  `company-setup` (git:inspectCompanyFolder, git:setupCompanyRemote), `broker` (brokerKeys:*,
  the member's own API keys, and `brokerKeys:moveFromEnv`, which reads a `.env` key in main, sends
  it and removes it locally only after the server kept it: `key-broker.md`), `download-choices`
  (git:sparse*, git:folderSizes), `skills` (skills:*, scan + cache), `skill-shelf` (skillShelf:publish / editLocally / restoreCompany / requestPublish / openBackup and the event
  `skillShelf:changed`: a company without the shared folder, `plugins.md` "The Skill shelf in the app"; and `asks.ts` skillAsk:state / ask / place: 「管理する人に頼む」 in a company with the shared folder, `approvals.md` "Skills asked to be shared"), `shell` (shell:openExternal: http / https / mailto
  and a connector's declared app link, `external-url.ts`; a skill's `tools/<tool>` web app is no longer started from
  the app — tools:start / stop removed 2026-12-13, owner decision: it ran a skill's code unasked, 12/5 audit High #7;
  plugins replace it; `ipc-app.test.ts` pins that neither channel is registered), `app-link` (appLink:serverOffer / acceptServer /
  dismissServer: the invitation link's server address, below), `app-update` (appUpdate:state and the event
  `appUpdate:required`: the server refused this build as older than its minimum, `server.md` "The minimum app version"), `chat` (`server-config.ts`: what the embedded
  chat server gets; `system-prompt.ts`; `own-words-ipc.ts` chat:markOwnWords: 「本人の頼み」's one-turn mark, from a
  window that shows the consultation, at a send press the shell saw on it, `chat-and-agents.md` "The person's own words"; `hidden-starts.ts` chat:hiddenClaim / hiddenStatus and the event
  `chat:hiddenStart`: a consultation main starts behind the shown one, main window's main frame only, `chat-and-agents.md`
  "とまり hands work to a consultation"), `relay` (relay:begin / requeue / settle and the events relay:offer / relay:withdrawn: 「伝える」's target tab, from a window that shows that consultation; `chat-and-agents.md` "Passing words to another consultation"), `chat-windows` (chatWindow:*, 「別ウィンドウで開く」;
  the windows themselves come from `electron-adapter.ts` `createChatWindowHost`),
  `tomari` (`conversation-ipc.ts` tomari:open / getSession / saveSession / flushSession / view / setMemoLine /
  forgetMemoLine / forgetAll / continue and the event `tomari:changed`: とまり's one conversation, main window only,
  `chat-and-agents.md` "とまり's conversation"; `ipc.ts` tomari:settings / setSettings),
  `plugin-operations` (pluginOperations:undo / reconcile / recreate: the chat card's person
  actions on an outside system's write, with the session; `plugins.md` "The app"), `minutes`
  (minutes:watch / check / notices / skip / linkBundle and the event `minutes:changed`:
  received minutes checked with the session in main, `minutes.md` "The app"; minutes:arrivals /
  meeting / requestReading / skipReading / autoSeries / invite: meetings for their attendees,
  `features/minutes/meetings.ts`, `minutes.md` "In the app"), `record-views`
  (recordViews:search / find / findHome / card / forFile / topics / lineage: ⌘K and 探す hits, the record card, a file's
  「つながっているもの」 and the やること / 案件 of the member's consultations, read with the session;
  `records.md` "The app's views"),
  `after-meeting` (afterMeeting:read / note: 「会議のあと」's card, the run's files on this PC and the card's mark; removable,
  `jobs.md` "The 4b-4 screens (PR6-A)"),
  `reply-pages` (replyPage:save: a rich reply kept as a page in the member's 今日のフォルダ, the path built in main, `wx`;
  `chat-ui-and-history.md` "Rich replies: ［大きく見る］…"),
  `records-table` (recordsTable:page: 「記録の一覧」, one page of one kind through `/records/query`;
  `tasks-ui.md` "The records table (B4)"),
  `notifications` (notifications:watch / state / refresh / markRead / settings / setSetting, notifications:nudge (「知らせる案」's ［知らせる］, `POST /nudges` with the session) and the event
  `notifications:changed`: the inbox and the title bar's ［受け箱］, `notifications.md`; and `inbox/decide-ipc.ts` inbox:decideWatch (main window
  only: the switch is the main window's) / decideAiDone / decide and the event `inbox:decideChanged`: the new 受け箱's 決めること, `notifications.md` "The new 受け箱"), `insights`
  (insights:state / refresh / mark / tuning / setTuning and the event `insights:changed`: 気づき read with the session for the company the
  title bar watches, `notifications.md` "気づき in the app"), `absences`
  (absences:get / add / remove: the member's own absences and delegate, with the session;
  `records.md` "Absence and the delegate"), `browser` (browser:sites / open / clearLogin and the event
  `browser:changed`: Settings → 「ブラウザ操作」, main window's main frame only, the host checked against
  the current policy; the window itself is the shell's `browser-window.ts`, `agent-browser.md`; and
  browserPlans:list / get / run / cancel / confirm: the plan card, main window only, `features/browser/wire.ts`,
  `agent-browser.md` "The card, the IPC and the request tool"; and browserLines:card: a read-only inspection's card held
  in main's memory, main window only, `features/browser/inspect.ts`, `agent-browser.md` "The inspection in the chat" (also an
  operator run's card, a `bo_` id, held by `features/browser/browse.ts`: "The operator's window tools" — or a write task's
  stopped preview, held by `features/browser/work.ts`: "The operator's trail on the card"); and
  browserLines:writeCard / confirmValue / runWrite / confirmWrite: a write card held in main's memory, the member's own,
  from a window that shows its consultation — the main window or the consultation's own window (「別ウィンドウで開く」), main
  frame only: chat-windows `showsConsultation`, the registry injected as `cardWindows`; `agent-browser.md` "A card in its
  consultation's own window" —, `features/browser/write-lines.ts`, `agent-browser.md` "Writing on the new path" (also a write run's card, a
  `bf_` id, held by `features/browser/work.ts`, and its ［やめる］ browserLines:cancelWrite: "Writes within frames, in the app";
  its ［書いてよい］／［書かない］ browserLines:allowWrite: "The run's promise"; a stopped `bo_` / `bf_` card's
  ［そのまま進める］／［やめる］ browserLines:decide, the answer kept in main: "The stopped card's answer";
  the one-time approval value never leaves main); and browserDevice:get / register /
  withdraw: Settings' 「この PC」, main window only, a state and names — never the PC's key, `features/browser/device-ipc.ts`,
  `agent-browser.md` "This PC's registration"; and browserRecording:get / start / stop / removeLine / send / discard: Settings'
  「記録する」, main window only, lines in their kept form — never a value, `features/browser/recording-ipc.ts`, `agent-browser.md`
  "Recording"), `jobs` (jobs:mine / accept / pause / resume: the
  scheduled jobs the member is responsible for, with the session; `jobs.md` "The screens"; and `proposals.ts`
  jobProposals:candidate / submit / mine / withdraw: a member's proposals, the chat card's 「これで管理者に出す」 a press of the
  member's own, session only — `jobs.md` "Member proposals" "The app (PR C)"; and `repeat-asks.ts` jobRepeatAsks:get / set:
  this PC's 「AI から定期の仕事を提案してもらう」, `jobs.md` "Asking after repeats (PR D)"), `ai-turns`
  (aiTurns:settings / claim / settle: the automatic 「AI の番」's claim by version and settle, main
  window only; the run itself is a hidden consultation in the renderer, `ai-turns.md`). `tasks`
  (tasks:list / create / act / card / linkFile / unlinkFile / retryRun / reconcile: the task list and card, read and
  changed with the session; `tasks-ui.md`). `doc-frames` (docView:open / close / setBounds / setZoom / reload / review / findQuote / openDriveVideo / playDriveVideo / playLinkedVideo and the event
  `docView:event` (a link the member pressed, a view that went by itself, an app shortcut pressed in
  it, the internet parts its page wanted — hosts and counts only —, the text the member selected while reviewing,
  how many Google Drive videos its document embeds — counts only; openDriveVideo opens one by index, main building
  Drive's address from the id it holds; playDriveVideo / playLinkedVideo play one — by index, or by main's number for a
  Drive link the member pressed — in ACB's own player over the document, `players.ts` with the shell's
  `createDrivePlayerShell`, `doc-frame.md` "ACB's player over Drive embeds (plan 4)"; `docView:open`'s optional
  second argument is the current company, whose session plays them): the HTML
  viewer's document in a view of its own with a grant for its folder; only the view's id goes
  back; main window's main frame only, decided before any file is read; `protocol.ts` serves the
  scheme, `views.ts` ties grants to views; the views and their session are the shell's
  `doc-view.ts`, `doc-frame.md`). `manual` (manual:open / export: the user manual — this computer's
  copy of the server's `/manual/` (`site.ts`) shown through the same document views, and written to
  a new folder the member picks in the shell's save dialog (`DesktopShell.selectSavePath`), never
  inside a company folder; main window's main frame only, decided before anything is fetched,
  asked or written; `files-and-editor.md` "The user manual").
- `electron/features/<domain>/wire.ts` — a feature's wiring that would otherwise sit in `main.ts`:
  `wire<Feature>(ipc?, deps)` creates the feature's services from injected ports, registers its
  IPC and its quit hooks (`AppLifecycle` in `features/ports.ts`), and returns what other features
  need. `agent-control` (AI policy, emergency stop + push channel, AI action log), `chat-history`
  (history store, hand-offs), `sync` (git:sync, commit messages, git-history), `private-folders`,
  `broker` (tokens, own keys). No Electron, and no window event is sent from a wire
  module: sends stay where `ipc-inventory.txt` records them (`main.ts` passes a callback).
- `electron/services/` — shared state as explicit objects instead of module variables:
  `config-store.ts` (config.json, cached, written atomically), `api-key-store.ts` (the API key,
  encrypted through the shell's `SecretBox`; main decrypts it only where it is used), `shell-env.ts` (PATH / env for spawned processes; AI processes get it cut down by `agents/agent-env.ts`),
  `claude-cli.ts` (the member's `claude`, status cached 30 s), `claude-sign-in.ts` (its own
  `auth status` / `auth login`, never the login itself), `session.ts` (server session
  cookies, memory only; every server client and git's token read them here), `app-git.ts` (every
  git the app runs: bundled-or-system binary, `GIT_ASKPASS` token, the guarded
  `sync/git-factory.ts` configuration), `commit-messages.ts` (sync's AI commit message), and
  the shared reads below (`in-flight-reads.ts`, `bounded-coalescer.ts`, `push-signal-fanout.ts`,
  `turn-reads.ts`, `calendar-today-reads.ts`).
- **Shared reads** (plan 「問い合わせを減らす計画」 段1, 2026-11-19; nothing visible changes, fewer
  requests). Two small generic helpers and role readers, composed in `main.ts` — no refresh
  manager, no wrapper of every request:
  - `in-flight-reads.ts` `createInFlightReads(scope)`: identical reads at the same moment share one
    request, per scope (server × session cookies: a sign-out or a new sign-in is another scope) ×
    group (company) × key (the question). `changed(company)` (a push signal at receipt, the member's
    own write) makes a read on its way too old for whoever asks next: they get a read of their own,
    started at once (nobody waits behind the older one). Reads of one question are numbered: an
    older read that settles after a newer one answers its callers with the newer answer, so nobody
    goes back (A → B → A included). An answer whose scope
    changed while it ran is `discarded` for everyone who waited on it. Nothing is kept once a read
    settled (no cache); no abort, so one caller leaving never cancels another's read.
  - `bounded-coalescer.ts`: a burst of signals per key handled once, `windowMs` after the **first**
    (later ones never move it, so a stream is still handled every window: no starvation); a window
    over `COALESCE_MAX_MS` (1 s) is refused. `push-signal-fanout.ts` uses it for the push channel's
    `records` / `notifications` signals (`main.ts`, `SIGNAL_WINDOW_MS` 250 ms): `changed` at once,
    then once per burst — with a records signal: the received minutes, the title bar's look (told)
    and `records:changed`; notifications alone: the title bar's look only. The stop policy has its
    own path (agent-control) and is never delayed; the member's own actions do not go through it.
  - Role readers handed only to who needs them: `turn-reads.ts` (`MyTurnReads`: the task list and
    the title bar's watcher; `AiTurnReads`: the task list and the received minutes), `decide-reads.ts` (`DecideReads`: the
    new 受け箱's 決めること, read on the title bar's watcher's moments — `onLook` —, `notifications.md` "The new 受け箱") and
    `calendar-today-reads.ts` (`CalendarTodayReads`: the task list and 「確かめること」, around the
    calendar feature's own read). The features keep their own request when none is given.
  - **After the member's own write the read is fresh**: `tasks` and the minutes checker call
    `changed` after each POST that writes (`/records/query` and `/viewers` only read), the
    renderer's reload after a press asks `tasks:list(companyId, { fresh: true })` and the calendar's
    read after a Google permission change `calendar:today(companyId, { fresh: true })`.
    `useTaskList` never takes an answer older than the one shown (`src/features/tasks/listAnswers.ts`:
    newer answers are always taken, so a stream of overlapping reads never freezes the list). A look whose
    shared answer was discarded (a sign-out) still runs the look asked meanwhile (the watcher's and
    checker's `again`). Sign-out drops the push signals still waiting (`pushSignals.stop()`).
  - **The signal chain is cut**: a change of the notices alone (`notifications:changed`) is the
    title bar's; the task list, the task card and the 議事録 banner listen to `records:changed` only.
    The watcher (`onTurnChanged`) and the checker (`onAiTurnChanged`) send `records:changed` when
    their own look (timer, check, a notifications signal alone, a press) found 「あなたの番」 / 「AI の
    番」 changed and no records signal had told the list already (not on the first look); the
    checker also when the minutes permission came or went (the banner re-reads). Each keeps its 「もう 1 回」 (`again`) loop.
  - Tests: `client/tests/shared-reads.test.ts`, `client/tests/turn-reads-sharing.test.ts`,
    `src/features/tasks/api.test.ts`, `src/features/minutes/api.test.ts`,
    `src/features/tasks/listAnswers.test.ts` (mutation-checked).
  - Not here (later stages, separate review): long-lived caches, the 60 s policy check, claims and
    leases, writes, intervals and background throttling are unchanged.
- `electron/electron-adapter.ts` — Electron's implementations of the ports (`DesktopShell`,
  `WindowPort`, `SecretBox` (safeStorage), sync's message boxes), the windows (`createAppPages`:
  the page and web preferences; `createMainWindowHost`: the main window with its close guard;
  `createChatWindowHost`), the `local-file://` and `acb-media://` (videos, `files-and-editor.md` "Videos") protocols, `acb-plugin://` (a
  plugin's screen: `servePluginFiles`, frame navigation; `plugin-frame.md`) and the `acb-doc://` scheme's
  privileges (served only on the document session by `doc-view.ts`, never on the app's session;
  `doc-frame.md`).
- `main.ts` (~320 lines) — the composition root: creates services and stores in dependency
  order, calls each `register…Ipc` / `wire…`, owns the app lifecycle, `app:closeResponse` and
  `chat-server:getInfo`, starts voice input and the chat server in `app.whenReady`.
- Shell layer = `main.ts`, `preload.ts`, `electron-adapter.ts`, `voice-input.ts`, `browser-window.ts`
  (「ブラウザ操作」's window: one security surface of its own, kept apart so its real-Electron test loads
  exactly it; `agent-browser.md`), `doc-view.ts` (the HTML viewer's document views and their
  session, likewise — and ACB's players over a document's Drive videos with their own `acb-player`
  session, the same surface; `doc-frame.md`): the only files
  that import Electron, i.e. what another desktop shell (Tauri) would replace. ESLint
  `no-restricted-imports` forbids `electron` in `features/**`, `services/**`, `ipc/**`;
  `client/tests/architecture-boundaries.test.ts` checks the same over the whole tree, plus the
  agent boundaries (CLAUDE.md "App modules point one way too") and the renderer's (no feature →
  feature imports, `src/shared` ↛ `src/features` / `src/app`, `window.electronAPI` only in the
  data layer, no exceptions: `renderer-structure.md`).
- **Features do not reach into each other.** `electron/features/<a>` imports a value from
  `electron/features/<b>` only through the files listed in `MAIN_FEATURE_IMPORT_EXCEPTIONS`
  (`architecture-boundaries.test.ts`, one entry per imported file with its reason, each must keep
  occurring): today agent-control → plugins (fetch, store), fs and
  git-history → backups/keep-current, sync → git-history/ipc. Otherwise main.ts (or a wire
  module) injects what one feature needs from another, or the shared part leaves `features/`
  (`electron/file-guards.ts`, used by fs and backups, moved out on 2026-11-09 so the two no
  longer import each other). Type-only imports are not listed: a feature naming the type of what
  main.ts hands it is how injection is written, and the type has one definition.
- **No new folder-level import cycles** (same test, `KNOWN_FOLDER_CYCLES`): a folder is
  `features/<name>`, else the first folder under `electron/`, `src/` or `shared/` (a file
  directly there is its own unit); value imports only. Listed today, with how to untangle:
  the agents ⇄ their tool modules (12 folders, the host should hand the agents a tool list) and
  the renderer's `features/auth` ⇄ `shared` ⇄ `stores`. A new cycle, or a folder joining a
  listed one, fails; a listed one that disappeared fails until it is removed from the list.
  Between files (electron/, src/, shared/) there is no cycle at all, and none may appear (same
  test, no list): the folder check cannot see one inside a folder or a listed folder cycle.
- **Windows.** Every app window — the main one and the consultation windows — gets the one
  `webPreferences()` of `createAppPages` (`electron-adapter.ts`; contextIsolation, sandbox, no Node, the one preload; CSP from
  `index.html`). Every app window also shows only the app's page (`keepAppPageInWindow`): a
  popup (`target="_blank"` links in chat answers and markdown previews, `window.open`) is denied
  and a navigation away from the app's page (`isAppPage`) is prevented; either one, when it is
  `http:` / `https:`, opens in the member's own browser (`webLinkForBrowser`,
  `electron/external-url.ts`; never `file:`, `javascript:`, `mailto:` or a custom scheme). Owner
  decision (Electron 45 upgrade): before, the main window opened such links as a new Electron
  window. Only the main frame: the PDF preview's iframe is Chromium's own viewer. Subframes
  (`will-frame-navigate`): a plugin's frame navigates nowhere (`plugin-frame.md`), and **a frame showing a srcdoc —
  a rich reply's frame, its hidden copy, the diagrams' drawing frame —, a frame inside one, and a navigation a srcdoc
  frame starts (`initiator`), only to a srcdoc again**
  (`client/shared/srcdoc-frames.ts` `srcdocFrameNavigationAllowed`; main's backstop behind the renderer's guards, owner
  decision 2026-11-28: a page loaded there would arrive without the frame's policy); every other frame, the PDF
  preview's included, is unchanged. The main window alone adds
  `backgroundThrottling: false` (the automatic 「AI の番」 runs there while it is behind or
  minimized, `ai-turns.md`). Tests: `tests/ipc-window-links.test.ts`, `tests/ipc-chat-windows.test.ts`,
  `tests/reply-frame-electron.test.ts` (real Electron: a press on a link that would move a sandboxed srcdoc frame is
  refused and reaches no listener; a new srcdoc still loads; the same window without the guard does navigate).
  「ブラウザ操作」's window is not an app window: its own preferences (no preload), session and guards, and
  it never hands a link to the member's browser (`browser-window.ts`, `agent-browser.md`).
- **Web permissions are default deny.** Electron grants every Chromium permission request
  (camera / microphone, notifications, clipboard, USB, …) when no handler is set.
  `guardEverySession` (`electron-adapter.ts`, called from `main.ts` before ready) installs a
  request and a check handler on the default session and every session created later:
  `permission-policy.ts` allows only `clipboard-sanitized-write` (navigator.clipboard.writeText)
  and `fullscreen`, and only for the app's own page (the packaged `dist/index.html`, or the Vite
  dev server's origin); everything else, and any other page (another file://, a web site, `blob:`
  frames), is refused (logged with the permission's name only). The microphone is not a web
  permission here: voice input records in its native helper and asks macOS itself
  (`voice-input.ts`, `systemPreferences.askForMediaAccess`). A new web feature that needs a
  permission adds it to `APP_PAGE_PERMISSIONS`. Test: `tests/ipc-permissions.test.ts`.
- **Sender checks.** Handlers that look at who sent them accept exactly the windows they are for,
  never "any window": `chatWindow:open` / `focus` / `list` / `closeAll` only the main window;
  `chatWindow:getContext` / `reportStatus` / `openFile` only a registered consultation window, and
  only about itself (`openFile`: a file of its own company folder, then `chatWindow:fileRequested`
  to the main window only); `app:closeResponse` (the answer to closing the main window,
  `services/close-guard.ts`; closing during a sync: once the renderer is done or gone, a running
  `gitSync.isRunning()` asks 「終わったら閉じる」 (default) / 「閉じない」 / 「すぐに終了する」 in a message box from
  `electron-adapter.ts`; waiting is `gitSync.whenIdle()`, then the renderer saves again; another close
  during the wait asks again, so a hung sync cannot trap the member; 「すぐに終了する」 saves the tabs once more and really quits,
  also from the macOS window button, which alone would leave the sync running with no window to ask in; a
  sync cut off half-way is the next sync's clean-up, `sync-guards.md`; test `tests/close-guard.test.ts`) only the main window; `appCommand:respond` (the main window's answer to
  the consultation AI's app command, `features/app-commands/ipc.ts`) only the window that was asked,
  and `appCommand:request` goes to the main window only (`commands.md` "Handed to the AI"). Choice prompts and tool approvals go to the window that shows their conversation
  (`webContentsForSession` in `main.ts`, `features/agent-interactions/owner.ts`; the owner is
  that window's webContents, so only it may answer, as before). Conversation events (`chatHistory:changed`, `handoff:changed`) go to every
  window (`createBroadcastPort`). Tests: `tests/chat-windows.test.ts`,
  `tests/ipc-chat-windows.test.ts`.
- Keep `main.ts` importable without side effects beyond registering handlers (startup stays in
  `app.whenReady`), because the IPC harness loads it under plain Node.

## IPC contract (`client/shared/ipc-contract.ts`, types only)

`IpcInvokeChannels` (invoke ↔ handle: args tuple + result), `IpcSendChannels`, `IpcSyncChannels`
(`sendSync`), `IpcEventChannels` (main → window payloads) and `ElectronAPI`
(`window.electronAPI`). The compiler checks both ends: `preload.ts` builds `window.electronAPI`
as an `ElectronAPI` through typed `invoke` / `send` / `sendSync` / `subscribe` helpers, and main
registers through `typedIpc(ipcMain)` (`electron/ipc/registrar.ts`, an `IpcRegistrar`, no
Electron import). The renderer types `window.electronAPI` itself (`src/shared/ipc/electron-api.ts`,
`declare global`), so it does not depend on `preload.ts`; preview pages fake it with
`Window['electronAPI']` (`tests/ui/fixtures`).

**Listeners** (staging 2026-11-29, `MaxListenersExceededWarning`): every open consultation tab stays mounted and
listens, so preload's `subscribe` keeps **one** ipcRenderer listener per channel that hands each event to its
subscribers (a throwing one is reported and never keeps it from the others) and removes it with the last unsubscribe;
main's quit hooks (`AppLifecycle`, `main.ts`; the windows' `quitting()` too) run in order behind one `before-quit` and
one `will-quit` listener, a throwing hook logged and the rest still run. Add a quit hook with `lifecycle.beforeQuit` /
`willQuit`, never another `app.on('before-quit')`. Tests: `tests/preload-subscriptions.test.ts`, `tests/ipc-app.test.ts`
「quitting: …」.

How to add a channel:
1. Add it to `shared/ipc-contract.ts` (channel → `{ args, result }`, or the event payload) and its
   `ElectronAPI` method (`Invoke<'channel'>`, or a hand-written signature when it adapts args).
2. Implement it in `electron/preload.ts` with named parameters
   (`(path: string) => invoke('fs:x', path)`, no `...args`).
3. Register with `ipc.handle('channel', …)` — a string literal on a variable named `ipc` — in
   the feature module. A local path from the renderer goes through the allowed-roots validator,
   and the parameter goes into GUARDED (or EXEMPT, with a reason) in
   `tests/ipc-path-guard.test.ts`.
4. Regenerate `tests/ipc-harness/ipc-inventory.txt` and review the diff in the PR. If `main`
   moved meanwhile, a rebase normally merges the file by itself (see below); regenerate after
   resolving a conflict in it rather than hand-editing.

## Lane markers (parallel lanes A connectors, B inbox, C plugins)

Three lanes add IPC in parallel (same scheme as `server.md` "Lane markers"); the spots where they
would collide carry `// lane A ▼` … `// lane C ▲` blocks (the ▲ lines keep the blocks apart for
git):

- `client/shared/ipc-contract.ts` — the payload-type imports, the end of `IpcInvokeChannels`,
  `IpcEventChannels` and `ElectronAPI`. Payload types go into the feature's own
  `client/shared/<feature>.ts`; the contract gets only the channel lines and the import.
- `client/electron/preload.ts` — the type imports and the end of `api`.
- `client/electron/main.ts` — the imports and one registration line per feature
  (`register<Feature>Ipc(ipc, { … })` / `wire<Feature>(ipc, { … })`, after the AI turns' one, so
  `session`, `recordsApi`, `minutes`, `notices` and `agentControl` exist); the feature's code stays
  in `electron/features/<feature>/`.
- `client/tests/ipc-path-guard.test.ts` — `GUARDED` and `EXEMPT`.
- `client/src/app/recordSource.tsx` — what the task card's source slot shows (`tasks-ui.md`).

A lane adds lines only right under its own `▼`, never moves or removes a marker.
`ipc-inventory.txt` has no markers: it is sorted, so lanes' lines merge; regenerate it (above),
never hand-edit.

## The startup timeline (always on)

Every startup writes one `[startup] …` line to the log and to `<userData>/startup-timeline.log` (the last 20
startups): main's phases (`main.imported` … `window.loaded`, `chatHistory.loaded(<conversations>)`), the main
window's marks (`r.firstRender`, `r.shell`, `r.tree`, `r.chatList.data` / `.painted` / `.topics`, `r.inbox.painted`)
and every IPC channel main answered until then (`name=<calls>x<total>ms/max<ms>`, from `typedIpc`'s optional
timing), plus the renderer's long tasks. All times are ms since main's process start. `services/startup-timeline.ts`
collects (a timestamp push; one asynchronous write at the end), `shared/startup-timeline.ts` formats and keeps
**names, milliseconds and counts only** — a name that is not a short identifier is dropped
(`tests/startup-timeline.test.ts` fails if a title would reach the line). The renderer (`src/shared/lib/startupTimeline.ts`)
reports once through `startup:report` (main window only) when its list and 受け箱 are painted, 10 s after its last
mark once AppShell is up, or at 60 s; main writes alone (`end=no-renderer`) 90 s after `app.ready`, and a report that
arrives after that still gets its own line (`end=late`: the renderer's marks and long tasks only, once). A new mark is a
`StartupMarkName`, called during render (no effect needed: it is a no-op after the first time).

## IPC characterization tests

`client/tests/ipc-*.test.ts` load the real `main.ts` under plain Node:
`tests/ipc-harness/electron-loader.mjs` (a `node:module` resolve hook) maps `electron` to
`tests/ipc-harness/fake-electron.ts`, which records `ipcMain` handlers, window sends, dialogs and
the `local-file` protocol; a fake server sits behind global `fetch` (`main-harness.ts`,
`loadMain()`; one main.ts per test file, all under one temp dir).

- `ipc-contract.test.ts` compares the whole IPC surface with `ipc-inventory.txt` (every handler
  and its parameters in main.ts, voice-input.ts and `features/**`, every window event, each
  preload function's calls and compiler-resolved type, unmatched ends = dead-code candidates; the
  renderer "uses" a method by calling it on `window.electronAPI` or naming it in an
  `ElectronPort<…>` / `VoiceInputPort<…>`) and
  asserts contract and running app agree (`notInContract`, `inContractButUnused` empty).
  Changing a channel or payload fails it on purpose: regenerate with
  `UPDATE_IPC_INVENTORY=1 npx tsx --test tests/ipc-contract.test.ts` and review the diff; the
  failure lists the lines added (`+`) and gone (`-`).
- The inventory file is one independent fact per line, sorted by code unit (`inventoryLines` in
  `tests/ipc-harness/inventory.ts`): `main.handle|on <channel> @ <file> (<params>)`,
  `main.send <channel> @ <file>`, `preload <name> -> <calls>` / `preload <name> : <type>`,
  `contract.<kind> <channel>`, `contract.type <Name>[.<member>] = <text>` (an interface per
  member), `unmatched.<list> <item>`. Keep it that way — no counts, line numbers or other
  entries derived from the rest, no multi-fact lines — because that is what makes PRs that add
  different channels merge cleanly, with the merged file equal to a regeneration on the merged
  code (the old JSON kept each contract interface on one line, so every two channel PRs
  conflicted). Two new names that sort next to each other (e.g. two new `unmatched.*` entries)
  can still conflict: keep both sides, then regenerate. No `merge=union` for it: the test would
  catch a bad union, but only after the merge reached `main`.
- **The contract is read through its composites** (preparing the split by area, 2026-12-03):
  the contract's files are `shared/ipc-contract.ts` plus `shared/ipc/*.ts` when that folder exists
  (`contractFiles()` in `inventory.ts`). The composites (`IpcInvokeChannels`, `IpcSendChannels`,
  `IpcSyncChannels`, `IpcEventChannels`, `ElectronAPI`, exported by `ipc-contract.ts`) may
  `extends` interfaces of those files; a composite's channels and its `contract.type <Composite>.<member>`
  lines come from its own members and those of every interface it extends, recorded under the
  composite's name, so moving a member into an area file changes only the heading lines (the
  composite's `extends …` and the area interface's own heading). A composite extending anything
  else (an outside type, a type alias) stops the generator, and so does one type name exported by
  two of the contract's files (its lines would hide one of them). Each other exported interface keeps
  its own `<Name>.<member>` lines. Preload lines still come from calling the exposed object.
- `ipc-contract-members.test.ts`: a channel or `ElectronAPI` key declared in two interfaces of one
  composite (its own and an area's, or two areas') fails, whatever its quoting (`foo`, `'foo'`,
  `['foo']`, a constant holding it; another computed name stops the check). TypeScript accepts
  the same member in two bases when the types are equal, so nothing else catches it; overloads in
  one interface count once.
- `preload-adapters.test.ts`: the preload functions that do more than forward —
  `flushChatSession` / `flushTomariSession` throw main's `error` and return the receipt itself,
  `onFileChange` hands a batch on one change at a time (`onFileChanges` the batch once). The
  inventory records their IPC, not what they hand back, so a move of the preload must keep these.
- `ipc-path-guard.test.ts`: every handler parameter named like a path (path / root / folder /
  dir) is GUARDED (called with a path outside every root it must reach `AllowedRoots.validate`
  and fail) or EXEMPT with the reason. A new path parameter fails until classified.
- The other files pin behaviour that lives in the handlers (refusals, result shapes); logic one
  level down keeps its own tests. One file: `npx tsx --test tests/ipc-fs.test.ts`
  (`IPC_HARNESS_VERBOSE=1` prints main's console).

## Guards on what the renderer hands main (keep them)

- Every renderer path (all `fs:*`, `local-file://`, `editor:backupBeforeOverwrite`, `editor:backupEdits`, `editor:saveImage`, `env:*`,
  `git:*` incl. sync / log / commitFileDiff, `backup:*`, `skills:*`)
  goes through `AllowedRoots.validate` (`client/electron/allowed-roots.ts`): inside a registered
  company root **by name and by real location** — every symlink resolved (`realpathSync.native`;
  for a missing path its deepest existing ancestor, dangling links followed), compared in NFC
  against that root's real path. Otherwise
  「このファイル（またはフォルダ）は会社フォルダの外を指すリンク（シンボリックリンク）のため、アプリでは開いたり変更したりできません。」
  (lexically outside keeps `Access denied: path is outside allowed directories`). Why: a link a
  teammate committed (`営業/メモ.md -> ~/.zshrc`, `資料 -> /`) let the app read and overwrite
  anything the member's account can (IPC security review, 2026-10). Test: `ipc-path-guard.test.ts`.
- **Which folders are roots** (security review 2026-12-13 #13): a folder the member picked in the dialog
  (`dialog:selectDirectory`), a working folder `companySetup:openWorkingFolder` checked, or a remembered company folder
  `fs:openCompanyFolder(companyId, folder)` opened — only for a company of the signed-in account and only that company's
  folder (a clone whose origin is its repository, or, without the shared folder, one with no `.git` that this account
  chose as the company's working folder before — `services/account-folders.ts`, per account; at the update, the first
  account signed in after it keeps the folders it opens, unless another account chose one since (`upgrade.json`,
  `claimUpdate`/`usedBeforeUpdate`) —; `features/fs/company-roots.ts`). The default parent
  (`companySetup:defaultParentFolder`, `~/AI Company Builder`) is never a root: the setup handlers take only a company
  folder directly in it (no link, never deeper: `placeOf`), and the folder becomes a root once it is set up as this
  account's (Codex review 2026-12-13 round 2 #1; `ipc-app.test.ts` 「the default company folder…」). `fs:registerAllowedRoot` adds no new root (only a folder already inside one). Every
  root goes at a sign-out and when another account signs in (`AllowedRoots.clear`, `main.ts`). The folder dialog,
  `fs:openCompanyFolder`, `companySetup:openWorkingFolder` and `git:setupCompanyRemote` are pinned to the sign-in they
  were asked in (`generation`): one answered after a sign-out or another sign-in adds and remembers nothing. Offline,
  `git:setupCompanyRemote` on this company's clone still settles and opens it (the screen goes on with it). Before a folder is added, what another account or an older app left in it is put away
  (`beforeOpening`, `private-folders-client.md`). The harness makes roots through the dialog (`h.allowRoot`). Tests:
  `ipc-fs.test.ts` 「roots: …」.
- **A history request is answered under the sign-in it arrived in** (`features/chat-history/ipc.ts`
  `withinOneSignIn` and `own`): another sign-in while it waited refuses it, whatever it read or wrote (Codex review
  2026-12-13 #4; `chat-history-owners.test.ts`). The record tools' tokens likewise: one answered after another
  sign-in (first issue or renewal) is ended and never used, and a turn's call after it ends with `TURN_ENDED`
  (`records/api.ts`; `record-tools-missing.test.ts`).
- **Whose a copy in main is** (`electron/account-scope.ts`, security review 2026-12-13 #4 / #13–#15; the renderer's
  copy of the rule is `src/stores/accountCompanyReads.ts`): a read is pinned when it starts (`pinAccount`: server,
  account, the sign-in's `Session.generation()`, its cookies) and its answer used only while `stillCurrent`; a copy kept
  in memory is keyed by `accountKey`, one on disk lives in the account's folder (`ownerFolderName`); something written
  before it had an owner goes to the signed-in account only when the company folder's git identity is its email
  (`legacyOwnerIsMe`), and is set aside otherwise — never handed to the next person. Users: the chat history, the private folders'
  list, the broker tokens, the AI policy, the record tokens' renewal, 所属.
- **Reading outside the company folders** happens on one channel only, `fs:copyFromExternal`'s source (a Finder
  drop), and that path never comes from the page: preload's `copyFromExternal(file: File, dest)` asks Electron
  (`webUtils.getPathForFile`) where the member's dropped File lies and sends nothing otherwise — a script in the page
  (an XSS) once named `~/.ssh/…` there and read the copy (audit 2026-12-05 #2). A new channel that reads outside goes
  into `OUTSIDE_READS` in `tests/ipc-path-guard.test.ts` (its one preload caller must take a `File`); tests also
  `preload-adapters.test.ts`.
- Operations on the entry itself (`fs:delete`, rename/move source, `git:revertFile` of a new file)
  judge the link, not its target (delete uses `lstat`), so a link inside can still be removed. The
  file tree lists links without descending into them.
- Secret values never go to the renderer. The company `.env` (skills' API keys) is answered
  by `env:status` as per name `{ set, last4? }` (`client/shared/env-file.ts`; every entry counts
  as secret, `last4` only for values of 12+ characters) and changed by `env:update` (a value sets
  or replaces one name, `null` removes it; other lines and comments stay; bad names, line breaks
  and non-strings are refused). Same shape as `config:getApiKeyStatus`. The value-returning
  `env:read` / whole-file `env:write` were removed (renderer and main ship together). Test:
  `ipc-fs.test.ts` ("env:status never hands a .env value to the renderer"). The server session
  stays in main too: `auth:signIn` / `auth:signUp` answer only `{ success, error? }` (Better
  Auth's response body carries the session token; who signed in comes from `auth:getSession`,
  the `/api/me` user fields). Test: `ipc-app.test.ts` ("auth:signIn / auth:signUp never hand the
  session token").
- **The invitation's 「アプリを開く」** (`ai-company-builder://open?server=<origin>`, 2026-11-02,
  管理画面の見直し 2-2; `build.protocols` in `client/package.json`; `electron-adapter.ts`
  `receiveAppLinks`: `open-url`, a second instance's and the first launch's arguments) only
  *offers* a server: `features/app-link/link.ts` passes an https origin alone (http only on
  loopback; no credentials, path, query or fragment, one `server`), `features/app-link/ipc.ts`
  holds it only while the app has no server (a link never switches a configured app), and
  `appLink:acceptServer` saves the address main holds — never one the renderer names — after the
  member saw it and pressed ［ログイン］ and that server answered `/api/config` as ACB. ［つなぐ］ is
  part of ［ログイン］ (UX review 20, owner decision 4, 2026-11-28): the offered address is shown as
  「つなぎ先」 (host large) above the email and password (`SignInForm`, in `ServerSetupScreen`);
  ［ログイン］ first accepts the address, then signs in, so no password is sent before the member
  pressed with that host on screen (an address that cannot be accepted sends none). The renderer
  passes the address it showed (`acceptServer(shown)`) only as a confirmation: main refuses
  (`APP_LINK_CHANGED`) when it differs from the one it holds, or is missing, so a newer link that
  arrived between the screen's last look (every 1.5 s) and the press is never used. A newer link
  seen while the form is up is not a quiet update: the form starts again (`key` = the address, so
  the typed password is gone) under 「つなぎ先が変わりました…」. 「つながない」 stays beside the host
  until it is accepted, and a look that started before it is not applied after it. The sign-in screen of a configured app shows its
  host the same way. **Main also guards where the password goes** (UX stage 3 review, 2026-11-29):
  accepting and signing in are two IPC calls, and the server can be saved by another step between
  them (an address typed before the link came, whose check answered late). So both sign-in screens
  pass the address they show to `auth:signIn(email, password, server)` — also on a retry after
  connecting, which skips the accept — and main, reading its server once, sends nothing and answers
  `AUTH_SERVER_CHANGED` when that is not this computer's server (trailing slashes aside; none, `''`, a
  non-string or another address is refused). `server` is **required** (owner decision 2026-11-29:
  renderer and main ship together, so no released renderer calls without it); a call without one
  sends nothing. The typed path's check that answers after its screen was replaced (a
  link's form came) saves nothing (`TypedAddress`, a callback ref, no effect). Before sign-in nothing names the company (owner decision 6): the host is the
  check, the company's name shows only on the join screen after sign-in (`download-choices.md`).
  With no server and no link, the first screen waits for the link (「招待のメールから始めます」);
  typing the address (`config:validateServerUrl`, then `setServerUrl`) is its side path
  「招待のメールが見当たらないとき」. Accepting a link also asks in main's own dialog (below). Tests: `tests/app-link.test.ts` (mutation-checked: the shown
  address), `ipc-app.test.ts` 「an invitation link (open-url) never points…」 and 「auth:signIn with
  the address the screen showed…」 (mutation-checked: main's comparison),
  `tests/ui/sign-in.spec.ts` (accept before sign-in, the address on screen, a newer link refused,
  a newer link while typing clears the form, a typed address's late check saves nothing and every
  sign-in names the address on screen — mutation-checked).
- **This computer's server address is main's decision** (12/5 audit High #3: a renderer XSS could
  point the app at another server and send it the login, sync's token, files and records).
  `config:setServerUrl` (`features/settings/server-address-ipc.ts`) and `appLink:acceptServer` only
  *propose*; main checks (`services/server-address.ts` `checkServerAddress`: the origin alone, no user
  name / password / path / query / fragment, https — http only for `localhost`, `127.0.0.1`, `[::1]` —,
  a host that is no private, loopback, link-local, CGNAT or multicast address by IP or by any address
  its name resolves to (this computer's own names aside), and `/api/config` answering as ACB with
  `redirect: 'error'`, all within 5 s), then asks the member in a native message box naming the address
  (`createServerChangeConfirm`, from `main.ts` through `createMessageBoxHost`): 「接続先のサーバーを ○○ に変えます。今のログインは終わります。」
  (［キャンセル］ is the default), or 「接続先のサーバーを ○○ にします。」 on first setup. No answer, or
  ［キャンセル］, changes nothing (`つなぎ先は変えていません。`). One change at a time; a server saved
  meanwhile by another step is not overwritten. Before another server is saved, main leaves the old
  one exactly as `auth:signOut` does (`registerAuthIpc` returns `signOut`; `main.ts` `leaveServerHere`):
  the old server is told, the session cookies (and so git's token) are dropped and every `onSignedOut`
  forgetting runs (broker tokens, write access, site logins, watchers, consultation windows, …), then
  the main window's page is reloaded; the member signs in again. A sign-in / sign-up answer that arrives
  after that sign-out (or for another server than the one asked) keeps no cookie (`auth/ipc.ts`, the
  sign-in pinned with `account-scope.ts` `pinAccount` / `stillCurrent`; test `server-address.test.ts`). A typed address the member confirmed after leaving its
  screen still completes the setup (`ServerSetupScreen`). `config:validateServerUrl` is the same
  check (no fetch of its own), so the renderer cannot make main fetch an arbitrary or private URL.
  A company folder cloned from the old server keeps its remote but is not synced and never gets the
  token (`sync-guards.md` "The token goes only to this computer's server"; Windows' askpass helper is a
  known gap there). Not covered: a name could
  resolve differently between the check and the request (DNS rebinding). A company server inside a
  private network cannot be used: allowing one needs an explicitly managed allow-list on the
  computer (later, e.g. pushed by MDM), never an exception the renderer supplies. Tests: `tests/server-address.test.ts`,
  `tests/ipc-server-address.test.ts`, `tests/app-link.test.ts` (each guard mutation-checked).
- `backup:openFolder` opens only a folder directly under `.backups/` or `acb-private-backups/`;
  `editor:saveImage` takes only the bytes and the document (main makes the path: `images/` beside it, a real folder —
  never a link —, the kind from the bytes, `wx`); `skills:publish` / `makePrivate` refuse a multi-line entry (`makePrivate` also a skill already
  shared); `fs:createFile` / `rename` / `move` / `copyFromExternal` / `copy` never replace an
  existing target (`files-and-editor.md`); `skills:toggleNurturing` only a
  `SKILL.md`; `shell:openExternal` only `http:` / `https:` / `mailto:` — and a built-in connector's desktop-app link in
  exactly the shape its declaration allows (`isConnectorAppLink`, `shared/core/builtin-connectors.ts` `appLink`; no other
  scheme, no other shape of the declared one), which the shell opens only when an app on this computer takes it
  (`electron-adapter.ts` `openExternal`: `app.getApplicationNameForProtocol`, else refused so the screen opens the web
  page) (`electron/external-url.ts`; test `ipc-app.test.ts` 「…a connector's app link in its exact shape only…」).
- A file the renderer names reaches a git pathspec as `:(literal)<path>`, built only by `literalPathspec`
  (`client/shared/git-pathspec.ts`, the same rule sync follows: `sync-guards.md` "Paths reach git literally")
  (`git:revertFile`: 「元に戻す」 of `a*.md` or `note[1].md` put back look-alikes without keeping them, audit 2026-12-05
  中18; test `ipc-git.test.ts` 「…whose name reads as a pattern…」; `git:fileDiff` too).
- A commit the renderer names reaches git only as a hex object id (`commitIdArg`,
  `/^[0-9a-f]{4,64}$/i`, `git-search.ts`; `showCommitArgs` / `commitFileDiffArgs`), and paths
  always follow `--`. Other renderer-supplied git arguments are after `--`, behind `-e`, or
  prefixed (`origin/main:<folder>`, `/` and `!/` sparse patterns). `--output=<file>` once let
  `git show` write anywhere. Test: `client/tests/ipc-git.test.ts`.
- Known gap: the server does not refuse committed symlinks yet (it needs a client recovery first,
  or members would be unable to sync), and sync and the chat write guard judge paths lexically.
