# CLAUDE.md - AI Company Builder

AI Company Builder (ACB) lets non-engineers share files, folders and AI skills across a company.
Git runs behind the scenes; members press one sync button. The desktop app embeds Claude Code /
Codex as a chat that works in the member's checkout of the company repository.

<!--
Maintainer note (stripped before it reaches Claude's context):
- This file holds only what every session needs. There are no area rule files any more
  (removed 2026-12-17, archived at tag `rules-archive-2026-12-17-final`): behaviour lives in the code,
  rules live in tests.
- The 2026-10-24 restructuring (PR #186) moved the old 1,663-line file; the PR body has the
  section-by-section mapping, and docs/architecture/README.md keeps a copy.
-->

## Project map

```
server/   Hono API + git smart-HTTP server (port 3001). SQLite via better-sqlite3.
  src/routes → services → ports ← adapters, wired in src/composition.ts; lib/ = git, push-check,
  config, auth and storage-free helpers (no SQL except lib/auth.ts)
admin/    Next.js admin console (port 3100), production build in Docker.
client/   Electron desktop app (renderer on Vite, port 5173).
  electron/            main process: main.ts (composition root), features/<domain>/ipc.ts,
                       services/, sync/ (git:sync), agents/ (Claude Code, Codex), guards
  shared/              types + pure helpers used by main, preload and renderer
  connectors/          a site's browser checkers + declaration, handed in by main.ts only
  connector-maps/      a site's map (generalization) + its readers; browser-lines/ its opened lines (data)
  src/                 React renderer: app/, features/<name>/, shared/ (ui, hooks, lib, ipc),
                       stores/
  tests/               node tests (*.test.ts), sync-harness/ + sync/, ui/ (Playwright), perf/
shared/   core/ = the one copy of path, name and permission rules; types/ = API contracts;
          design-tokens/ = the design tokens (tokens.json → CSS + Tailwind bridges) and design lint
data/     SQLite databases and repositories at runtime (gitignored)
```

How behaviour is documented: **the code is the source of truth, and a rule is a test** whose
name states the decision it guards. There are no area rule files; the old ones (removed
2026-12-17) are kept at the git tag `rules-archive-2026-12-17-final` and are not loaded — read one with
`git show rules-archive-2026-12-17-final:.claude/rules/<name>.md` only when stuck, and trust the code
where they disagree. The "why" behind decisions (incidents, rejected alternatives) lives in the
company's ACB開発 folder, not in this repository.

## Vocabulary

- **Company repository** — one bare repo per company on the server (`data/repos/<id>.git`); each
  member's company folder is a clone of it. **Department** — a root folder of it (DB rows add
  display settings only). **Skill** — `.claude/skills/<name>/SKILL.md` (+ rules, references, scripts), shared by sync.
- **Sync** — the app's one button (`git:sync`): commit, `pull --rebase`, push, with automatic
  conflict handling; the server's version wins and the member's is saved to `.backups/`.
- **Private folder** — a folder only some members can read; its own "scope repository", cloned
  inside the company folder for readers, its path reserved in the company repository.
- **Not downloaded** — a folder the member left out (sparse checkout, possibly a partial clone):
  visible in the app, not on disk, and nothing may be written there.
- **Push checker** — the server's pre-receive hook (`server/src/lib/push-check/`); its rejection
  markers (`[WRITE_DENIED]`, `[PROTECTED_CONFIG]`, …) drive the app's automatic recoveries.
- **Roles** — `owner` and `admin` have full access; `member` follows per-folder rules (scopes)
  for read/write. **Exceptions**: an owner-only record (「持ち主だけ」, `personal_owner`) is
  seen by its owner alone, and a members-only record (「この人たちだけ」, `record_viewers`) by the
  members on its list alone — not by owners, admins or managers either unless listed. Any member can also be a **department manager** (`department_managers`), which
  allows managing that department's private folders (only those they are a reader of: the others stay
  invisible to them, owner decision 2026-12-13), AI instruction files and skills. **Skill
  editors** (「Skill を直せる人」, `skill_editors`) may also change skill files, for the whole
  company or one department.

## Commands

```bash
pnpm install                 # Node 20+, pnpm 9+ (pnpm only: the lockfile and overrides are pnpm's)
pnpm dev                     # Electron client
pnpm dev:server              # API on :3001 (or: cd server && pnpm dev)
pnpm dev:admin               # admin on :3100 with hot reload
pnpm typecheck               # all packages (CI runs this on every PR)
pnpm lint                    # all packages; CI lints changed files only

cd client && npx tsx --test tests/<name>.test.ts          # one client test file
cd client && npx tsx --test src/features/<f>/<name>.test.ts  # one renderer test (next to its code)
cd client && npx tsx --test tests/sync/<name>.test.ts     # one sync-harness file
cd client && npx playwright test <spec>                   # one renderer UI spec
cd server && npx vitest run tests/<path>                  # one server test file
cd admin && npx vitest run                                # admin tests (seconds)
model/browser-plan/check     # the browser plan lifecycle model (bash + Node + npm; outside the pnpm workspace)
```

Run the tests for the files you touched, not whole suites. The development machine is shared and
the full client, sync-harness and UI suites take many minutes; CI runs the Linux ones on PRs that
touch their inputs and the macOS ones on main and nightly (see Workflow). If you start a dev server, Vite preview or watcher, stop it when done.

Environment: copy `.env.example` to `.env`; `AUTH_SECRET` (`openssl rand -base64 32`) and
`PUBLIC_URL` are required. `docker compose up -d` runs the full stack (`docs/self-hosting/`).

## Principles that hold everywhere

- **Sync must never lose a member's work.** Members have no terminal and no Git vocabulary, so
  anything sync cannot resolve stops with the local work intact, or asks in plain Japanese.
  Every sync change gets a harness scenario.
- **The server is the authority.** Client checks (chat write guard, file-operation refusals,
  path checks) exist for a good experience; the push checker and API decide. A client check may
  allow when unsure (offline), the server must not.
- **Private folder names never leak** to someone who cannot read the folder (owner decision B):
  not in API answers, error messages, the company repository, commit messages or `.gitignore`.
- **`shared/core` depends on nothing** (no Node built-ins, packages, Electron, React, Hono,
  database or git), so the server, app and admin apply one copy of each rule. A rule change is
  made there.
- **Electron is imported only in the shell layer** (`main.ts`, `preload.ts`,
  `electron-adapter.ts`, `voice-input.ts`, `browser-window.ts`, `doc-view.ts`); features and services get ports injected, so another
  desktop shell can replace it. ESLint enforces this.
- **App modules point one way too** (`client/tests/architecture-boundaries.test.ts`, over the
  whole tree): `client/shared` is pure (imports only itself and `shared/`; `client/shared/commands/` also
  zod); `electron/agents/`
  never imports the shell, `chat-server.ts`, features, services or sync — the host injects what
  an agent needs (`AgentHostConfig`); one agent's implementation (`agents/claude`, `codex*`,
  `anthropic-api`) is reached through `agents/registry.ts` (exceptions: `main.ts`, that agent's
  `handoff/` module); agent ids are compared only inside the agent modules (the per-agent UI
  and a few named legacy spots are listed exceptions, each with its reason); a main-process
  feature (`electron/features/<a>`) imports another feature's code only through the files listed
  in `MAIN_FEATURE_IMPORT_EXCEPTIONS` with their reason (type-only imports are free: that is how
  injection is typed), like the renderer's `FEATURE_IMPORT_EXCEPTIONS`. **No new folder-level
  import cycle** in the app, the server (`layering.test.ts`) or the admin
  (`admin/tests/folder-cycles.test.ts`): the cycles of 2026-11-09 are listed in
  `KNOWN_FOLDER_CYCLES` with their reason and how to untangle them, and the list only shrinks
  (a listed cycle that disappears fails until removed); between files there is none in the app
  or the server, and none may appear. New code goes where its layer is; widen
  an exception only with a reason the owner would accept.
- **The core names no connected service** (owner decision D13): no `hubspot`, `lstep`… in
  `server/src/services|routes|ports`, `shared/core` or the app. A service's way of speaking goes in
  its declaration or one adapter behind a port, members read its display name, features ask a
  capability (`no-service-names.test.ts`, server and client).
- **Browser automation has three layers, and a change says which one it is in** (owner decisions 2026-12-23,
  2026-12-27). **Top**: what a piece of work may change and what counts as done — said by the company's
  checked procedure or a site's declaration, never by the core. **Middle**: reading a page, moving, filling —
  the AI's judgment; no rule here about a value's form, a table's shape or a site's words. **Bottom**: what is
  really sent is compared by the app with what the person approved; allowed sites only, logins never shown to
  the AI, nothing sent twice, it can be stopped. Which goes where: what a machine can decide is code, what needs
  judgment is the AI's, and what could do real harm is checked once by a person afterwards.
- **Agents and models come from the registry** (`client/shared/agents/registry.ts`, factories
  in `client/electron/agents/registry.ts`): callers ask `capabilities` instead of branching on an
  agent id, and every model id lives there (a test fails on a literal elsewhere), so adding a
  vendor or a model generation touches a handful of files.
- **Security guards are tested; keep them.** Each guard has a test that fails without it. If a
  guard seems to be in the way, raise it with the owner rather than
  weakening it — each one exists because of an observed failure.
- **A test must guard something** (all packages): it protects a behaviour you can name, fails
  when that code is removed, survives a behaviour-preserving refactor, and is not already
  guaranteed by types or another test. No tests of pass-throughs or of fakes returning what they
  were given.
- **Server layers point one way**: routes (HTTP) → services (rules) → ports ← adapters; only
  `src/composition.ts` imports adapters (`tests/unit/layering.test.ts`; `db/index.ts` only the
  three its startup migrations run, listed); no new cycle between `src/` folders, none between
  files.
- **Server request handlers stay async.** No `execFileSync` / `spawnSync` in `server/src`
  (`tests/security/no-exec-sync.test.ts`): one synchronous git call froze every company's
  requests for 42 s.
- **Wire formats are contracts.** Push rejection markers (`[WRITE_DENIED]`, …), their line
  shapes, and the IPC contract are parsed by released apps; change them only together with a
  compatible client path.

## How to design a change (owner's checklist)

Abstraction, loose coupling and dependency direction are the means, not the goal: the goal is code
that is correct, easy to follow and easy to change. Before and while writing code, answer these
(and put the answers to 1, 6 and 7 in the PR body):

1. **Invariants first.** Write down what must always hold, and what guards each: a type that cannot
   represent the bad state, a DB constraint or transaction, one check at the entry point (trusted
   inside), or state changes kept in one place plus a test.
2. **Cohesion with coupling.** What changes for the same reason lives together; a rule exists in
   one place (`shared/core` is the model). Hide internal decisions behind a small set of operations.
3. **Abstraction is a bet.** Abstract only what is needed now and repeats (about three times, for
   the same reason to change), and only if it leaves the reader fewer decisions. A wrong
   abstraction costs more than duplication; duplicated *rules* (knowledge) are the duplication to remove.
4. **Dependencies point from what changes often to what changes rarely**, and a test or lint
   enforces it. An interface whose callers must know the other side's internals or call order is
   still a strong dependency; check runtime calls and data flow too.
5. **Do not over-split.** Following one behaviour should not mean hopping through many files.
6. **Spend design effort on what cannot be undone**: data already stored (DB shape), contracts
   released apps read (IPC, wire formats, push markers), deleting or sending, permission
   boundaries. Internal function splits and names are cheap — write, then fix.
   A change of an interface's promise (`INTERFACES`) says in the PR which companies' types it breaks
   (`server/src/cli/interface-usage.ts`).
7. **Failure, time and concurrency.** What happens if it stops halfway, runs twice, runs at the same
   time as another, reads stale data, or the clock is off? Keep mutable state small, one owner per
   state, "done" records against doing it twice, and stop visibly rather than continue silently.
8. **Verify fast.** Tests protect visible behaviour and business rules, not internal
   call shapes; code that is hard to test signals mixed responsibilities or hidden dependencies.
   Logs and measurements are part of the design.
9. **Names are design**: use the business words members and the owner use.
10. **Security is a boundary decision**: decide where trust ends; the server decides, client checks
    are for experience. Constraints (performance, security, operations) can change the right answer.

## Conventions

- TypeScript everywhere. User-facing text is Japanese, written for non-engineers (no Git terms);
  code, comments, identifiers and commit messages are English ("Writing for members" below).
- UI styling uses the design tokens' semantic names (`bg-surface-raised`, `text-text-muted`,
  `text-body`, `rounded-control`, …); no new raw colours, arbitrary values or off-scale steps — the
  design lint's baseline only shrinks.
- Department folder names may contain Japanese; skill folder/file names are ASCII
  `^[a-z0-9][a-z0-9_-]*$`. Both rules live in `shared/core/names.ts`.
- Paths are compared as NFC with only A–Z case-folded (`pathKey` in `shared/core/paths.ts`),
  matching what the push checker does bytewise; use the core helpers rather than ad-hoc
  `toLowerCase()`. Where a spelling would land on a Mac is `diskKey`; a protected name is tested
  with `lookalikeKey`.
- Log through the existing tagged loggers (`log.warn('Git sync: …')`, `[chat-server] …`), not
  bare `console.log`. In the app's sync/, agents/ and features/ the sentence is a literal and what changes
  goes in log-safe fields (`{ scope: logId(id), error: logErrorKind(e) }`, `client/electron/app-log.ts`). Never log session tokens, file contents, the AI-generated commit message, a
  prompt suggestion's text, or (on the server) the paths a member sends to `paths/check`.
- Prefer dependency injection over module state (sync's `SyncDeps`, the features' ports): it is
  what lets the sync harness and IPC harness run the real code under plain Node.

## Writing for members (the app's and the admin console's words)

Members are not engineers. What they read on screen — labels, buttons, errors, notices, the AI's tool rows — is
plain everyday Japanese (です・ます, short), written for someone who has never heard of Git, a type or a token.
Checks that already enforce part of this: `client/tests/sync-notice-text.test.ts` (no Git words in sync's texts),
`client/tests/thing-words.test.ts` (no machine name or raw state on a member's screen), `no-service-names.test.ts`,
`browser-core-words.test.ts`, the cards' "no jargon" UI specs and `manual-ui-names.test.ts`; follow the rest by hand.

- **One name per thing, the same on every screen**: take it from `client/shared/thing-words.ts` (やること, 来た連絡,
  決めたこと, 承認のお願い…) rather than writing a new one. A company's own type or a connected service is called by
  its own label, never its id.
- **Words to avoid**, and what to say instead:
  - Git: コミット・プッシュ・ブランチ・競合・リポジトリ・ローカル → 「同期」「会社のフォルダ」「バックアップ履歴」.
  - Machinery: a tool id, a type or state code, ハッシュ, OAuth, トークン, a version or an id on screen → what it is
    for the member (「AI に頼む許可」, 「決めたことを残しました」).
  - Concepts: 型・プラグイン・オントロジー・スコープ・権限・公開 → what someone can do (「N人が見られます」,
    「Skill を直せる人」).
  - Everyday picks: 「PC」 not 「デバイス」; 「探す」 not 「検索」; 「準備ができました」 not 「セットアップ」.
- **Buttons say what happens when pressed**, as a short verb phrase: ［ブラウザで開く］ ［AI に直してもらう］
  ［続きから再生］ ［もう一度］. Cancel is ［やめる］. In code comments, specs and the manual, write a button as ［名前］.
  A button that sends is the card's one blue main button; red is only for deleting what cannot be taken back, behind
  `ConfirmDialog` (focus on ［やめる］).
- **An error or refusal says what happened and what the member can do next**, in one or two sentences — never a
  code, a stack, an HTTP status or blame. Temporary: 「Google が混み合っています。少し待ってからもう一度…」.
  Someone else's to fix: say who (「管理者に相談してください」). Never a private folder's name.
- **Say only what is true**: nothing is 「送りました」「完了」 before it is confirmed; no promise the app cannot keep
  (「必ず」「毎回」); no 「今日」 in a text that may be read later; when something was left out, say so
  (「読み込まずに表示しています（見た目が少し違うことがあります）」).
- **Notices say what happened** (past tense: 「ファイルが変わったので、表示を新しくしました」) and are gone once
  read; a list row says **what to do next**, not a state word (「確かめて送る」 not 「確認待ち」). Waiting, empty and
  failed states get the calm one-liners in `thing-words.ts` (`CALM`); never 「すぐ」「急ぎ」 — say why it waits.
- **The AI's tool rows**: 「…しています」 while running, 「…しました」 when done, 「N 件…しました」 for many
  (`client/shared/tool-display.ts`), never the tool's id, not even in brackets.

## Workflow

- Branch from the latest `origin/main`; one topic per PR. Commit subjects follow the history's
  style: `type(scope): summary` (`fix(client): …`, `refactor(shared): …`, `ci: …`).
- Open the PR as a **draft** (CI does not run on drafts), push every fix, then mark it ready for
  review: that runs CI once. Then wait for **all** CI checks (`gh pr checks <n>`; make sure checks exist before
  reading them as green). The owner merges; don't merge, use admin overrides or enable auto-merge.
- PR body: first a short Japanese 「概要（オーナー向け）」 (what changes for people, what does not,
  how today's users are kept safe), then English details, then "Decisions for the owner" listing
  each choice made on the safe side.
- A change to permissions, visibility, keys, sync, or anything that could leak a name or record
  gets an **independent review** before the owner is asked to merge: a separate reviewer
  (another agent or `/code-review`) reads the diff without the author's conclusions, looking for
  leaks and removed or weakened guards.
- After a PR is merged, remove its worktree (`git worktree remove <path>`); each is ~2 GB.
- CI (`.github/workflows/ci.yml`, owner decision 2026-12-23): on a ready (non-draft) PR, typecheck
  and changed-file lint always run, and the Linux jobs (server, client 1/2, admin, plugin kit,
  models, the renderer UI tests and preload check for screen changes) only when their inputs change
  (`.github/scripts/changed-areas.sh`). **No macOS job runs on a PR**, except the sync harness when
  the PR touches what sync loads or how a member's files are written (area `sync`: `client/electron/sync/`,
  the sync tests, the shared files they read, file operations, backups, the app's git runner,
  dependencies). The renderer bundle's size budget runs on main only; `docker-images.yml` runs on a
  PR only when it changes the server, the admin console, the Docker files or the lockfile.
  Required for merge: Typecheck, Lint (changed files), Merge gate (Linux) — the gate fails when
  Changed paths fails or when any job its area asked for did not pass. A push to main, the
  nightly run and a manual run execute every Linux job in `ci.yml` (each push to main starts at
  once, in a concurrency group of its own) and every macOS job in `ci-mac.yml` ("CI (macOS)", its
  own queue so main's Linux checks never wait for the Mac; a running Mac run is never cancelled, a
  newer push replaces the one waiting). The sync harness is `sync-harness.yml`, called by both
  (light soak on a PR, full on main). A server deploy needs `ci.yml` green on that commit; an app
  release also needs `ci-mac.yml`'s "Mac gate (macOS)" green on it (a red macOS job on main is
  fixed first). macOS jobs can run on a self-hosted Mac (`MAC_RUNNER`; see `ci-mac.yml`).
- `docs/` holds internal notes and stays uncommitted: this is a public (AGPL) repository, and
  `.git/info/exclude` ignores `/docs/*` except the published `docs/self-hosting/` and
  `docs/images/` (add no other tracked file there). Durable
  knowledge goes into tests and code (the "why" into the company's ACB開発 folder), not into new
  tracked docs.
- Use the commit / PR attribution lines the harness provides; this file adds none of its own.
- `.claude/settings.json` runs `.claude/hooks/check-edited-file.sh` after every Edit / Write:
  ESLint on that file and, for app code, the boundary test (a few seconds). When it reports a
  problem, fix the code rather than the check.
- Code comments that cite an old `.claude/rules/*.md` file point into the archive tag; don't
  add new such references. A behaviour change updates the tests that name the decision.

Before calling a change done: run the tests of the files you touched, check that each new guard
is caught by a test (remove or invert it and a test fails),
typecheck the packages you touched (`pnpm --filter <client|server|admin|shared> typecheck`), and make sure anything you
started (dev servers, Vite preview, watchers, temp harness worlds) is stopped.
