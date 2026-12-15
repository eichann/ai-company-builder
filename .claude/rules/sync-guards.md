---
paths:
  - "client/electron/sync/**"
  - "client/electron/protected-config.ts"
  - "client/electron/services/app-git.ts"
  - "client/electron/features/sync/**"
  - "client/electron/features/company-setup/**"
  - "client/electron/features/download-choices/**"
  - "client/scripts/universal-git.mjs"
  - "client/tests/sync/**"
  - "client/tests/sync-harness/**"
  - "client/tests/sync-*.test.ts"
  - "client/tests/client-identity.test.ts"
---

# Sync guards (client git)

Each guard below was added after a member lost work, or could not sync for weeks, in a specific
observed way. Keep them; each names the test that fails without it. If one seems to block a
change, describe the conflict to the owner instead of removing it. Server-side push guards are
in `push-check.md`, private-folder guards in `private-folders-client.md`, renderer-path guards in
`ipc-and-main-process.md`. Incident details: `docs/architecture/sync.md` (internal).

## Git configuration (`sync/git-factory.ts`, used by every app git via `services/app-git.ts`)

Test for the first group: `client/tests/client-identity.test.ts` ("createGit passes …") checks
what git actually sees through the app's `createGit`.

- `GIT_EDITOR=true`, `GIT_SEQUENCE_EDITOR=true` on every invocation — `rebase --continue`
  otherwise opens `vi` with no TTY in a GUI app and blocks forever (one member's sync froze for
  ~2 months). Git runs editors through its own `sh`, so `true` also works on Windows. Test:
  "sync never opens an editor when continuing a rebase…" in `client-identity.test.ts` (every
  editor variable and `core.editor` point at an editor that records itself and fails, so the
  test does not depend on the environment it runs in).
- Watchdog `timeout: { block: 5 * 60 * 1000 }` — kills a git process that prints nothing for
  5 minutes. Long transfers survive because fetch / pull / push all pass `--progress`; keep that
  flag on any new network command.
- `http.postBuffer=524288000` — old system git (Apple Git 2.39 via the fallback) has a broken
  chunked HTTP push; buffering keeps git off chunked transfer whichever binary resolved.
- `merge.stat=false` — a fast-forward diffstat reads every changed blob, which in a partial
  clone silently downloads teammates' departments the member did not pick.
- `credential.helper` cleared; the bundled Git Credential Manager is never run.
- What the repository's own `.git/config` could make the app's git run is pinned on the command
  line (audit #5, 2026-12-05): `core.fsmonitor=false`, `commit.gpgSign=false`, `tag.gpgSign=false`,
  and only the https / http / file transports (`protocol.allow=never` + those three `always`: a planted
  ssh `pushurl` with `core.sshCommand`, `git://` or `ext::` never runs; sync moves an old ssh origin to
  https before it fetches) (`-c` outranks every config file). The AI works in the company folder
  while this git runs outside its sandbox with the sync pass; the AI may not write inside a `.git`
  at all (`chat-write-guard.md` "Git's own folder"), and these keys hold if a line got there anyway.
  simple-git allows these two kinds only by its `allowUnsafeFsMonitor` / `allowUnsafeProtocolOverride`
  switches (it cannot allow a value alone), so a caller's own `-c core.fsmonitor=…` would pass too: no
  file under `client/electron` but the factory names either key (`git-factory-env.test.ts`). Not
  pinnable generically (their names are free, or sync needs them): `filter.<x>.*`,
  `diff.<x>.command|textconv`, `merge.<x>.driver`, `include.path` / `includeIf`, `url.<x>.insteadOf`,
  `http.proxy` / `http.sslVerify`, `remote.origin.url`, a local-path push URL whose repository has
  hooks — those rest on the write refusal (and, for the AI's shell under enforce, Claude Code's own
  `.git/config` protection). `ambientEnv` keeps the member's
  environment minus `GIT_*` / editors / pagers on purpose: proxies, certificates and Windows' own
  variables must reach git, and it is the member's own environment, not the AI's. Test:
  「a line planted in the repository's own .git/config runs nothing…」 in
  `client/tests/git-factory-env.test.ts` (mutation-checked per key).
- **The GIT_ASKPASS helper** (prints `$GIT_TOKEN`, the session's sync pass — on POSIX only for this computer's server, below; git runs it outside
  the agent's sandbox) is the app's alone (audit B-M8): `<userData>/git/askpass/git-askpass.sh`
  (`.bat` on Windows) — never the shared temp folder, where it used to be written once and reused
  as found —, folder and file 0700, and `ensureAskPass` (`services/app-git.ts`) checks it before
  **every** git the app builds: a regular file (no symlink), owned by the app's user, no group /
  other write bit, exactly the app's content; anything else is replaced (written beside it, then
  renamed over it). The agent's sandbox neither reads nor writes userData (`agent-sandbox.md`);
  the check covers the sandbox being off. Test: `client/tests/app-git-askpass.test.ts`
  (mutation-checked).
- **The token goes only to this computer's server** (12/5 audit High #3, residual ①: a folder cloned
  from a server the app was pointed at earlier). `services/app-git.ts` gives `GIT_TOKEN` only when the
  repository's origin is on the configured server — asked of git itself without the token
  (`git remote get-url --all origin` and `--push`, `LC_ALL=C`: every config file, include and
  `insteadOf` / `pushInsteadOf` applied; answer reused 5 s per folder × server), classified by
  `sync/remote.ts` `originVerdict` (same scheme, host and port; `localhost` / `127.0.0.1` / `[::1]` are
  one; an old ssh address of the server's host counts, sync moves it to https first) — or when there
  is no repository or no origin (a clone or `ls-remote` given an address: first setup takes one only on
  this server or a local path, `explicitRemoteAllowed`; private folders' `cloneUrlAllowed` ties them to
  the company's origin). **The helper itself answers only for this server** (POSIX
  `git-askpass.sh`: git's prompt names the address it authenticates to, `Username for '<origin>': ` /
  `Password for '<scheme>://<user>@<host>': `, matched against `GIT_TOKEN_SERVERS` = `tokenServers(server)`;
  anything else exits 1), so an address given on the command line, a rewrite from any config file, a
  per-URL `http.<url>.followRedirects` or a stale answer of the 5 s cache still sends nothing elsewhere.
  Git also follows no redirect by default (`http.followRedirects=false`, `git-factory.ts`). Windows'
  `git-askpass.bat` still prints the pass unconditionally (known gap: batch cannot match the prompt
  safely; there only the origin check, the redirect setting and `explicitRemoteAllowed` hold). A folder
  without its own `.git` is `no-origin` (git is not asked about a repository around it). Sync (`git:sync`, `git:autoSync`
  receive, `applyPrivateFolderChoices`) refuses a folder of another server before anything else,
  `errorType: 'other_server'`, 「このフォルダは別のサーバーの会社のものです。今のサーバーでは同期できません。」
  (`SyncDeps.ofOtherServer`; the sync harness passes none). Opening and setting up a company folder ask
  the same rule first (`appGit.originVerdict`): `fs:openCompanyFolder` (`features/fs/company-roots.ts`
  `onOtherServer`) and `git:inspectCompanyFolder` / `git:setupCompanyRemote` (company-setup's
  `companyFolderDecision`, `isCloneOf`) refuse a clone on another server with the same sentence — the
  company path alone (`sameCompanyRemote`) would accept the same company id on the server the app used
  before and re-point it here (owner decision with #1209: a server that moved address means its members
  set the folder up again). Tests: `client/tests/git-token-server.test.ts`
  (real HTTP servers: another origin, a rewrite and a redirect never get the token; git's odd config
  spellings), `ipc-server-address.test.ts` (sync refused, nothing fetched) — mutation-checked.
- The member's own hooks and templates never run: `core.hooksPath` and `GIT_TEMPLATE_DIR` point
  at app-owned empty directories (`<userData>/git/{hooks,templates}`, `appGitDirs`), for bundled
  and system git alike. A global git-secrets template once made a partial-clone commit hang
  10+ minutes. They are real directories (`/dev/null` is not a path on Windows), so hooks the app
  needs later can be installed there deliberately. Test: `client/tests/sync/user-hooks.test.ts`.
- simple-git 4 refuses config/env values that can run code. The factory allows only the ones it
  sets itself from app-owned values (`unsafe`: hooks path, editors, askpass, credential helper,
  template dir, custom binary; `allowEnvironment`: the keys of the env it built) and drops the
  member's ambient `GIT_*` / `EDITOR` / `PAGER` (`ambientEnv`), so a member's `GIT_SSH_COMMAND`
  cannot break or steer sync; a caller-supplied code-running option stays refused. Import is
  the named `simpleGit` (no default export). Test: `client/tests/git-factory-env.test.ts`.
- Every app git goes through this factory (`createGit` in `services/app-git.ts`); the only
  other spawn is the `--version` probe. Add new git calls through it.
- The mac app's bundled git is universal (arm64 + x86_64): electron-builder's `beforePack`
  (`client/scripts/universal-git.mjs`) merges both pinned dugite-native archives with `lipo`
  (sha256 verified; non-Mach-O files must be byte-identical; GCM left out), because dugite only
  downloads the build machine's arch and Intel Macs fell back to Apple Git 2.39. CI job
  "Universal bundled git (macOS)". The system-git fallback stays as a logged last resort.

## Repository state and concurrency

- `syncLocks` registers a run **before** awaiting the previous one, so two queued clicks cannot
  wake together. Scenario: "concurrent sync clicks are serialized…".
- Rebase detection uses the `rebase-merge` / `rebase-apply` directories, not `REBASE_HEAD`
  (a ref that lingers after a finished rebase). Scenario: "stale rebase and stale merge…".
- A sync that stopped half-way (the app quit or crashed, git was killed) leaves conflict markers
  people then edit, even commit on, and the clean-up discards that. `recoverInterruptedState`
  (`sync/interrupted.ts`, also for read-only private folders) first leaves a live operation alone:
  `otherGitRunning` or a git in the folder (an orphan after a quit can still finish) stops with
  `locked` and `REPOSITORY_BUSY_MESSAGE`. Otherwise it pins HEAD and the branch under
  `refs/acb-recovery/<folder>/` and copies everything the clean-up can take to a **new**
  `<ts>_before_recovery/` per try (`planCopies`): tracked and conflicted files that differ; versions
  only git holds (staged, then changed or removed on disk: `<file>.staged-version`; commits made
  during the stop, found with `rev-list --cherry-pick` so replayed picks and teammates' changes are
  not copied: `<file>.committed-version` when the name is taken); and whatever sits at a path of a
  version it returns to and git does not track, ignored files included, as a file, as a whole
  folder where that version has a file, or as a file where it has a folder. Any other untracked
  file stays on disk untouched, so copying it would only fill the disk. A copy never replaces an
  earlier one (`COPYFILE_EXCL`, `wx`): an abort or reset that fails can leave files half rewritten,
  and reusing the folder once replaced the member's text with reset output. Only file contents are
  copied from git (`cat-file -t`; at a version the path can be a folder). A plan can hold a file and
  a folder of one name (`doc` and `doc/new.md`, ordinary work where a file became a folder): the one
  that does not fit goes under `_same-name-<n>/` (`placeCopy`) instead of stopping sync for good. A failed copy aborts
  nothing, leaves no half folder and names the file (`recoveryBackupFailedMessage`; the disk only
  for ENOSPC / EDQUOT); a state git cannot read stops (`RECOVERY_UNREADABLE_MESSAGE`), it never
  means "nothing at risk"; a path whose folder became a file (ENOTDIR) is simply gone. A folder with
  its own `.git` where that version has a file stops before anything happens
  (`nestedRepoInTheWayMessage`, the way out is in the sentence): the reset would wipe it, `.git`
  included. Members cannot repair a repository, so once the copy exists the clean-up gets through:
  git refuses `--abort` when a staged file was edited (`Entry not uptodate`) or its state is
  unreadable, and `forceCleanUp` then goes back to the branch with `reset --hard` and removes the
  state. If even that fails sync stops (`RECOVERY_FAILED_MESSAGE`, never commits on top).
  `.git/acb-recovery-pending.json` lists the copies not yet reported: it is for telling only (the
  next run, also one that finds the state gone, reports them with the first folder, which holds what
  the member really had, and says how many folders there are); nothing is ever copied by it. A
  `refs/acb-recovery/<folder>/` ref goes when its folder does (`pruneRecoveryRefs`, each repository's
  own run).
- Closing or quitting during a sync asks first and defaults to waiting (`services/close-guard.ts`,
  `ipc-and-main-process.md`): a sync cut off half-way is what the guard above cleans up. While it
  waits no automatic run starts (`whenIdle` holds them, `resumeAutomaticRuns` when the member stays),
  so timers cannot extend the wait; the renderer saves again before the window goes.
- Leftover locks stopped every sync and the automatic receive for good. Holding the repository's
  sync lock, `clearStaleLocks` removes `index.lock`, `HEAD.lock`, `ORIG_HEAD.lock`,
  `refs/heads/main.lock` and `refs/remotes/origin/main.lock` when all of them are older than `INDEX_LOCK_STALE_MS` (6 min: past the
  5-min watchdog, so a silent app git is dead by then) and nothing may be using them:
  `SyncDeps.otherGitRunning` (download choices, private-folder setup, an AI turn:
  `gitMayBeRunningElsewhere`, a manual sync does not wait for the AI; `applyPrivateFolderChoices`
  runs inside the download-choice change, so that mark does not count there, `ownActivity`) and a git process with its cwd
  in the folder (`sync/live-git.ts`, lsof: a timeout or error is "unknown" and keeps the lock; only a
  computer without lsof, and Windows, cannot be asked; a git in a nested repository works on that one
  and does not count; a git started with GIT_DIR from elsewhere or a folder name lsof escapes is not
  seen). A git that never ends has no way out but the sentence: it tells the member to restart the
  computer after a while, then to contact an administrator. The age is measured against a file
  just touched in `.git`, so both times come from one clock (sleep, a network drive's skew). A lock
  that may be live stays: `locked` and `REPOSITORY_BUSY_MESSAGE` (receive: held back). Any failure
  about a lock mid-run ends in a sentence too (`lockFailureMessage`; `cannot lock ref` / `could not
  lock config file` do not say "wait"). Scenarios: "a leftover index.lock" in `interrupted.test.ts`.
- Conflict resolution is a loop: a rebase pauses on every conflicting pick; the old single
  round fell back to `rebase --skip` and dropped commits. Scenario: "several conflicting picks
  in one rebase are all resolved, no commit is dropped".
- `rebase --skip` only for a genuinely empty pick; otherwise abort and report. Scenario: "a pick
  left empty by taking the server version is skipped, later picks survive".
- Conflicts are classified by stage-2 presence before anything is resolved (`classifyConflicts`,
  `sync/conflicts.ts`): `checkout --ours` fails atomically on a modify/delete (`DU`) entry, which
  once left a pilot member permanently unable to sync. Scenario: "modify/delete conflict (DU)…".
- A conflict copy that cannot be written stops the sync with the rebase undone; it once read as
  "nothing to save", and the server's version replaced the member's without a copy. Scenarios: "a
  conflict backup that fails" in `interrupted.test.ts`.
- Binary-safe backups via `cat-file` into a Buffer, with the `:3:` and earlier-version fallbacks
  (`sync.md`). Scenarios: "binary conflict…", "a conflicted edit is backed up even when a later
  unpushed commit renamed the file", "an earlier conflicted version is backed up…".

- Automatic sync never acts for the member (`sync.md` "Automatic sync"). 「受け取る」 is a
  fast-forward only and is held back — nothing changed — when any path the server changed is
  changed locally, a path the server adds exists on disk (git overwrites ignored files, e.g. a
  private clone or a file the member keeps ignored, silently), there are unpushed commits or a
  git operation is in progress. 「送る」 cancels every question (`askLaterDialog`, `canAsk` true so
  deletions are never synced unasked) and stops with `needs_member`. Every automatic run waits
  while the editor has unsaved edits, an AI turn runs, a sync / download-choice change /
  private-folder creation runs, or the last sync needs the member. Scenarios in
  `client/tests/sync/auto-sync.test.ts`: "…never overwrites a file the member keeps ignored…",
  "a run that must wait changes nothing…", "自動で送る never answers a question…" (each fails
  with its guard removed); "…holds back when the member edited a file…" and "…commits the server
  does not have yet" are also covered by `merge --ff-only`'s own refusal (two lines on purpose).

## Shared files

- Nested repositories: ask **before** any mutation; cancelling changes nothing (the
  pre-consent version untracked a whole folder: a "653 files deleted" warning). Owner decision
  2026-10-24: the default, for a new repository and for a shared folder with a stray `.git`, is
  "don't share" — **this computer only**, a managed block of `.git/info/exclude` (NFC + NFD,
  `sync/nested-repos.ts` on `sync/local-excludes.ts`, which the private-folder block shares
  without either clobbering the other), never the shared `.gitignore`. A line there applied
  one member's choice to every teammate (a teammate's folder at that path stopped syncing),
  showed the name to everyone, and the old default for a shared folder (remove the `.git`,
  share everything) could upload someone's clone, secrets included. Removing the `.git` and
  sharing stays as a non-default button; the old "exclude for everyone" option is gone; the
  no-window path also excludes locally. Only gitlinks are untracked: teammates' files at the
  same path stay shared, and before the pull this computer's differing (ignored) files there
  are copied to `.backups/<ts>_nested_repo/` — git would overwrite them silently. A local
  exclusion is dropped when its folder is gone (not when only its `.git` is). Dialogs end
  with 「会社として共有したい場合は、管理者に相談してください。」.
  A nested repository inside a folder a **shared rule** ignores is not asked about and that
  folder is not walked (2026-11-22: a clone under `.personal/` stopped 自動で送る at the question,
  and every sync walked the ignored tree). `git check-ignore -v` decides, level by level (never a
  re-implementation; negations honoured), and only when the deciding line is in a `.gitignore`
  the repository tracks: teammates have that rule too, so nobody shares files over the clone.
  A folder ignored only here (`.git/info/exclude`, global excludes, an untracked `.gitignore`) is
  still asked about — a teammate may share that path, and without the exclusion the pull would
  overwrite the clone's ignored files with no `_nested_repo` backup (Codex review). The skipped
  folders still go through the pre-pull backup (step 9.5, `onIgnored`): the tracked rule may be
  newer here than on the server (a teammate shared files there before it arrived); the backup
  asks git once per batch of 200 folders, not per folder (`--literal-pathspecs`, so a folder
  named `:(glob)x` cannot fail its batch), counts a folder inside another guarded one once, and
  a listing that fails stops sync before the pull (no origin/main yet: nothing to back up). Paths go to check-ignore as `./<path>` (a folder named `:foo` is not
  pathspec magic) and the deciding source is matched against the `.gitignore` files above the
  path, never guessed from colons. A folder
  holding a tracked file is never ignored for check-ignore (no `--no-index`), so a stray `.git`
  in a shared folder is still asked about; the member's own exclusions (local block, legacy
  lines) are still reported for the backup and gitlink steps; git failing means nothing counts
  as ignored (asks, as before). The stop
  messages name the folder and the way out in plain words (`externalNestedRepoStopMessage`,
  `sharedNestedRepoStopMessage`, starting 「同期を中止しました」). Scenarios: "a nested repository
  inside an ignored folder → …", "…ignored only on this computer is still asked about…", "an ignore
  line newer here than on the server…", "…but holding shared files → still asked…"; unit
  `client/tests/nested-repos.test.ts` (ignored tree not read, tracked files, negation + NFD,
  local-only ignores, own exclusions, git failing).
- Legacy: `/<path>/` lines older apps wrote into the shared `.gitignore` (under "# Auto-ignored:
  nested Git repositories") are **never removed automatically** — that would start sharing
  those folders for everyone — and still count as "already excluded". An owner can delete such
  a line by hand once nobody needs it (each member's next sync then asks again and keeps the
  repository local). Scenarios: "nested repo inside a shared folder → …", "new nested repo …",
  "a folder one member keeps local still syncs for a teammate…", "a nested-repo line an older
  app wrote…", "no window…", "deleting the nested repository…"; partial-clone "…stays excluded
  across settings changes and reopening"; findings "concurrent nested-repo exclusions converge…".
- Ignore lines the app writes for one member — large files (step 4) and a skill kept private
  while it is written (`skills:makePrivate`) — go to managed blocks of that member's
  `.git/info/exclude` (`sync/local-ignores.ts`), never the shared `.gitignore`: a line there
  stopped a teammate's file at the same path from syncing, and kept the shared `.gitignore`
  something every member's app writes. Lines older apps wrote there (`# Auto-ignored: Large
  files (>100MB)` sections, `<folder>/.claude/skills/<name>/`) move at the member's own sync,
  before anything is staged, only when they are this member's: the file is here and over the
  limit / the skill folder is here and neither tracked nor on `origin/main`. Local line first,
  then the shared one goes, so nothing stops being ignored. A teammate with a file at the same
  path still has the line when their sync starts (the move runs before their pull) and keeps
  their own copy. Two removals of neighbouring lines meet in the union merge, which can bring a
  line back; its member moves it again right after the pull (after step 11.5), so the file converges.
  A large file kept here whose path a teammate now shares is copied to
  `.backups/<ts>_large_file/` before the pull (as for nested repositories). Not moved: lines
  for files this computer does not have (someone else's, or nobody's any more — an owner may
  delete them). Known gap: an OLDER app does not move anything, so if it keeps a private skill
  at exactly the path of a teammate's moved one, that skill starts syncing once the line is
  gone (both made one with the same name in the same department). Scenarios:
  `large-files.test.ts` 「a large-file line an older app wrote…」, 「a teammate who has a large
  file at the same path…」, 「…the pull does not lose this computer's version」;
  `private-skills.test.ts`. Unit: `ipc-app.test.ts` 「skills: the scan…」.
  **Making the shared root `.gitignore` owner/admin-only in the push checker** is the next
  step and is not done yet. Condition: no app version that still writes it is in use — every
  active member's build includes this change (check `client_activity` builds), since older
  apps append large-file and private-skill lines and would hit `[PROTECTED_CONFIG]` on every
  sync (a private skill would be shared after the restore). Sync's essentials (step 3), the
  `.env` lines (`electron/features/env/ipc.ts`) and the union tidy (11.5) still write the shared
  file from every app and must be allowed for members (or moved) at that point too.
- The app's temporary save files (`.<name>.acb-tmp-<random>`: the document review writes one
  next to a sidecar and renames it over, `client/shared/temp-save-file.ts`) are never shared. A
  sync in that moment would commit a half-written file, and the next one its removal. Every
  sync (company repository and each private clone) keeps the pattern `.*.acb-tmp-*` in its own
  managed block of `.git/info/exclude` (`writeExcludeLines`, `sync/local-excludes.ts`), never
  the shared `.gitignore`; one that still reached the index (a shared `!.*` outranks
  `info/exclude`) is unstaged after the `git add`, like `.backups/`. The file stays on disk
  untouched. Tests: `client/tests/sync/temp-save-files.test.ts`, `client/tests/temp-save-file.test.ts`.
- Files open in another app (audit C-A4). Office and LibreOffice write a lock file next to an
  open document (`~$見積.xlsx`, Word's shortened `~$cument.docx`, `.~lock.見積.xlsx#`) and Word
  saves through `~WRL*.tmp` / `~WRD*.tmp` (`client/shared/office-lock-files.ts`). Shared, they told
  every teammate 「〇〇が編集中」 and came back at every save: every sync keeps
  `OFFICE_LOCK_EXCLUDE_PATTERNS` in its own managed block of `.git/info/exclude` (never the shared
  `.gitignore`) and unstages a **new** one a shared negation re-included (a tracked one an older app
  shared is left alone: its app deletes it on close and that deletion syncs). The lock file is also
  the signal that the file is open (`sync/open-files.ts`; readdir of the changed paths' folders
  only; a lock git holds unchanged is a teammate's and does not count). A lock a crash left is
  stale only on proof the app is gone (`OfficeLockProbe`, wired in `features/sync/wire.ts`):
  written before this computer last started; on a Mac no Office / LibreOffice process
  (`ps -A -o comm=`, 3 s; unknown counts as running); on Windows an Office document that opens for
  writing (Office denies that while it has it). Never by age alone: a document stays open for days.
  Known gap: a tracked lock (an older app shared it) that its own member's Office rewrites with the
  same content between two syncs reads as a teammate's; mtime cannot tell (git's status refresh
  rewrites the index stat), and it ends at that member's next sync after closing (the deletion). A file
  origin/main changed and an app has open here is never replaced unasked — the app would save its
  old in-memory copy over the teammate's version later (Windows Office also holds the file, so the
  pull could not replace it): the manual sync asks before anything changes (`confirmOpenFiles`,
  「ほかのアプリで開いているファイルがあります」; default 「同期をやめる」 → `file_open`, message
  starting 「同期を中止しました。」, nothing committed or replaced; private folders still sync —
  `isCancelled` leaves `file_open` out; 「閉じたので続ける」 for a lock left by a crash → its lock files
  are removed (office lock names only, while still there) and the normal sync runs, a local edit
  goes to `.backups/` as a conflict); no window → stop.
  「自動で送る」 waits without asking and without `needs_member` (the next run goes through once the
  file is closed); 「自動で受け取る」 holds that repository back and reports `openFiles`: said once
  per set of files and the tooltip says it waits (`afterReceive`, `openFilesHeld` in the stored
  state, so a restart does not repeat it; a held run is not 「最後の自動同期」). The same in
  private folders' clones, read-only ones included. Only files a teammate changed count: a file open
  here that nobody else changed syncs as always (the everyday case). Not seen: apps that leave no
  lock file (Numbers, Preview, text editors). The server does not refuse lock files (older apps would
  be refused at every sync). Word's shortened owner file follows Word's rule (stem ≤ 6 characters:
  whole name, 7: one dropped, ≥ 8: two); a Japanese stem allows both shortened forms (characters or
  bytes is unknown). Scenarios: `client/tests/sync/open-files.test.ts`; unit
  `client/tests/office-lock-files.test.ts`; notice and tooltip `src/features/sync/model.test.ts`,
  `autoSyncSchedule.test.ts`, `autoSyncState.test.ts`.
- Who may change the shared root `.gitignore` — **still an open hole on the server**. The
  settings page's editor (「同期しないファイル」) is offered to owners / admins only
  (`download-choices.md`), and this version of the app no longer writes large-file or
  private-skill lines there (they are on each member's computer: "Ignore lines the app writes
  for one member" above). But the push
  checker does **not** restrict the file yet, so any member (a hand edit, the AI, an older app)
  can still push a line such as `*.xlsx` that stops new files syncing for everyone. What still
  has to happen before the server can make it owner/admin-only is at the end of that bullet
  ("Making the shared root `.gitignore` owner/admin-only…"): older apps out of use, and sync's own
  remaining writes (essentials, `.env` lines, the union tidy) allowed for members or moved. A
  `[PROTECTED_CONFIG]` rejection of an older app's automatic line would restore the server's
  version — a private skill would be shared on the next sync, a large-file line re-added and
  refused every sync.
- `.gitignore` merges with the `union` driver, declared in the repository-local
  `.git/info/attributes` (never committed, outranks `.gitattributes`, any depth;
  `sync/gitignore-merge.ts`). After replayed commits, duplicate lines the merge added are removed
  in one commit (only copies beyond either side, never across an opposite `!` line). Without it
  "server wins" dropped sync's own exclusion lines and concurrent syncs did not converge.
  Trade-off accepted: a line one side deleted next to the other side's change can come back.
  Scenarios: "concurrent .gitignore changes keep both sides", "a line both members added is not
  duplicated…", "concurrent .gitignore exclusions converge…"; unit `client/tests/gitignore-merge.test.ts`.
- Push failures are never rolled back; `PENDING_PUSH` is retried first; a push that landed
  despite an error counts as pushed (`push-landed.ts`). Scenarios: "push failure while offline…",
  "push accepted by the server but the push call fails…", "push that never reached the server…".
- Rejection recovery rewrites unpushed commits, never retries or reverts on top (the hook checks
  every commit). `client/tests/protected-config.test.ts`, `client/tests/sync/write-denied.test.ts`,
  scenarios "PROTECTED_CONFIG …" (incl. Codex's `.codex/`, same dialog), "PERSONAL_PATH …", "secret …", `private-folders.test.ts`
  "[LOCAL_ONLY_PATH] …". Skill files (scripts, new files, deletions, renames) take the same
  recovery with their own wording when nothing else was refused (`onlySkillFiles`): `client/tests/sync/skill-files.test.ts`.
  The default-deny of the rest of `.claude/` and `.agents/` (`push-check.md`) takes the same
  recovery and dialog: `client/tests/sync/agent-config.test.ts`.
  The recovery compares mode as well as blob id (`sameEntry`): a `chmod +x` alone is refused by the
  server, and a path taken for unchanged was refused at every sync, holding the member's other work
  back (also for `[WRITE_DENIED]`).
  Every recovery that replaces or removes files (`[PROTECTED_CONFIG]`, `[WRITE_DENIED]`,
  `[RESERVED_PATH]`) reads a path in a commit through one lookup, `treeEntryAt`
  (`protected-config.ts`), and does all its lookups (the exact move put back included) before
  `reset --soft`: only an empty answer is "not there"; a lookup that fails (a lock, a missing object)
  stops the recovery before it changes anything (`ProtectedConfigRecoveryError`, 「…自動で直すのを止めました。このファイルには手を付けていません。…」; with both `[PROTECTED_CONFIG]` and `[WRITE_DENIED]` the first section may already be restored, so the sentence speaks only of that file).
  Read as "not there", it replaced or deleted the member's file without a backup, or shared the
  deletion of a moved file's old path. `[RESERVED_PATH]` removes from disk only what it just backed
  up, and stops (「…自動で外せない形で…」) when the listed path is a folder or nested repository in the
  member's commit (it was a file only in an earlier one): `rm -rf` once took that folder unbacked.
  Tests: 「[RESERVED_PATH] at a path that is a folder now…」, 「[WRITE_DENIED]: a lookup of where a
  moved file came from…」 and 「a lookup that fails on the member's / server's
  version…」 in `client/tests/protected-config.test.ts` (each fails on the code before the fix).
- A pull that fails without a rebase, while origin/main holds commits HEAD lacks, ends the sync with
  `pull_failed` (「サーバーの最新の内容を受け取れなかった…」), nothing moved. It used to go on and report
  「同期が完了しました」, with the member missing the server's changes for good (a look-alike path on a
  Mac did this). No origin/main (a company's first push) still goes on. Scenario: 「a pull that fails…」
  in `skill-files.test.ts`.
- What running a skill leaves in its own folder (`client/shared/skill-leftovers.ts`) stays on each
  computer: a managed block of `.git/info/exclude`, unstaged if a shared negation re-included it.
  To the server it is a skill change, which would stop automatic sync at every run. Leftovers
  are matched anywhere in `.claude/`, `.agents/` and `.codex/` (owner/admin only outside skills
  since the default-deny: a hook's or a setting's script leaves `__pycache__` there too; scenario
  「what running a tool leaves anywhere…」 in `agent-config.test.ts`). Leftovers
  (`__pycache__/`, `*.pyc`, `node_modules/`, virtual environments, caches, a tool's
  `.tool-output.log`, the desktop's files) for everyone; artifacts (`package-lock.json`, `dist/` and
  `build/` under `tools/`) only for someone who may not share that skill, from
  `getSkillSharing` (`/me/capabilities`): a skill with a screen ships them, and a rebuilt `dist/`
  must not leave a page pointing at an unshared asset (kept after the app stopped running `tools/` on 2026-12-13: skills
  still carry those folders and members may build them by hand). Ignored rather than untracked, so a shared
  copy can still arrive over the member's own. New files only: taking a tracked one out of the
  index would delete it for everyone. Unknown authority keeps the last block. A shared lock file
  that a member's `npm install` changes still meets the refusal and its recovery. Scenarios in
  `skill-files.test.ts`.
- `[WINPATH_DETECTED]` ends the sync with `path_name` and a sentence naming the file (`winPathMessage`),
  no `PENDING_PUSH`: a retry could only be refused the same way. The member's other work waits for the
  rename; nothing is moved. Scenario: 「a name the server refuses…」 in `skill-files.test.ts`.
- **Paths reach git literally.** Every file or folder path sync hands to a git command that takes
  pathspecs (restore, conflict `checkout --ours` / `add` / `rm`, untracking, the rejection
  recoveries' `rm` / `checkout` / `ls-tree`, `ls-files`, `diff`) goes after `--` through
  `literalPathspec(s)` (`client/shared/git-pathspec.ts`, the one place the `:(literal)` prefix is
  written; `git-search.ts`, `git:revertFile` / `git:fileDiff`, the skill-use reporter and a job's
  `new_files` check use it too). Plain git
  read `note[1].md` as a pattern that also matches `note1.md`: restoring a deleted file checked
  the look-alike out over the member's unsynced edit, following a server deletion removed the
  look-alike for everyone, and an undone move put the look-alike back over the member's edit
  (audit 2026-12-05 中18 follow-up). `*`, `?` and `:` are refused by the server
  (`[WINPATH_DETECTED]`) but can still sit in a local, unpushed path. Left as they are, on
  purpose: commands that take plain file names (`update-index`, `hash-object`: the prefix would
  become part of the name), `check-ignore` (refuses the prefix, yet reads a leading `:` as magic,
  so its paths go as `./<path>`: `large-files.ts`, `nested-repos.ts`), the batch under `--literal-pathspecs`
  (`nested-repos.ts`), case-insensitive folder specs `:(literal,icase)<folder>/` and exclusion
  specs (`:(exclude,…)`), the sparse-checkout and `.git/info/exclude` patterns (patterns by
  design; large-file lines escape their glob characters), the fixed `.gitignore` and `.`.
  Scenarios: 「a deleted file named like a pattern is restored alone…」, 「a server deletion of a
  file named like a pattern…」 (`scenarios.test.ts`), 「a move undone for a file named like a
  pattern…」 (`write-denied.test.ts`); each fails with its call unquoted. Defence, not caught by a
  test: the job check's literal folder (a `[…]` folder never matches a look-alike's files; `*` and
  `?` are refused by the server) and `check-ignore`'s `./` (a `:` name is refused by the server too).

## Remote, sparse checkout and not-downloaded folders

- `origin` is never removed and re-added. Its URL changes only through `git remote set-url`
  (`setRemoteUrl` / `configureOrigin`, `sync/remote.ts`; used by company setup and sync's
  SSH→HTTPS migration). `remote remove` deletes the partial clone's promisor config, after which
  lazy fetches failed (`unable to read sha1 file …`). Self-heal before sync, before every sparse
  change and on every setup/reopen: a repo with `pack-*.promisor` files and an origin but no
  `remote.origin.promisor` / `partialclonefilter` gets `promisor=true` +
  `partialclonefilter=blob:none` back (one warning); a full clone is untouched. Tests:
  `client/tests/sync-remote.test.ts`; partial-clone scenarios "reopening the company…", "…heals itself".
- Sparse changes are one `sparse-checkout set --no-cone /* !/<folder>/…` (never `init` + `set`);
  a failed change writes the previous exclusions back (`applySparseSelection`). `init` alone
  narrowed the worktree and a failed offline `set` then left folders missing.
- Before every `set`, ignored files inside folders it leaves excluded move to
  `.git/acb-sparse-keep/run-<ms>-<pid>-<n>/` (a new folder per `set`, never reused) and come back
  afterwards, also on failure (`keepIgnoredInExcluded`, `sync/sparse.ts`); a crash leftover is
  restored first (newest run first, older apps' single `files/` + `manifest.json` last) and never
  overwrites an occupied path. A copy that cannot go back stays in its run's folder, listed in its
  manifest; a run folder is removed only when nothing but empty folders is left (`removeIfEmpty`).
  One shared folder let the next run write its manifest and same-named files over such a leftover,
  and its clean-up deleted files the manifest no longer listed (code review 2026-11-22). Scenario:
  「copies an earlier change kept and could not put back…」 in `folder-exclusions.test.ts`.
  Cone-mode `set` deletes such files (`.personal/` notes, `.env`). If `ls-files --directory`
  fails ("directory entry not superset of prefix") retry without `--directory`, else run `set`
  without the move. Tests: `outside-checkout.test.ts`, `folder-exclusions.test.ts`.
- Files created inside a not-checked-out folder are never staged (`holdBackOutsideCheckout`,
  `sync/outside-checkout.ts`): before the reconcile and before `git add`, every non-ignored file
  there that is new or differs from the index moves to `.backups/<ts>_outside_checkout/`,
  skip-worktree is set again, emptied folders are removed; the member sees
  「ダウンロードしていないフォルダ（…）にファイルが作られていたため、共有せずにバックアップに保存しました（N件）（タイトルバーの［バックアップ履歴］で見られます）。…」.
  If the check fails, sync stops before staging. Reason: the member cannot see teammates' files
  there, and a write silently replaced a teammate's file on the server. It runs before the
  reconcile because `set` with a changed file there downloads the teammate's version. Tests:
  `client/tests/sync/outside-checkout.test.ts` (full and partial clones).
- The sync preview never stages (`sync/preview.ts`): `git --no-optional-locks status
  --porcelain=v1 -z -uall --no-renames`; the AI summary stages into a throwaway index
  (`withScratchIndex`, `GIT_INDEX_FILE`). Because older apps' preview did stage, the hold-back
  first resets index entries in not-downloaded folders to HEAD (`unstageToHead`), and the
  reserved-path hold-back counts staged additions as new. Tests: `client/tests/sync-preview.test.ts`,
  "…staged by an older app's preview…" in `outside-checkout.test.ts` / `private-folders.test.ts`.
