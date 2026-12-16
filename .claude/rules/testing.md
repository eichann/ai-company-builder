---
paths:
  - "client/tests/ui/**"
  - "client/tests/*-ui.*"
  - "client/tests/perf/**"
  - "client/playwright.config.ts"
  - "client/scripts/check-bundle-size.mjs"
  - "client/tests/*.test.ts"
  - "client/src/**/*.test.ts"
---

# Client tests: node tests, renderer UI tests, performance baselines

Run what you touched; CI runs the suites (Linux, and macOS where a Mac matters). Sync's harness: `sync-testing.md`.
IPC harness: `ipc-and-main-process.md`. Parity tests: `shared-core.md`. Full text:
`docs/architecture/testing.md` (internal).

## What a test is for

A test earns its place when it stops something that would hurt if it happened. Before adding
one, check all four:

1. **It guards something you can name in one phrase** — "sync never loses a member's work", "a
   key value never reaches the renderer". "The function is called" or "it returns this shape"
   describes the code; it guards nothing. The test name says what is protected.
2. **Without it, something can really break.** Remove or invert the guarded code: the test must
   fail. For a guard, say in the PR that you checked this.
3. **It survives a refactor that keeps the behaviour** — no assertions on internal function
   names, call counts or module layout. A test you must edit on every pure move is a cost.
4. **Nothing else already guarantees it** — not the type checker, not another test.

Do not write: tests of one-line pass-throughs that only check arguments are forwarded (e.g. a
`features/<f>/api.ts` function that calls one IPC method); tests that make a fake return X and
assert X comes back; "renders without error" alone; copies of another test. Data-layer ports
are covered by `architecture-boundaries.test.ts` and `ipc-contract.test.ts`; test a port only
when it holds a rule (path limits, filtering, a secret kept out). Every PR that adds tests
names, in its body, what each new test protects.

## Node tests

Node tests run with node:test via tsx. Two places:

- **Renderer tests sit next to their code** (`client/src/**/*.test.ts`, e.g.
  `src/features/doc-review/model.test.ts` beside `model.ts`; `renderer-structure.md`). New
  renderer tests go there; tests under `client/tests/` that cover renderer code move next to it
  when that code moves to `features/`. Run one: `cd client && npx tsx --test src/<path>.test.ts`.
  They are type-checked with the app (`tsconfig.json` includes `src`) and are not bundled
  (nothing imports them).
- **`client/tests/*.test.ts`**: the main process, `client/shared`, whole-tree checks
  (`architecture-boundaries.test.ts`) and renderer tests not yet moved:
  `cd client && npx tsx --test tests/<name>.test.ts`. `sync/`, `sync-harness/`, `ipc-harness/`,
  `ui/`, `perf/` and the preview pages stay under `client/tests/`.

CI runs `tests/*.test.ts` plus every `src/**/*.test.ts` through `.github/scripts/client-tests.mjs`
(it lists them: CI's Node 20 test runner does not expand globs; keep file names free of spaces)
in two halves, and the required check "Client tests (macOS)" is green only when both passed (or
were skipped for a PR that does not touch them):

- **"Client tests 1/2 (Linux)"**: every file not in the script's `MACOS` list (most of them).
- **"Client tests 2/2 (macOS)"**: the `MACOS` list — the files that launch the real Electron app
  (`*-electron.test.ts`) one at a time after the others (side by side their windows take the focus from
  each other: the keyboard / focus checks failed in turns, 2026-11-27) —, then two Swift tests (`audio-level`,
  `input-route`). A file belongs there only when a Linux run would pass without guarding it:
  it spawns through the POSIX wrappers (`exec N>&-` through `/bin/sh`, dash on Ubuntu, fails on
  multi-digit fds), relies on FSEvents (recursive `fs.watch`), or asserts the case- and
  normalization-insensitive volume (`ipc-fs.test.ts`'s darwin branches). Each entry names its
  reason. A new test with a `process.platform === 'darwin'` branch, a real `/bin/sh` child
  through those wrappers, or file-system case/NFD behaviour goes on the list.

## Temporary folders (all packages, harnesses included)

2026-11-28: killed, timed-out and failed tests left ~8,500 `acb-*` folders (50 GB+, real-Electron
Chromium profiles among them) in the system temp folder and the development Mac ran out of disk.

- **Make a test's temp folder with `makeTempDir('acb-<name>-')`** (`shared/testing/temp-dirs.ts`; the
  server reaches it through `server/shared`), never a bare `mkdtemp(Sync)` under `os.tmpdir()`. The
  prefix starts with `acb-` (refused otherwise) and is the test's own (not a production prefix such as
  `acb-operator-`). The folder goes when the process ends — normally, after a failure or an uncaught
  exception, on SIGINT / SIGTERM / SIGHUP — and the first folder of a prefix in a run removes that
  prefix's folders older than six hours (what a SIGKILL left; a run still going is younger, so never
  touched; links are never followed). A folder inside one of these needs nothing more.
- Still remove it as soon as the test is done (`after` / `t.after` / `finally`, or `removeTempDir`;
  vitest: `afterAll`, as `server/tests/setup.ts` does for each file's `DATA_DIR`).
- **A child process that writes in the folder** (a real-Electron harness's profile): register it with
  `stopWithTempDirs(child)` right after `spawn`, and on a timeout kill it and fail only from its
  `close` (never reject first and let the parent remove the folder under a running child).
- A harness's "keep it to look at" switch passes `{ keep: true }` (`SYNC_HARNESS_KEEP`, `IPC_HARNESS_KEEP`).
- **Never `pkill -f <pattern>` without the work folder in the pattern**: on the shared Mac it also kills
  other people's test runs (2026-11-28), which then leave their folders. Stop your own process by its pid,
  or match your worktree's path.
- Test: `client/tests/test-temp-dirs.test.ts` (the sweep's limits; each way a process ends; a writing
  child stopped first; `browser-kept-logins` and `doc-player` run under their own `TMPDIR` leave nothing).

## Renderer UI tests (Playwright)

The preview pages `client/tests/*-ui.html` (+ `.tsx`) render the real React components with the
preload API faked (`tests/ui/fixtures/electron-api.ts`: `installElectronAPI`, typed against
`Window['electronAPI']` from `src/shared/ipc/electron-api.ts`) and, for the chat, a faked chat server.
Playwright drives them in headless Chromium (`client/tests/ui/*.spec.ts`, CI "Renderer UI tests
(Linux)"). They run on Linux in CI and on a Mac locally: press OS-dependent editing keys as
`ControlOrMeta+…` (select all, ⌘End), not `Meta+…`; app shortcuts match ⌘ or Ctrl
(`shared/commands`), so `Meta+Enter` works on both.

```bash
cd client
npx playwright install --only-shell chromium   # once per Playwright version
npx playwright test chat-panel         # one spec (all: ~40 s; builds, serves, runs)
npx tsc -p tests/ui                    # type-check specs + preview pages (CI does)
npx vite -c tests/ui/vite.config.ts    # look at a page: http://localhost:5174/tests/<name>-ui.html
```

- A UI spec pins only what a component split can break: rendering, events, focus, ARIA, what
  stays mounted. Assert through roles and text, not pixels (no snapshots); pure logic stays in
  node tests.
- The chat specs drive replies through `window.__acbChat` (`chat-header-ui.html?turn=manual`),
  the main screen through `window.__acbLayout` (`skill-layout-ui.html`; `?keep=1` reloads without
  clearing storage = an app restart, `?seed=<json>` writes what an earlier app version saved, so
  `skill-layout-state.spec.ts` can check that old saved state still restores). A new preview page
  gets a spec; `smoke.spec.ts` picks it up automatically.
- **The user manual's screenshots** (`manual/README.md`) are shot from the same preview pages:
  scenes as data in `client/tests/manual/scenes.ts`, `pnpm manual:shoot` (its own Playwright
  config, not run in CI) writes `manual/images/*.png`. A preview page change that breaks a scene
  (a renamed control it targets) fails the shoot; re-shoot and commit the PNGs after a visual
  change. `tests/manual-pages.test.ts` checks every picture a manual page shows exists. `tests/manual-ui-names.test.ts`
  checks every ［名前］ the manual cites is still a name in the app's screens (allowlist:
  `manual/ui-names-allowlist.json`, each with a reason). Data in
  a preview page a scene uses stays fictional (no real people or companies). Scenes with
  `guide: 'admin'` write into `manual-admin/images/` instead (the administrator guide's pictures of
  the app; `pnpm manual:shoot -g admin-app`). The guide's admin-console pictures have their own
  shoot (`admin/tests/manual/`, `pnpm manual-admin:shoot`: the production admin build with its API
  answered in the browser from fictional data; `manual-admin/README.md`). `MANUAL_NO_ANNOTATIONS=1` shoots either without
  the red overlay into the gitignored `images-plain/` folders (for a video); scenes with `video: true`
  are video-only (no page shows them) and always go there.
- `playwright test` starts and stops `vite preview` itself (port 4179). `UI_TEST_REUSE=1` reuses
  one you started (rebuild after changes); stop it, and any `vite -c tests/ui/vite.config.ts`,
  when done.

## Performance baselines

`client/tests/perf/*.perf.test.ts` (CI "Performance baselines (macOS)": FSEvents and Mac budgets)
+ `client/scripts/check-bundle-size.mjs` (CI "Renderer bundle size (Linux)"); not part of
`tests/*.test.ts`. They hold earlier wins: one recursive watch
handle for a 15k-file company and a first file-tree view of one ~55 KB read (#151); search of
「の」 over ~6.5k files capped at 500 matches / < 1 MB, folder `git log` (#153); autosave of an
~8 MB history returning at once, summaries < 500 KB, the 564-message conversation rendering only
its latest window (#154); the renderer JS **loaded at start** ≤ 3.52 MiB (below).
- **What is measured: the startup JS** (owner decision 2026-11-30). The module scripts and modulepreload
  links `dist/index.html` names, plus every chunk they import statically, followed through each chunk's own
  static imports (`[perf] bundle.rendererStartupJs`). A chunk reached only through `import()` (`React.lazy`,
  a feature loaded on first use) is **lazy**: it does not count, so lazy-loading a screen lowers the number.
  Each lazy chunk in `dist/assets` has its own ceiling, 300,000 bytes (`LAZY_CHUNK_BUDGET_BYTES`): one that
  big is a new dependency, the owner's decision (`dist/vendor/` below). The total of `dist/assets` is
  printed (`bundle.rendererJs`), not budgeted. The budget was set from next/tomari-stage-2's 3,521,930
  bytes at start (3.38 MiB) and raised to 3.5 MiB on 2026-12-01 (owner approved; new screens should still lazy-load
  by default), then to 3.52 MiB on 2026-12-17 (asked of the owner in PR #1256, the chat UI items 1–7): lazy-load a new screen, or raise the budget in the script with a reason. History of the earlier all-chunk budget (2.2 → … → 3.4 MiB, owner decisions,
  each asked in its pull request): in the script. Self-test: `client/tests/check-bundle-size.test.ts` (a
  fake lazy chunk does not count, a fake static import does, a huge lazy chunk fails, the growth guard).
- **Growth per pull request** (owner decision 2026-11-03; on the startup JS since 2026-11-30): on a pull request
  the job also builds the base (the checkout is the PR merged into its base, so `HEAD^1` is the base
  tip; `git worktree`, install, `vite build`) and `check-bundle-size.mjs --base <dir>` fails when the
  startup JS grows by more than 50 KB (`--max-growth-kb`; the growth of all of `dist/assets` is printed).
  Built in the same job rather than read from
  a committed baseline: one runner and toolchain for both sizes, nothing to keep up to date, no
  conflicts between parallel PRs. Over 50 KB: lazy-load what is new, or split the change; an exception
  is the owner's decision. Locally: build the base into another folder and pass `--base`.
  **Stage pull requests** (owner decision 2026-11-29, #965): a stage branch's pull request into main
  (`next/<topic>-stage-N` of this repository, never a fork's; one merge so the stage reverts as one) is held to the budget alone — the
  growth is still printed — because each pull request it bundles passed the 50 KB guard against the
  stage branch (CI runs on `next/**`). Code lands on a stage branch only through such pull requests
  (and merges of main); a direct commit there would bypass the guard.

- **Files loaded on demand only** (`dist/vendor/`, 2026-11-28; owner decision asked in the pull request that added it):
  mermaid for a reply's diagrams (`chat-ui-and-history.md` "Diagrams in a reply") is one file there, loaded only when a
  diagram is drawn, never at start. `check-bundle-size.mjs` does not add it to the lazy chunks above; it measures each
  such file against its own budget in `ON_DEMAND_VENDOR` (`[perf] bundle.onDemand.<name>`) and fails on any file there
  that is not listed, so the folder is no way around the budget. The in-place document editor (Milkdown, its chunk
  named after `src/features/editor/milkdownSurface.ts`, `files-and-editor.md` "Editing a document in place") is the
  second, 430 KB (2026-11-28, owner decision asked in its pull request).
- Budgets are ~10x a developer Mac (runners vary): they catch order-of-magnitude regressions,
  not drift. Each check prints `[perf] name=value unit (budget …)`; grep the job log for `[perf]`.
- Run one: `cd client && npx tsx --test tests/perf/git-search.perf.test.ts`; bundle:
  `npx vite build && node scripts/check-bundle-size.mjs`.
- The same job runs `scripts/check-preloads.mjs` on the build's `dist-electron`: each preload
  loads as a sandboxed classic script and exposes its bridge (`deployment.md`).
- Small-size behaviour (and the Myers diff timings) stays in the regular tests.
