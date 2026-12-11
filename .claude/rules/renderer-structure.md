---
paths:
  - "client/src/**"
---

# Renderer structure (`client/src`): where code goes

The renderer was moved (2026-10, refactor phases 2–5) from folders by kind (`components/`,
`hooks/`, `lib/`) to folders by feature. The goal is that an agent finds what to touch from the folder name alone
and does not read hundreds of unrelated lines to change one thing. Area rules (what the code must
do) stay in their own files — `files-and-editor.md`, `chat-ui-and-history.md`,
`download-choices.md`, `private-folders-client.md`, … — this file says only where code lives.

## Target layout

```
client/src/
  app/              start-up, providers, the screen skeleton (AppShell): composes features
    frames/           how the main screen's parts are arranged (ClassicFrame, DestinationFrame)
  features/<name>/  one feature: its screens, hooks, data access, pure logic and tests
    components/       presentational parts (props in, JSX out)
    hooks/            state, effects and data loading, one concern per hook
    api.ts            the IPC calls this feature makes (window.electronAPI)
    model.ts          pure logic, no React (more files if it grows)
    *.test.ts         node tests, next to the code they test
  shared/
    ui/             generic parts used by several features (dialogs, menus, badges, icons)
    hooks/          hooks two or more features use (write access, sparse checkout, departments)
    lib/            logic that belongs to no single feature (paths, file events, perf marks)
    ipc/            window.electronAPI's types (electron-api.ts) and the ports of shared parts
    commands/       the renderer's command registry and shortcut dispatch (commands.md)
    frame/          the generic `Destination` a feature declares (destinations.ts only)
  stores/           app-wide state (appStore, authStore); feature state lives in its feature
  i18n/  types/
```

Planned features: `workspace` (department tabs, left panel tabs, panel layout, department
choice), `skills`, `files`, `editor`, `doc-review` (the Markdown review of a document),
`chat`, `sync`, `history` (a file's 「前の版」), `search`, `records` (the read-only record card and a
file's 「つながっているもの」), `settings`, `auth` (server address, sign-in, session),
`company` (choosing a company and setting its folder up: the company selector), `tasks` (やること:
the task list tab, `tasks-ui.md`),
`notifications` (the notices' port and `useNotices`, `notifications.md`), `insights` (気づき: its ports today, the panel in stage 1 PR 1-2, `notifications.md` "気づき in the app"), `inbox` (受け箱: the classic bottom
panel's one list, the destination frame's 受け箱・連絡 places, and the title bar's ［受け箱］ since I2, `notifications.md` "The inbox"), `absences` (the settings'
「不在と代わりの人」, shown by `settings`; `records.md` "Absence and the delegate"), `jobs` (the settings'
「定期の仕事」: the member's scheduled jobs and 「受け取る」, `jobs.md` "The screens"), `records-table` (「記録の一覧」, the
middle's table of records; reached only through its `entry.tsx`, `tasks-ui.md` "The records table (B4)"), `after-meeting` (4b-4's update proposal card and weekly buttons under a job's やること, behind the company switch `afterMeeting`; reached only through its `entry.tsx`, `jobs.md` "The 4b-4 screens (PR6-A)"), `tomari` (とまり's conversation pinned in the chat, 「とまりが覚えていること」 and the ways to call it — 受け箱's box, the key's strip, ⌘K —, reached only through its slot `hooks/useTomariSlot.tsx`; `chat-and-agents.md` "とまり's conversation", "Calling とまり"), `decide` (the new 受け箱 behind its switch, reached only through `hooks/useDecideSlot.tsx`, imported by `src/app/` alone; `notifications.md` "The new 受け箱"), `browser-plans` (「ブラウザ操作」's approval card,
opened by plan id from the chat and the inbox, and the inspection's card, `agent-browser.md`). Only create what you need; add a feature
folder when the code has no home among these.

Naming: `doc-review` is the review of a Markdown document (sidecar `*.review.*.json` files). Do
not call it `review`: in the app "review" already means 「確認をお願いする」 (`request_review`,
`ReviewRequestCard.tsx`, `src/features/chat/reviewRequest.ts`), which belongs to `chat`.

## No legacy folders

`components/`, `hooks/`, `lib/` and `utils/` were emptied into `features/` and `shared/` and
deleted (refactor 5-6). Do not create them again: new code goes to `features/<name>/` or
`shared/` (`app/`, `stores/`, `i18n/`, `types/` as in the layout above).

## Principles

1. **Colocate what changes together.** A screen, its hooks, its pure logic, its types and its
   tests sit in one feature folder. Split by "changes together", not by line count.
2. **Dependencies point one way: `app → features → shared`.** A feature never imports another
   feature; `app/` composes them (pass data and callbacks through props). `shared/` never
   imports `features/` or `app/`. `stores/`, `i18n/` and `types/` may be imported from anywhere.
   An unavoidable cross-feature import is registered **per imported file**, with its reason, in
   `FEATURE_IMPORT_EXCEPTIONS` (`client/tests/architecture-boundaries.test.ts`,
   `'files -> doc-review/model.ts'`): any other file of that feature still fails. What another
   feature may see: in principle only its pure functions and types (`model.ts`), and components
   registered with a reason; using its `hooks/` or `api.ts` needs a reason why it cannot be
   avoided. A PR that adds an entry says why `app/` cannot compose the two through props or a
   slot. Still no barrels: the registered files are a feature's public surface.
   The model of a slot: the editor declares what it needs of another feature as a small typed
   slot of its own (`features/editor/selectionSlot.ts`, `reviewFrameSlot.ts`: parts as render
   functions taking the editor's props, and a state hook the screen hands in as a constant), and
   `app/` fills it with that feature's parts (`app/editorSelection.ts`, `app/editorReviewFrame.ts`);
   since 2026-11-29 the editor sees only doc-review's `model.ts`.
   "Imported from anywhere" still makes no new folder-level cycle (`KNOWN_FOLDER_CYCLES`, same
   test, value imports only): `stores/` importing a feature or `shared/` that imports `stores/`
   back closes one. Listed today: `features/auth` ⇄ `shared` ⇄ `stores` (authStore calls
   `features/auth/api.ts`; appStore uses `shared/` while shared hooks read appStore); untangle
   by moving authStore into `features/auth` and handing `shared/` what it reads from appStore.
3. **No barrel files.** No `index.ts` that re-exports a folder: import the file you need. The
   boundary test, not a public index, guards a feature's edges (barrels also defeat tree shaking).
4. **IPC goes through a data layer.** Components, hooks, stores and `App.tsx` do not call
   `window.electronAPI` directly; a feature's `api.ts` (or `shared/ipc/`) does. The boundary
   test fails on any other use, with no list of exceptions (the last older callers moved
   2026-10-30). A store imports the port functions it needs (`authStore` →
   `features/auth/api.ts`, `appStore` → `shared/ipc/allowed-folders.ts`); calls that reach the
   company server are ports like any other, one small port per role, never a server client
   object. The IPC contract itself (channels, arguments,
   `client/shared/ipc-contract.ts`) does not change for this: `ipc-and-main-process.md`.
   **Small ports, never one client object** (owner, 2026-10-29): an `api.ts` names only the
   methods it uses (`ElectronPort<'readFile' | …>`, for `voiceInput` `VoiceInputPort<…>`, both in
   `src/shared/ipc/electron-api.ts`), grouped
   by what they can do — read on this computer, write on this computer, send outside — so a
   later plugin bridge can be handed exactly one group. No wrapper of the whole API, and no
   stand-in that pretends something exists: what a setup lacks is a capability the UI reads.
5. **A screen component composes named hooks.** State, effects and IPC go into hooks named after
   their concern (`useDepartmentSelection`, `useEditorPersistence`); presentational parts take
   props and render; React-free computation is a pure function in `model.ts`. The chat panel
   (`features/chat/`, `chat-ui-and-history.md`) is the model to follow.
6. **One hook per `use*.ts` file, in its owner's `hooks/`.** A hook lives in the `hooks/` of
   the feature that uses it; only a hook two or more features use goes to `shared/hooks/` (the
   skeleton `app/` does not count as a feature). Do not gather all hooks in one folder, and do
   not export a hook from a file named otherwise (`shared/lib/fileVersions.ts` keeps the store,
   `features/editor/hooks/useFileVersion.ts` the hook), so a hook is found by its file name.
   Exceptions, kept in the file of their mechanism: a store's selector hooks (`useAppStore`,
   `agentStatusStore.ts`, `consultationStatusStore.ts`) and the command registry's hooks
   (`useCommandHandler`, `useCommandAvailable`, `useKeybindings` in `shared/commands/commands.ts`).

   **When to extract a hook into its own file** (owner, 2026-10-31; "one hook per file" applies
   to the hooks you extract). Extract only when one of these holds:
   1. two or more components or features use it;
   2. it holds exactly one connection to the outside — an IPC subscription, an event listener, a
      timer, a data load — with its clean-up (`useIpcEvent`, `useEventListener`, `useInterval`
      are the good kind);
   3. it has rules worth testing on their own — but first consider a pure function in `model.ts`.

   Otherwise keep the state and handlers in the component that uses them, where they change
   together with the screen; if that file passes ~300 lines, one line at its top says why it is
   not split. Do not create hooks that only wrap one `useState`, or lifecycle-named hooks
   (`useMount`, `useUpdateEffect`). Naming check: you can say "this hook does X" in one phrase;
   if the description needs "and" / "or" (「と」「や」), rethink the split. Why: extracting to cut
   line counts does not cut reading — single-use hooks spread over many files cost people and the
   AI more. Code already split stays as it is; this applies to new code.
7. **About 300 lines per file.** A new or split file over ~300 lines states in one or two lines
   at its top why it stays whole. Do not split finer than that: hopping between tiny files costs
   more reading than it saves.
8. **Comments say why, not what.** Inline comments at most two lines; no links or change history
   in comments. Long background belongs in the internal `docs/architecture/` notes; rules that
   must hold belong in `.claude/rules/`.
9. **Nest at most 3–4 levels** (`features/<name>/components/X.tsx` is the deepest normal case).

## What goes in `src/shared/`

Two kinds; a new file says on its first line which one it is:

1. **Generic** — knows no ACB vocabulary (department, skill, chat, review, sync, …): buttons and
   dialogs, path operations, `useInterval`. No reason line needed.
2. **ACB foundation** — uses ACB vocabulary and two or more features use it (`useWriteAccess`,
   `departments.ts`). Its first line names the features that use it and why it cannot live in
   its owner feature.

When unsure, keep it in the owner feature and register the import exception: moving it to
`shared/` later is easier than moving it back. Existing files are reviewed when touched. If the
foundation files become hard to tell from the generic ones, consider `shared/domain/`.

## Where types go

Agents find a type by its name, so one name means one definition: two types called `Company`
with different fields send a fix to the wrong one. Three places:

1. **Contract types** (the server API, IPC): defined only in `shared/types/` and
   `client/shared/ipc-contract.ts`. The renderer imports them and never copies them; a re-export
   (`export type { X } from …`) is fine.
2. **One feature's types**: in that feature's `model.ts` (a `types.ts` when it grows), e.g.
   `Skill` / `SkillTool` in `features/skills/model.ts`, `FileEntry` in `features/files/fileTreeModel.ts`.
3. **Screen types several features share**: `client/src/types/` (`DepartmentConfig`,
   `CompanyView`). Build them from the contract type when they are one (`CompanyView extends
   Pick<Company, …>`); when they really are something else, give a name that says the role
   (`CompanyView`, `DepartmentFolder`), never the contract type's name (owner decision D10).

`client/tests/architecture-boundaries.test.ts` fails when an exported type's name is defined
(`interface X`, `type X =`) in another file of `client/src`, `client/shared` or `shared`; a file's
private `Props` / `Options` do not count unless the name is also exported somewhere. Deliberate
duplicates go into `TYPE_NAME_EXCEPTIONS` there with a reason (none today).

The same test caps `// eslint-disable… react-hooks/exhaustive-deps` in `client/src` at today's
count (`MAX_EXHAUSTIVE_DEPS_DISABLES`; lower it when one goes, never raise it) and requires a
reason with each: `-- reason` on the directive, or a comment on the line above.

## Effects

`useEffect` is for syncing with something outside React. The renderer had 172 (2026-10-31,
owner-approved reduction, refactor stage 3); most belong elsewhere. Sort each one:

- **A. Syncing with the outside world** — IPC event subscriptions, DOM / keyboard / mouse
  listeners, timers, observers, a third-party widget (CodeMirror), writing to an external store.
  Legitimate. Prefer the small shared hooks in `src/shared/hooks/` over a hand-written effect:
  `useIpcEvent(subscribe, handler, enabled?)` (a data-layer `on…` function), `useEventListener`
  (window / document / an element, `capture`, `passive`, `enabled`), `useInterval(fn, ms | null)`,
  `useIsNarrowerThan(px)` (a callback ref + ResizeObserver, no effect), `useLatestRef`; a focus on
  mount is `autoFocus`. These generic hooks live in `shared/hooks/` even before a second feature
  uses them. Comparing with the previous render (`useState` of the previous value, adjusted while
  rendering) replaces an effect that only reacts to a prop change (`useConsultationStatus`).
- **B. Derived state** — a value computed from props / state and stored with `setState` in an
  effect: compute it during render (`useMemo` only when it is expensive).
- **C. Chains that react to state to trigger an action** (save when the status turns ready,
  tell the parent, fill a field after a choice): do it in the event handler or callback that
  caused the change.
- **D. Data loading**: in the feature's small data hook (`hooks/use<Thing>.ts` over its
  `api.ts`), not inline in a component. A view that reads from the server and is mounted again (a tab
  switched back to) starts from what it showed last: `useShown` over a `createShownCache`
  (`shared/hooks/useShown.ts`, `shared/lib/shownCache.ts`; memory only, `records.md` "What was shown
  comes back at once") rather than a cache of its own.
- **E. Resetting state when a prop changes**: give the component a `key` (or render it only while
  open) instead of clearing state in an effect.

New effects only for category A, preferably through the shared hooks. Also avoid an effect that
only copies the latest value into a ref (`xRef.current = x`): use `useLatestRef`
(`src/shared/hooks/useLatestRef.ts`); a parent's handle on a child is `useImperativeHandle`. `architecture-boundaries.test.ts`
caps the `useEffect(` calls in `client/src` (tests excluded) at today's count
(`MAX_USE_EFFECTS`): lower it when you remove effects, never raise it.

## How to move code

- **Move-only PRs are separate from PRs that change behaviour.** A move-only PR is `git mv` plus
  import updates: easy to review, and `git log --follow` keeps the history. Refactor in the next
  PR.
- In the same PR as a move: update every `.claude/rules/*.md` `paths:` entry and every path
  mentioned in rule text and code comments (rules reference `client/src/...` in ~30 places; a
  stale `paths:` silently stops a rule from loading), the preview pages that import the moved
  file (`client/tests/*-ui.tsx`), and the tests (move a node test next to its code with
  `git mv`).
- Security guards move together with their tests and keep their wording: `useWriteAccess`,
  `ReadOnlyBadge`, the not-downloaded refusals (`download-choices.md`), private folder names never
  shown to non-readers (`private-folders-client.md`). Error and log texts do not change in a move.
- Data formats stored in company folders do not change: the review sidecars
  (`<file>.md.review.<id>.json`, `<file>.md.reply.<hash>.json`, `<file>.md.review-request.json`) and their fields
  are read by members' apps and by the AI.
- Where something goes when several features use it: one feature uses it → that feature; two or
  more → `shared/`; only the skeleton uses it → the feature it belongs to (the skeleton may
  import any feature).

## Tests

- Node tests (`*.test.ts`) sit next to the code they test (`features/doc-review/model.test.ts`
  beside `model.ts`). How they run: `testing.md`.
- Tests that look at the whole tree or need fixtures stay in `client/tests/`:
  `architecture-boundaries.test.ts`, `sync/`, `sync-harness/`, `ipc-harness/`, `ui/`
  (Playwright), `perf/`, the preview pages `*-ui.tsx` / `*-ui.html`, the Swift tests.
- Write tests of the contract (input → promised result, failures, edge cases), not snapshots of
  today's behaviour; before writing one, be able to name the bug it catches.

## Planned shape of the screen (build toward it, do not hard-code around it)

These are the owner's decisions for the skeleton work (splitting `src/app/AppShell.tsx`, formerly `SkillCentricLayout.tsx`;
D7–D9, confirmed 2026-10-30).

- **Panel registry (built, Phase 4-6).** The left panel's tabs are a list of registered panels,
  today's three (Skill / ファイル / 検索; the 履歴 tab gave way to a file's 「前の版」) included: `src/features/workspace/leftPanels.ts`
  (`LeftPanel`: id, title, icon, optional badge count and visibility, mount policy, `onOpen`,
  `render`; `resolveLeftPanel`) drawn by `components/LeftPanelTabs.tsx`. Every tab
  always shows its name on one line (owner 2026-11-02: never icons only, never a name broken
  across lines): icon and name side by side when the strip has room (`tabStripWidth`), else the
  name (11 px) under its icon; when even that does not fit (many plugin tabs) the strip scrolls
  sideways and the chosen tab is scrolled into view. The narrow column's minimum (`PANE_LIMITS.fileTree`,
  200 px) is what the five tabs need stacked (`tests/ui/tasks-layout.spec.ts`); `src/app/AppShell.tsx`
  registers them from the features' declarations ("Destinations" below). A remembered id with no shown panel opens the first one, and the saved id is
  kept (an extension's tab may register later; `skill-layout-state.spec.ts`). An extension's
  entry will carry the text its manifest declares and render the app's isolated frame, never its
  own React. Same idea as the agent registry (`client/shared/agents/registry.ts`).
- **The frame (UX stage 5, 2026-11-29).** `AppShell` assembles the screen — the hooks, the state (hidden panes,
  the bottom panel open, the consultation list open, `useSplitLayout`, the shortcuts) and the rendered parts — and
  hands the parts as one typed `FrameParts` (`src/app/frames/frameParts.ts`: title bar, overlays, department tabs,
  `places` (the destinations with their parts), open tabs, a chat pane, the inbox, the not-downloaded prompt,
  dialogs; named by what a part is, not where it sits). A frame only arranges them: it imports values only from
  `features/workspace/` and gets everything else through its props. **Two frames for four weeks** (owner decision
  2026-11-28/29):
  - **`ClassicFrame`** (`src/app/frames/ClassicFrame.tsx`): today's screen — the left tabs (`CLASSIC_TABS`), the three
    splits, the bottom panel with the inbox (drawn in two places, below), the collapsed strips. Its sizes are the
    classic `layout:<company id>` ("Split-tree layout").
  - **`DestinationFrame`** (`src/app/frames/DestinationFrame.tsx`, plan 4, **the default**): the destination strip at
    the far left (`features/workspace/components/DestinationStrip.tsx`, fixed `w-20` = `DESTINATION_STRIP_WIDTH`, every
    name under its icon, in `DESTINATION_ORDER`), the chosen destination's list column (`LeftPanelScreens`, the classic
    tabs' mount policy), the open tabs in the middle (the same `TabbedEditorPanel`: preview tab, 固定, 片づける / 開き直す
    unchanged) and the consultation on the right; opening something never changes the consultation. **No bottom
    panel**: the inbox is two destinations, 受け箱 (first, with the title bar's two counts as its `mark`) and 連絡 (after
    やること, no count), declared by the inbox feature and handed by its slot (`useInboxSlot` `places`; `visible` only in
    this frame); the title bar's ［受け箱］, ⌘J, ⌘K 「受け箱」 and the morning's Mac notification choose 受け箱, and a row's
    card opens as the middle's one screen tab `acb-view:inbox` (`notifications.md` "The inbox in the destination
    frame"). 「会議の記録」 is a destination of this frame only ("Destinations"). A destination marked `companyWide`
    (受け箱・連絡) stays usable over a department not downloaded here: the prompt then covers only the middle.
    Sizes: `features/workspace/destinationLayout.ts` (pure, tested), the split tree's rules on the window less the
    strip, saved under `frameLayout:<company id>` = `{ version: 1, list, chat }` (`useSplitLayout`'s `LayoutStorage`);
    it never writes `layout:<company id>`, so switching back shows the classic layout as it was. **A place's list
    minimum**: a destination may declare `listMin` (受け箱・連絡: 400 px, their rows were made for the wide bottom panel);
    while it is chosen the list column is drawn at least that wide (`PaneView.listMin`, `fitLayout`), a drag of the
    divider stops there, and the saved size (one for every place) is unchanged — a drag of another divider meanwhile
    saves the list's own size, not the wider one drawn (`layoutAfterResize`); a smaller window still takes the column
    down to its own 200 px after the consultation, so the middle keeps `MIDDLE_MIN` (`layoutTree.test.ts`). **The consultation
    list** (decisions 21・22 #5 and #12): beside the conversation from a 1600 px window, folded and opened over the
    conversation under it, and folded first when the middle would go under `MIDDLE_MIN` with it beside — before the
    window takes room from the consultation or the list column (`consultationListPlacement`,
    `DESTINATION_LAYOUT_STORAGE.chatAside`). Beside, its 256 px (`CONSULTATION_LIST_WIDTH`, ChatSidebar's `w-64`) is
    drawn on top of the consultation's saved width (`useSplitLayout` `chatAside`), so folding gives the room to the
    middle and the saved size stays the conversation's; a drag of either divider stops where the middle keeps its
    minimum. The placement is decided again only when the window, the panes shown, the place's `listMin` or the company change (and on
    「いつもの形に戻す」), never by the member's own drag or keys, and it depends on no measurement (no loop). Open /
    closed is AppShell's `consultationListOpen` (entering beside opens, entering over folds, within one placement the
    member's toggle holds), handed to `ChatPanel` `consultationList`. The classic frame keeps its list closed at start.
  - **とまり's place** (2026-12-11; `features/tomari/destinations.ts`, `kind: 'chat'`, first in `DESTINATION_ORDER`, shown
    while とまり is): the consultation fills the screen — the frame folds the outer split's `side` (`chatFull`), which stays
    mounted, and the chat is the same pane, never a second one, so a draft and a running reply survive going and coming
    back. Its list sits beside it at any window width (its open state is kept apart from the list's elsewhere); a
    conversation is at most 896 px wide (`max-w-4xl`) (`ChatPanel` `full`). Entering it — a press, or a start there — brings とまり's
    conversation to the front; any other chosen there keeps the whole screen, and whichever is in front stays on the right
    at the next place. A file, record or card opened goes to ファイル's place (`showMiddle`, like a wide place). ⌘B, ⌘⇧C and
    their buttons do nothing there; a chat the member had hidden is shown for it. A start opens the place left last
    (`editor:<company id>` `leftTab`); a member's first start in a company, とまり. Until main offers とまり, and in the
    classic frame, Skill stands in; once main says no, Skill is the saved place, so とまり offered later never takes the
    screen by itself. Tests: `tests/ui/tomari-place.spec.ts`.
  - **The same parts in both**: ChatSidebar (groups, search, pins, 別ウィンドウで開く, link marks, 「この件の相談」 for the
    record viewed in the middle, 「いま見ているものの相談だけ」), the record and task cards with ［この件を相談する］,
    working through やること and the inbox, are one component each; only where they sit differs.
  - **The switch** is `src/app/frameChoice.ts`: this PC only (localStorage `appFrame` = `classic` | `destinations`;
    unreadable or unknown → the default, `destinations`), one item in あなたの丸 → 「表示・言語」 (「前の画面の形に戻す」 /
    「新しい画面の形にする」); AppShell picks the frame and its order. The consultation and the open tabs stay mounted
    across a switch (`shared/hooks/useKeptPart.tsx`: a portal into a node each frame only lends a spot), so a reply
    being written or an unsaved edit is never cut; switching closes the inbox's card tab and keeps the inbox on screen
    (受け箱・連絡 ⇄ the bottom panel, ファイル beside it in classic).
  - **The four weeks** start when stage 5 reaches main (version 0.2.0). Then **one PR (D1) deletes the classic
    frame**: `ClassicFrame`, `CLASSIC_TABS` / `classicLeftTabs`, the switch (`frameChoice.ts` and its menu item), the
    classic `layout:<company id>` reading, the bottom panel (`BottomPanel.tsx`, the `middle` tree, ⌘J's panel toggle,
    the inbox slot's classic `title` / `heading` / `body` and the card beside the list) and `useKeptPart` if nothing
    else needs it; the boundary test's `CLASSIC_TABS` check and the classic half of `frame-parity.spec.ts` go with them.
    Until then, a change to a part shared by both frames is checked in both.
  - Tests: `tests/ui/frame-parity.spec.ts` runs the same checks in both frames (`skill-layout-ui.html?frame=classic|
    destinations`; the preview starts classic when no frame is given; the manual's scenes pass `frame: 'destinations'`,
    and its pages describe that frame — chapter 4 tells how to go back for the four weeks), `destinationLayout.test.ts` (1599 / 1600, 1803 / 1804), `frameChoice.test.ts`,
    `tests/ui/narrow-columns.spec.ts` (windows 1000 / 1200 / 1400 / 1700, both frames: no control of an inbox row or of the
    task card outside its box, no title or row one character a line, no sideways scroll in the middle, ［表で見る］ on one line).
- **Destinations (UX stage 5 M2b).** A feature that has a place on the main screen **declares** it in
  `features/<f>/destinations.ts` (`SKILLS_DESTINATION`, `FILES_DESTINATION`, `TASKS_DESTINATION` + `PRESS_DESTINATION`,
  `SEARCH_DESTINATION`, `INBOX_DESTINATION` + `CONTACT_DESTINATION`, `MEETING_RECORDS_DESTINATION`) with the generic
  `Destination` of `src/shared/frame/destinations.ts`: only what never changes while the app runs — `id`, `title` (a
  function, read when drawn, so a translated name follows the language), `icon`, `kind` (`'list'`: the narrow column
  beside the open tabs; `'wide'`: covers them, which stay mounted;
  `'chat'`: the consultation fills the screen, "とまり's place") and `mount`. A plugin's tab is a `Destination` too,
  built from its manifest in `app/pluginSlots.tsx`. What changes (`render`, badge, dot, visible, `onOpen`, `peek`,
  `className`, `companyWide`: `LeftPanelParts`) is AppShell's; `leftPanel(destination, parts)`
  (`features/workspace/leftPanels.ts`) joins them into a `LeftPanel`. **The frame owns order and placement**:
  `CLASSIC_TABS` (`src/app/frames/classicTabs.ts`: skills, files, tasks, press, search) and `DESTINATION_ORDER`
  (`src/app/frames/destinationOrder.ts`: tomari, inbox, skills, files, tasks, press, contact, meetings, search), both through
  `inFrameOrder` (`frameOrder.ts`: a panel the frame does not place — a plugin's — after, as given). A feature never
  says where it goes or next to what. Guarded by `architecture-boundaries.test.ts` (each with a self-test): a feature
  imports nothing of `src/app/` and of `src/shared/frame/` only `destinations.ts` (nor workspace's frame parts: the
  feature → feature rule); a frame imports values from features only from `features/workspace/`; every
  `features/*/destinations.ts` declares something, no id twice, and every id `CLASSIC_TABS` or `DESTINATION_ORDER`
  places is declared. A new place: declare it in its feature, give its parts in AppShell, place it in the frame(s).
  A feature with a slot (`APP_SHELL_SLOTS`) hands its declaration and its list through the slot, since AppShell
  imports nothing else of it: 受け箱・連絡 (`useInboxSlot` `places`), とまり (`useTomariSlot` `destination`) and **「会議の記録」** (UX stage 5 S3:
  `useMinutesSlots().meetingRecords` — `destination`, `shown`, `list(activeRecordId)`; minutes.md "The meeting records
  destination"), placed after 連絡 and shown in the destination frame only (`visible: frame === 'destinations' &&
  shown`; `tests/ui/meeting-records.spec.ts`).
- **Split-tree layout (built, Phase 4-3; sizes reworked by B1, 2026-11-22).** Pane sizes are a
  tree of row / column splits, the chat pane one leaf: `src/features/workspace/layoutTree.ts`
  (tree, limits, saved shape and **every size rule**), `hooks/useSplitLayout.ts` (per company in
  localStorage `layout:<company id>` = `{ version: 2, trees: { screen: [side null, chat px],
  files: [fileTree px, editor null], middle: [tabs null, bottom px] } }`, written only when the member drags, presses a divider's
  keys, double-clicks it or 「いつもの形に戻す」) and `components/SplitView.tsx` on the in-house
  `ResizeHandle` (`react-resizable-panels` was prototyped and not taken: its collapse model
  differs from ours, it stores percentages, and it released weekly with API breaks across majors).
  The rules, each with its test (`layoutTree.test.ts`, `client/tests/ui/skill-layout-state.spec.ts`):
  the chat keeps the width the member chose and **widening the window grows the middle**; the left
  column (`fileTree`) is 200 px up to **half the window, at most 720 px**; the middle never goes under
  `MIDDLE_MIN` (360 px) while the window has room for every minimum — a smaller window takes the room
  from the chat (min 280) first, then the left column; a drag never moves another pane (`layoutAfterResize`: what is
  saved after a resize is what is drawn, with that pane changed) and stops where the middle would go
  under 360. What is saved is stale input: `parseLayout` checks the shape
  and clamps to the static limits; `fitLayout` fits it to the window every time it is drawn and is
  never written back on its own (a wider window shows the saved sizes again, until the member
  resizes a pane). Version 1 (the side fixed) is
  read as the same look in the window of that start (chat = window − side − 4) and is not
  rewritten until the member changes something; nothing saved, unreadable, another version or
  another tree shape → the first look (left 260, chat 416: today's first look). A divider is
  keyboard-operable (`role="separator"` with `aria-valuenow/min/max`, arrows 16 px, Shift 64, Home /
  End), double-click puts that pane back to its first size, and while dragging the size shows beside
  the pointer (「340px（画面の 27%）」). **Hidden panes**: the left column (⌘B `layout.toggleLeft`; on a Mac never Ctrl+B, a text field's key, the
  title bar's 「画面の形」 buttons, the 24 px strip) and the chat (⌘⇧C, the same buttons, dragging it
  60 px under its minimum) are hidden in `AppShell` state and **not saved** (every pane shows at the
  next start); a left tab asked for while the column is hidden (⌘⇧F, 今日のフォルダ, 「あなたの番」, a folder
  link, a click), even the one already chosen, shows it again (`showLeftTab`). With the column
  hidden the middle shows even under a wide tab (Skill) and keeps its 360 px beside the strip. Today the tree has the screen's look only; the chat no
  longer assumes one panel on screen (refactor 5-7, `chat-ui-and-history.md` 「Several chat
  panes」): a tab is `isShown` in its pane, the voice key and `chat.*` commands go to the pane
  used last, a consultation is open in one pane at most, tabs are remembered per pane. A second
  chat leaf in the tree is what is left.
  **The bottom panel (B2, 2026-11-22)** is the `middle` column split: the middle's tabs over the
  panel, under the middle only (not the left column, not the chat). **While a wide left tab (Skill, a
  plugin's tab) or the not-downloaded prompt covers the middle, the panel spans the whole left side under it** (owner decision (b),
  2026-11-22: the inbox shows from every tab) — the same `middle` split drawn once more around the
  left side; both splits are always drawn and only one shows the panel, so switching tabs remounts
  neither the tab's screen nor the middle, and the panel keeps its height and stays open. Its height
  is 120 px up to where the tabs keep `TABS_MIN_HEIGHT` (160 px) of the measured height (`useSplitLayout`
  `middleRef` on the left side, as tall as the middle; a ResizeObserver; not measured yet → the saved
  height), first height 260; the same divider behaviour (keys, double-click, 「260px（画面の高さの 33%）」).
  Only the height is saved: the panel **starts closed at every start** (owner decision 6) and
  「いつもの形に戻す」 closes it. It shows the inbox (`features/inbox`, I1, below) — AppShell's
  `bottomPanel` prop only lets a preview hand in a sample instead (`components/BottomPanel.tsx`
  `BottomPanelContent`: a name, an optional heading part (the inbox's chips) and one body, no tabs);
  **with nothing to show there is no panel, no title bar button and ⌘J is declined** (never an
  empty frame: records off and no company notices → no inbox). `skill-layout-ui.html?bottom=1` gives
  the preview a sample, `?inbox=1` the real inbox (`skill-layout-state.spec.ts` 「the bottom panel」).
  **The inbox (受け箱, I1, owner design 2026-11-22)**: `features/inbox` — `model.ts` (`inboxView`,
  pure), `hooks/useInboxSlot.tsx` (its slot, `APP_SHELL_SLOTS`: one look for both frames — the classic panel's
  `title` / `heading` / `body`, the destination frame's `places` / `list` / `content` / `closeContent`; one copy of the list
  and the card), `destinations.ts` (受け箱・連絡), `components/InboxList.tsx`,
  `workModel.ts` (pure: the chips, kinds, paging and the rows kept in place, UX 11), `InboxButton.tsx` (the title bar's ［受け箱］, I2: opens and closes this panel like ⌘J),
  `NoticeSettingsDialog.tsx`, and 「連絡」1枚 (`contactModel.ts`, `contactStore.ts`, `contactPress.ts`,
  `hooks/useContacts.ts`, `components/ContactCard.tsx`: a part that knows no frame, `inbox.md` "One contact in the app"); what it shows and its guards are `notifications.md` "The inbox". A tree added later is optional within a version (missing → its first look; `trees.middle`
  arrived in version 2, so an app without it reads the other trees unchanged and keeps working);
  changing the meaning or shape of an existing tree means a new `version` and reading the old one.
  A pane that takes the remaining space (and the left side while the chat is hidden) has
  `min-width` = its limit or 0, never the flex default `auto`: otherwise wide content (many tabs,
  a long source line) stretched it past the window, leaving the document in a sliver at the
  right edge and the show-chat button off screen. Inner flex rows that hold a document need
  `min-w-0` for the same reason (`skill-layout-state.spec.ts` 「⌘⇧C with …」).
- **Extension UI stays isolated.** Extension screens will run in an isolated frame and get only
  the operations they are allowed, never `window.electronAPI`. Keep the data layer split into
  read / write / send-outside operations so permissions can be decided in one place.

- **The title bar** (`src/app/TitleBar.tsx`, owner decision 2026-11-26, 依頼2): ［受け箱］［同期 ▾］｜［左の欄］
  ［AIチャット］｜［?］［あなたの丸 ▾］. The sync ▾ holds 「変更を確認してから同期」 and the tooltip's status lines (last
  automatic sync); the waiting sync keeps its amber mark. あなたの丸 (the name's first letter, else the email's) holds
  name and company / 設定・バックアップ履歴・画面をいつもの形に戻す / 表示・言語 (with the frame switch, "The frame") / ログアウト (last, apart). **Sign-out,
  light / dark and the language are never on the bar itself** (owner). A company without the shared folder shows
  「この PC だけで作業」 instead of sync and no バックアップ履歴. Menus: Enter / Space open (focus on the first item),
  ↑ ↓ move, Esc (focus back) or a press outside closes (`useDismiss`). Test: `tests/ui/skill-layout.spec.ts` 「the
  title bar has no sign-out, theme or language button…」, 「同期の ▾…」, 「a company without the shared folder…」.
- **Commands (built, E1).** A feature that needs another feature's operation, or a shortcut,
  goes through a named command (`runCommand('file.open', { path })`), not a new React context, a
  store field or a window-wide key listener: `commands.md`.

- **A feature's slot (built for minutes, 2026-11-10).** A feature that puts several parts on the
  main screen (banners, a title bar button, rows, the AI runner's inputs) hands them to AppShell
  from one hook in its own folder (`features/minutes/hooks/useMinutesSlots.tsx`); AppShell places
  them and imports nothing else of that feature. What needs a second feature is handed in as a
  callback or composed in an `app/` file (`app/meetingCard.tsx`). `APP_SHELL_SLOTS` in
  `architecture-boundaries.test.ts` lists such features; add one there when you give a feature a slot.

Add a left tab by registering a panel, and a pane by changing the layout tree; ask first before
adding either for an extension (loading extensions is not built yet).
