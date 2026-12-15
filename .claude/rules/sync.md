---
paths:
  - "client/electron/sync/**"
  - "client/electron/protected-config.ts"
  - "client/electron/commit-message.ts"
  - "client/electron/features/sync/**"
  - "client/electron/services/app-git.ts"
  - "client/electron/services/working-folders.ts"
  - "client/shared/company-folder.ts"
  - "client/tests/ipc-company-without-folder.test.ts"
  - "client/electron/services/commit-messages.ts"
  - "client/tests/sync/**"
  - "client/tests/sync-harness/**"
  - "client/tests/sync-*.test.ts"
  - "client/tests/protected-config.test.ts"
  - "client/tests/commit-message.test.ts"
  - "client/src/features/sync/components/SyncPreviewDialog.tsx"
  - "client/src/features/sync/**"
  - "client/shared/auto-sync.ts"
  - "client/electron/services/sync-activity.ts"
  - "client/src/shared/lib/autoSyncSettings.ts"
  - "client/src/shared/lib/unsavedEdits.ts"
  - "client/src/features/settings/components/AutoSyncSettings.tsx"
  - "client/electron/features/backups/**"
  - "client/src/features/sync/components/BackupHistorySlideOver.tsx"
  - "client/tests/keep-work-ui.*"
---

# Client sync (`git:sync`)

The member's whole contract is one rule: **"when you've made changes you want to share, press
the sync button."** They have no terminal, no Git vocabulary and no way to repair a repository by
hand. So whatever sync cannot resolve on its own either stops safely with the local work intact,
or asks a question in the member's words. It never leaves a repository half-rebased.

Before changing sync, also read `sync-guards.md` (the guards and their tests) and
`sync-testing.md` (the harness every change runs through). Background, incidents and the full
original text: `docs/architecture/sync.md` (internal; may be absent).

## Code map

- `sync/git-sync.ts` `createGitSync` — the orchestration. It imports nothing from Electron: git
  (`sync/git-factory.ts`, the one place the app's git options live), dialogs (`SyncDialog`,
  rendered by `sync/message-box-dialog.ts`), the server API (`sync/server-api.ts`), clock and
  logger are injected (`sync/types.ts` `SyncDeps`). `features/sync/wire.ts` wires the real
  implementations into `git:sync` (`features/sync/ipc.ts`); the app's git comes from `services/app-git.ts`.
- Helpers: `interrupted.ts`, `conflicts.ts`, `nested-repos.ts`, `large-files.ts`, `gitignore-merge.ts`,
  `sparse.ts`, `first-setup.ts`, `outside-checkout.ts`, `not-downloaded.ts`, `remote.ts`,
  `push-landed.ts`, `preview.ts`, `../protected-config.ts` (rejection recovery); private folders:
  `private-folders.ts`, `private-sync.ts`, `path-check.ts`, `reserved-path.ts`.
- Renderer: 「サーバーと同期」 / 「変更を確認」 in `src/features/sync/hooks/useSync.ts`; which notice the
  member gets in `model.ts` (anything sync set aside is a warning with its backup that stays until
  dismissed: also a private folder that left this computer, files in a reserved name, work moved on a
  private-folder change, a conflict inside a private folder, a recovery copy, whether the sync was
  manual or automatic; only a clean sync hides itself — `model.test.ts`). Such a notice is kept on
  this PC per account and company until dismissed and shown again at the next launch; sign-out
  removes it; a later warning joins a recovery notice (`mustSee`) instead of replacing it, and a
  notice of a company no longer on the screen waits for that company (`lastingNotice.ts`, written
  before anything slow: the window may be closing, waiting only for this sync); the notice in
  `components/SyncNotification.tsx` (its line breaks shown, `whitespace-pre-line`; 「フォルダを開く」
  shows the backup folder in Finder through `BackupOutbound`, and when main refuses it the backup
  history opens instead — `keep-work.spec.ts` `?view=notice`).
- **The member's words** (owner, 2026-11-23): no Git words (コミット, プッシュ, 競合, ローカル,
  `.backups/` …) in what sync says about a failed delivery or a file two people changed. Those
  sentences live in `client/shared/sync-notice-text.ts` (main writes them, the renderer's fallbacks
  reuse them) and `client/tests/sync-notice-text.test.ts` reads every export for Git words. A push
  that failed: 「このPCには保存しましたが、サーバーに届けられませんでした。…もう一度［サーバーと同期］を
  押してください。」; a file someone else changed too: 「N件のファイルは、ほかの人も同じところを変えて
  いたため、サーバーの版を残しました。」 (+ deletions separately) and 「あなたが変えていた版は、タイトル
  バーの［バックアップ履歴］に保存してあります。」. Everything else the app says about sync, its stops and
  the copies it keeps (dialogs, the read-only band, 「元に戻す」 / 復元, the not-downloaded and reserved-name
  holds, the close guard) points to ［バックアップ履歴］ the same way, never the `.backups` path: the same test
  reads every Japanese string of those files with the TypeScript parser (`MEMBER_TEXT_SOURCES`; the
  sentences about the member's own files *inside* `.backups` / `.workspace` name the folder on purpose,
  `NAMES_THE_FOLDER`). The Skill shelf of a company without the shared folder still names 「.backups」:
  it has no backup history panel.
- Automatic sync: see "Automatic sync" below (`sync/receive.ts`, `sync/auto-sync.ts`,
  `sync/auto-message.ts`; renderer `hooks/useAutoSync.ts`, `autoSyncSchedule.ts`).

## One press, several repositories

1. P1 `GET /me/scopes` (cached in `.git/acb-private-scopes.json`) decides access gained / lost /
   made public for private folders (`private-folders-client.md`).
2. P2 every readable private path goes into the company's `.git/info/exclude`.
3. The company repository runs steps 0–13 below.
4. P3 each readable private folder (its own scope repository, cloned at its path) runs the same
   steps with its own lock and `PENDING_PUSH`. A failure in one repository does not stop the others.

## Steps (per repository)

```
0    serialize per repository (syncLocks); leftover lock files (index, HEAD, ORIG_HEAD, main,
     origin/main) are removed, one that may be in use stops this repository with `locked` (interrupted.ts)
1    repair a partial clone's lost promisor config (remote.ts); a link at the root's .backups /
     .workspace is removed (only the link: never followed, audit #8); prune backups older than 30 days
     (both places); recover stale rebase / merge / cherry-pick state unless something may still be
     working there, whatever the clean-up can take copied to a new .backups/<ts>_before_recovery/
     first, commits pinned under refs/acb-recovery/ (interrupted.ts); write `.gitignore merge=union`
     into .git/info/attributes (idempotent)
2    retry a PENDING_PUSH left by a failed sync
3    ensure .gitignore essentials: .backups/, .workspace/, node_modules/, .env*,
     **/.personal/* + !**/.personal/.gitignore
5    nested git repositories → ask the member BEFORE changing anything; "don't share" (default)
     → this computer's .git/info/exclude, never the shared .gitignore (nested-repos.ts);
     folders a tracked .gitignore ignores (.personal/ …) are neither asked about nor walked
3.9  lines older apps wrote into the shared .gitignore for THIS member move to .git/info/exclude
     (local-ignores.ts): a large-file line whose file is here and over the limit, a
     private-skill line whose folder is here and not shared; local line first, then the shared
     one is removed. Others' lines stay (details: sync-guards.md "Shared files")
4    files >100 MB → a literal line in this computer's .git/info/exclude (managed block; never
     the shared .gitignore; large-files.ts, details below). Runs after 5, so a repository kept
     local is already ignored and never named
6    git fetch --progress origin
6.35 a file origin/main changed that another app has open here (an office lock file next to it,
     open-files.ts) → ask before anything changes; default 「同期をやめる」 stops with `file_open`
     (sync-guards.md "Files open in another app")
6.5  hold back files created in not-downloaded folders → .backups/<ts>_outside_checkout/
6.3  company repo: stop (nothing changed) if origin/main turned a readable private folder or an
     ancestor of it into a file or symlink
6.6  company repo: new files under a name the member may not use → .backups/<ts>_reserved_path/
7    reconcile the sparse checkout with the member's exclusions (download-choices.md)
8    warn about files deleted locally (sync / restore / cancel)
9    keep the app's temporary save files and office lock files ignored (.git/info/exclude blocks) → git add --sparse .
     → unstage anything at or under .backups/, .workspace/ (shared/core/local-folders.ts) or a private
     folder, any temporary save file and any new office lock file (index only) → commit (AI message, below) → record localHash
9.5  files at paths of a locally excluded nested repo (or of a folder a tracked .gitignore ignores,
     not searched in step 5) that origin/main now has (a teammate's
     same-path folder) and that differ → copied to .backups/<ts>_nested_repo/ (the pull would
     overwrite them: they are ignored); a failed check stops before the pull. The same for
     large files kept on this computer → .backups/<ts>_large_file/
10   git pull --rebase --progress origin main  (stopped mid-rebase → 11)
11   conflict loop until the rebase finishes:
       a back up the local version of newly conflicted files
       b classify unmerged entries by stage 2: present → checkout --ours + add -f;
         absent → rm --force (the server deleted it)
       c rebase --continue
11.5 if commits were replayed: drop duplicate lines union merging left in .gitignore → commit;
     after every pull, step 3.9 again (a moved line the union merge brought back) → commit
12   restore department folders deleted locally
13   push --set-upstream --progress (also when only older unpushed commits remain);
     on failure see "Push results" below
```

Large-file scan (step 4): stat only what git lists (`ls-files --cached` + `--others
--exclude-standard`, plus nested repos / gitlinks); never `.git`, `node_modules`,
`.backups`/`.workspace` at any depth, or a private folder. "Already ignored" means
`git check-ignore --no-index`. The line is the path as a literal pattern (glob characters,
leading `#`/`!`, trailing spaces escaped; a root file anchored as `/name`), kept in the
`ACB large files` block of `.git/info/exclude` (a private folder's clone: its own); lines of
files that are gone are dropped. Tracked files over the limit still get their line and stay
tracked. The sync message still counts the newly ignored files. Threshold:
`SyncDeps.largeFileThreshold`, default `LARGE_FILE_THRESHOLD` from `client/shared/large-file-limit.ts`: the same
value the file tree's Finder drop of a video is refused over (`files-and-editor.md`), so a dropped video is never
one sync keeps local. Tests: `client/tests/sync/large-files.test.ts`.

## Conflict resolution

- The server's version wins for a conflicted file; the member's version is first saved to
  `.backups/`. A file the server deleted follows the deletion (same rule), also backed up.
- `.gitignore` files (any depth) merge with git's `union` driver instead, so both sides' lines
  survive and the file never stops a rebase.
- During a rebase `--ours` is the **upstream / server** side — the inverse of a merge. Keep
  `--ours` here; switching to `--theirs` would keep the member's side and drop the teammate's.
- Use `rebase --continue`, not `--abort`, so auto-merged files are kept. Use `rebase --skip`
  only when the pick is genuinely empty; any other stall aborts and reports the error.
- Stage the server version with `git add -f`, and pass `--sparse` to every index update on a
  path sync did not just check out (conflict `add -f` / `rm`, nested-repo and `.personal`
  untracking, the protected-config restore). Both were found by the harness: without them the
  same pick failed on every sync. Every path goes as a literal pathspec (`literalPathspecs`,
  `sync-guards.md` "Paths reach git literally"): `note[1].md` is not a pattern for `note1.md`. After the rebase, gitlinks of excluded nested repos are
  untracked again (one extra commit; a backstop, the server refuses gitlinks anyway).
- A conflict copy that cannot be written stops the sync: the rebase is undone (the local work is
  committed, so all of it stays) and the member reads 「ほかの人も同じところを変えていたファイルの、
  あなたの版を保存できなかったため…」. Only a version git does not have counts as nothing to save.
- Back up with `git cat-file -p <localHash>:<file>` into a Buffer (`binaryCatFile`), never
  `git show` (a string corrupts pptx/png). Fallbacks: `:3:<file>` when the file is gone at
  `localHash`; an *earlier* local version that a pick replaces goes to
  `.backups/<timestamp>_<round>/` with its own `_metadata.json`.
- The success message reports overwritten and deleted files separately; the result carries
  `conflictFiles` and `deletedConflictFiles` — a file that just vanishes reads as data loss.

## Push results (step 13)

- A failed push writes `.git/PENDING_PUSH`; the local commit is never rolled back.
- Nothing to send while neither the fetch (step 6) nor the pull (step 10) reached the server
  (offline, the server down): `success: false`, `errorType: 'network'`, 「サーバーにつながらなかったため、
  同期できませんでした。…」 — it used to say 「同期が完了しました」 having checked nothing. Nothing on disk
  differs from before; like any `network` failure it sets no automatic-sync stop. When the fetch's
  error is git-http refusing the sign-in (`isSignInRefusal`: Authentication / a whole-word 401 or 403 /
  credential, the final catch's rule too) it is `auth` with 「サーバーへのログインが切れたため、…ログインし直して
  から…」 instead. Whatever moved aside before the stop (files in a not-downloaded folder, a
  restored permission's copy) keeps its backup on the failure notice (`model.ts` `movedTo`), so the
  notice stays until dismissed. Scenarios 「offline with nothing to send…」, 「sign-in refused with
  nothing to send…」 (`scenarios.test.ts`, the harness's `refuseSignIn`).
- A push that throws may still have landed (watchdog kill during a long hook, connection lost
  after acceptance). Every push goes through `pushToServer` → `pushLandedDespiteError`
  (`push-landed.ts`): unless the error is a recognised rejection (hook markers, `[rejected]`,
  non-fast-forward, auth), fetch and treat an empty `origin/main..HEAD` as success.
- Rejections, handled in `git-sync.ts` with `protected-config.ts` (markers: `push-check.md`):
  - `[PERSONAL_PATH]` / `[LOCAL_ONLY_PATH]` — no dialog: squash the unpushed commits, untrack
    the listed paths (kept on disk), push once more. Still rejected → `errorType`
    `personal_path` / `local_only_path` with `personalFiles` / `localOnlyFiles`, no PENDING_PUSH.
  - `[RESERVED_PATH]` — no dialog: squash (ancestor check), back up the listed files to
    `.backups/<ts>_reserved_path/`, remove them from commit and disk, put an exact move back,
    push once. Second rejection → `errorType: 'reserved_path'`.
  - `[SECRET_DETECTED]` — squash the unpushed commits (files unchanged), push once more; if the
    files still hold the secret, report them (`secretDetected`, no PENDING_PUSH). The app never
    removes a secret for the member.
  - `[PROTECTED_CONFIG]` and/or `[WRITE_DENIED]` — ask first (one dialog per section, both before
    anything changes): 「このファイルは管理者だけが変更できます」 / 「編集できないファイルがあります」,
    default 「元に戻して残りを同期」. On restore: first push the unpushed commits squashed with
    every file as it is now; only if still rejected, back up the member's version, `reset --soft
    origin/main`, put the listed paths back to the server's version (protected first; an exact
    move into a denied folder is moved back), commit, push once. Cancel / no window →
    `errorType` `protected_config` / `write_denied` with the file list, offered again next sync.
  - Both recoveries above that remove or replace files look every path up before anything
    changes, through one lookup (`treeEntryAt`): a lookup that fails is not "not there", it stops
    the recovery with every file in place (`sync-guards.md` "Rejection recovery").
  - `[HOOK_ERROR]` — the server could not run its checks; nothing was accepted; retry later.
  - The server's limits on receiving (`push-check.md` "Limits on receiving", `pushRefusalOf`): no second push to
    `master` (the same data again). Too large → `errorType: 'push_too_large'`, `PUSH_TOO_LARGE_MESSAGE`, no
    PENDING_PUSH (a retry is refused the same way), `.git/ACB_PUSH_TOO_LARGE` written, and automatic sync waits for
    the member (`NEEDS_MEMBER_TYPES`). While that file is there, step 13 first squashes the unpushed commits
    (`squashUnpushedCommits`, origin/main an ancestor), so a large file the member moved out of the folder is no longer
    sent. A squash that fails puts the commits back (`reset --soft` to the HEAD before it) and stops with
    `push_failed`, the file kept: never a push of less reported as done. Every push that lands — step 13, a
    PENDING_PUSH retry, a rejection's recovery — removes it with PENDING_PUSH (`delivered`). A PENDING_PUSH retry
    (step 2) refused as too large ends the sync there (one upload per press, PENDING_PUSH removed, the file written).
    Server disk low → `push_failed` with `SERVER_DISK_LOW_MESSAGE` and PENDING_PUSH. Neither promises the admins were
    told. A private folder refused as too large makes the combined result `push_too_large` whenever the result would
    otherwise carry a type automatic sync just retries (`RETRIED_ERROR_TYPES`), so it never re-uploads at every run.
    Not yet classified: a push after a rejection's recovery (protected config, write denied, secret) refused by a
    limit is the generic failure. Scenarios 「a push over the server's size limit…」, 「a pending push refused as too
    large…」, 「…combining the unpushed commits fails…」, 「…a retry left pending lands…」, 「…out of disk…」
    (`scenarios.test.ts`), 「a private folder refused as too large while the company folder fails…」
    (`private-folders.test.ts`).
- Recovery rewrites the unpushed commits (`reset --soft origin/main`, refused unless
  `origin/main` is an ancestor of `HEAD`) because the server checks every commit in the range: a
  retry or a revert on top would fail forever. Push is attempted whenever commits are unpushed.
- Result fields: `errorType` is one of `network`, `auth`, `conflict`, `locked`, `push_failed`,
  `protected_config`, `write_denied`, `personal_path`, `local_only_path`, `reserved_path`,
  `needs_member` (automatic send), `file_open` (with `openFiles`; not a stop of automatic sync), `push_too_large`, `unknown` (`SyncErrorType` in the IPC contract names them all
  and still accepts another string from an older or newer app). Private folders add
  `privateFolders` (per folder), `newPrivateFolders`, `lostPrivateFolders`, `madePublicFolders`;
  a failed private folder makes the whole result `success: false` with
  「非公開フォルダ『…』を同期できませんでした。…その他のフォルダは同期しました」.
- On Windows a transient file lock during the rebase is retried twice before it counts as failure.

## Backups

- `.backups/` (gitignored, local only): `<ts>/` conflict copies + `_metadata.json`
  (`conflictFiles`, `deletedConflictFiles`); `<ts>_protected/`, `_write_denied/`,
  `_outside_checkout/` (`folders`, `files`, `serverFiles`), `_reserved_path/` (+ `reasons`),
  `_editor_overwrite/` (disk version an editor tab overwrote), `_editor_edits/` (an editor tab's
  unsaved edits, kept before ［届いた版を採用］ dropped them), `_editor_left_unsaved/` (edits that could
  not be saved, kept before ［保存せずに進む］ on sign-out / closing the window), `_before_restore/` (what a
  復元 replaced), `_before_revert/` (the member's version 「元に戻す」 removed or replaced), `_nested_repo/` (reason
  `nested_repo_overwrite`, `repos`, `files`: this computer's version of files in a locally
  excluded nested repo that a teammate shared at the same path), `_large_file/` (reason
  `large_file_overwrite`, `files`: a large file kept on this computer that a teammate shared at
  the same path), `_before_recovery/` (reason `before_recovery`, `files`: what was on disk when
  sync cleaned up an operation an earlier run left half-way; conflict markers included, the
  member decides what to put back; `<file>.staged-version` / `.committed-version` are versions only
  git held; `_same-name-<n>/` holds what shared a name with a file or folder in the copy; a member's
  own root `_metadata.json` is kept as `_metadata (member).json`). That last rule holds in every
  backup folder sync copies the member's files into: one function names the copy
  (`backupCopyName`, `sync/backup-names.ts`: a root segment `_metadata[ (member)…].json` gets one
  more ` (member)`, so a member's own `_metadata (member).json` does not meet the copy either),
  used by the conflict copies (`<ts>/` and the earlier versions' `<ts>_<round>/`), the recovery
  copy and every keep of `features/backups/keep-current.ts` (`_editor_overwrite`, `_editor_edits`,
  `_editor_left_unsaved`, `_before_restore`, `_before_revert`, in `.backups/` and the private backups
  alike — code review 2026-11-28: a root `_metadata.json`'s unsaved edits, kept on ［届いた版を採用］ or
  ［保存せずに進む］, were overwritten by the backup's own metadata while the keep answered success), which
  record each renamed copy in the metadata's `copies` (member's path → copy). The shape of a backup
  folder is otherwise unchanged (the reason the smallest fix was chosen: older apps and older backups
  read it as before; an older keep's lost copy is not recoverable and 復元 keeps refusing it). The
  backup list shows the member's path and 復元 reads the copy through `copies` only — never guessed
  from names, so older backups keep their meaning; a backup's root `_metadata.json` without an entry
  is never restored (it is the backup's own file). The list hides only the root `_metadata.json`. A member's
  `_metadata.json` was once overwritten by the conflict backup's metadata (code review 2026-11-22).
  Scenario: 「a member's own top-level _metadata.json survives a conflict backup…」
  (`scenarios.test.ts`); restore: `ipc-git.test.ts` 「backup:list / backup:restore…」 (older backups without `copies`) and 「「元に戻す」 of a root _metadata.json…」, `ipc-fs.test.ts` 「a root _metadata.json of the member's…」.
- A working folder (a company without the shared folder, no sync) has two kinds: `<ts>_skill_edit/`
  (reason `skill_edit`, `files`: the Skill folder the member moved aside with 「会社の版に戻す」) and
  `<ts>_skill_outputs/` (reason `skill_outputs`, `files`: what 外して出す moved out of a Skill; on a
  failure half-way only those that moved); `plugins.md` "The Skill shelf in the app". The backup
  list labels both (`BackupHistorySlideOver`), though a working folder has no backups panel today.
- Private folders' backups live in `.git/acb-private-backups/` (`_private`, `_protected`,
  `_write_denied`, `_editor_overwrite`, `_editor_edits`, `_editor_left_unsaved`, `_made_public`, `_private_folder_existing`,
  `_outside_checkout`, `_before_recovery`, `_private_excluded` (never pruned by age): the ignored files of a left-out private
  folder's clone, moved there before the clone is removed), never in the working tree, so no `.gitignore` edit can share them.
- `backup:list` shows both places (private ids start with `private:`). Backups older than 30 days
  are pruned in both places at the start of each sync, before the recovery copy (a full disk gets
  its space back first) — except `_private_excluded` ones, the only copy of what they hold.
- 復元 (`backup:restore`) and 「元に戻す」 (`git:revertFile`, added / modified) first keep the file
  on disk with `features/backups/keep-current.ts` (the private backups for a private folder or a
  nested repository); if that fails nothing changes
  (「今の内容をバックアップに保存できなかったため、復元しませんでした。何も変更していません。」 /
  「…元に戻しませんでした。…」). 復元 is refused where every other write is (not downloaded, a
  reserved name). Both ask in an in-app dialog first (Enter does not confirm) and show failures in
  the panel / dialog; the preview's 作業メモ lives in `useSync` (`commitMemo`) and is cleared only by
  a successful sync. Tests: `ipc-git.test.ts`, `tests/ui/keep-work.spec.ts`
  (`keep-work-ui.html?view=preview|backups`).
- Every backup's `reason` is a `BackupReason` (`client/shared/backup-reasons.ts`; each writer
  types it with `satisfies` / the type), and the backup history shows `backupReasonLabel`: a new
  reason cannot be added without its plain words (the label record is total; unknown → 「その他の
  バックアップ」, never the code). Test: `client/tests/sync-notice-text.test.ts`.
- The renderer reaches backups through `src/features/sync/api.ts`: `BackupReads` (list),
  `BackupWrites` (put a file back) and `BackupOutbound` (open the folder in Finder / Explorer:
  main hands it to another app, so it is a port of its own). The sync button uses
  `SyncPreviewReads` (preview, never stages), `SyncRevertWrites` (「元に戻す」 one change),
  `SyncSummaryOutbound` (the member's AI reads the diff) and `SyncOutbound` (`git:sync`).

## Automatic sync (owner decision 2026-10-30)

Two per-member settings (Settings → 同期 → 自動同期, `src/features/settings/components/AutoSyncSettings.tsx`,
stored on this PC in localStorage `acb.autoSync.settings`, `src/shared/lib/autoSyncSettings.ts`),
both only while the app is open:

- **自動で受け取る** — default on, every 15 min (5 / 10 / 15 / 30 / 60). `gitSync.receive`
  (`sync/receive.ts`): fetch, then only `merge --ff-only origin/main`, for the company repository
  and each readable private folder's existing clone (never clones, removes or hands over one).
  It never commits, pushes, stashes, moves or backs up anything. The member's uncommitted work
  stays as it is; the repository is **held back** (unchanged, the next manual sync handles it)
  when a rebase / merge / a lock that may be in use is present (leftover ones are removed first, as
  in step 0), there are unpushed commits, any path the
  server changed is also changed locally (edited, staged, deleted, new), a path the server adds
  already exists on disk (an ignored file, a private clone, an excluded nested repository — git
  overwrites ignored files silently) or a folder on its way is a file / link, or a changed path in
  a not-downloaded folder exists on disk, or a changed path is open in another app (Excel…:
  `openFiles` in the result, the renderer says it once per set of files, `receiveNoticeFor`).
  Changes that touch none of the member's paths arrive
  even while the member has other local edits. `merge --ff-only` refusing is a second line.
- **自動で送る** — default off; at set times (default 12:00 and 18:00, editable) or every
  30 / 60 / 120 min. The normal sync (`gitSync(…, { auto: true })`, every step above, conflicts
  to `.backups/`) with two differences: the commit message is the template
  「自動同期：N件の変更」 + up to 10 「追加/変更/削除: path」 lines + 「ほか N 件」
  (`sync/auto-message.ts`, never the AI: one model call per scheduled run), and no question is
  answered for the member — the dialog (`askLaterDialog`) cancels every question (deleted files,
  nested repositories, protected config, write denied), keeps `canAsk` true (the no-window path
  would sync deletions unasked), and the result becomes `errorType: 'needs_member'` with
  「自動で送る途中で、確認が必要なことがありました。…「サーバーと同期」ボタンを押して続けてください。」.
- `git:autoSync` (`features/sync/ipc.ts` → `sync/auto-sync.ts` `runAutoSync`) has the last word;
  `autoSyncSkipReason` (`client/shared/auto-sync.ts`) skips silently when the last sync needs the
  member, offline, a sync / receive / private-folder sync holds a lock (`gitSync.isRunning`), closing
  the app waits for one (`automaticRunsHeld`), a
  download-choice change or private-folder creation runs (`services/sync-activity.ts`), the
  editor has unsaved edits (`src/shared/lib/unsavedEdits.ts`, published by the editor's `features/editor/hooks/useOpenFiles.ts`), or a chat
  turn is running (`chat-turns.ts` `runningCount`). Malformed renderer state counts as "wait".
- Timer: renderer `src/features/sync/hooks/useAutoSync.ts` (first look 60 s after the company
  opens, then every 30 s); when a run is due is pure `autoSyncSchedule.ts`: measured from the
  mode's last run, so runs missed while the app was closed come due **once** (no burst); 「送る」
  never catches up on slots before it was turned on (`enabledAt`); a skipped run retries after
  2 min; a send (and a manual sync) also counts as a receive / restarts 「送る」's clock.
- Per company on this PC (`acb.autoSync.state:<companyId>`, `autoSyncState.ts`): last runs,
  `needsMember` (set by any sync — manual or automatic — that stopped at a question an automatic
  send will not answer, a rejected file, a secret or a conflict stop; cleared by the next
  successful sync; automatic runs wait meanwhile). The member's own キャンセル in a manual sync
  is "not now" (owner, 2026-10-30): it sets no stop and lifts one, so automatic sync resumes at
  its next scheduled run (a send still facing the question stops there again, its notice not
  repeated) and the failure kinds already shown. A failed automatic send shows the
  manual sync's notice once per kind until a sync succeeds; a successful one is silent. Whatever
  sync set aside is shown on either (`autoSyncNoticeFor`, the same notice a manual sync shows). The sync button's tooltip shows
  「最後の自動同期: M/D HH:MM」 or that automatic sync waits for the button; while it waits
  (`syncWaitsForMember`: automatic sync on and `needsMember`) the button's icon is the warning colour
  with a small mark and its name says 「（自動同期は止まっています）」 (design-system.md 「止まっている」の色).
- Scenarios: `client/tests/sync/auto-sync.test.ts`; schedule: `src/features/sync/autoSyncSchedule.test.ts`;
  settings page: `tests/ui/download-folders.spec.ts` 「自動同期」.

## Commit message (step 9)

Written by the AI the member signs in with (`commit-message.ts`, generator built in
`services/commit-messages.ts`, every agent through the registry's `runOneShotText`): the
member's own agent first, then the `commitMessageFallback` agents in registry order (Claude
Code, then the API key; Codex is never picked on the member's behalf). Models per agent are the
registry's `tasks.commitMessage` (Claude Code: a one-shot `claude -p --model haiku` via
`claude-oneshot.ts`; API key: `claude-haiku-5-5`). Input is only `git diff --cached
--name-status` + `--stat` (`core.quotePath=false`, capped) as JSON data; only the answer's
`<commit_message>` block is used, sanitised (72-char subject, ≤ 20 body lines, ≤ 2,000 chars).
No AI, a failure, no tagged block or 30 s → 「Sync from AI Company Builder」. The message is never
logged. A private folder's clone (`kind: 'scope'`) uses only `privateFolderCommitMessages` agents (the
API key), so its file names never go to a CLI sign-in or another vendor. Log lines name the agent
id (`[commit-message] claude-code failed …`).

## Companies without the shared company folder (`folderKind: 'none'`, 2026-11-07)

A company may have no shared company folder (`shared/core/company-folder.ts`; the server refuses
git-http and everything repository-based with `NO_COMPANY_FOLDER`). The app reads the server's
`folderKind` with `answeredCompanyFolderKind` (`client/shared/company-folder.ts`): **only an exact
`none`** is such a company; absent (an older server) or anything else is a git company, unchanged.

- **Its working folder** is a plain folder on this PC (default `~/AI Company Builder/<会社名>`, or
  a folder the member picks): `companySetup:openWorkingFolder` asks the server the company's kind
  (exactly `none`, else refused), refuses a folder holding `.git` (another company's synced folder
  stays untouched), creates the folder and one folder per department (`isValidFolderName` names
  only, never a path), and registers it in `services/working-folders.ts`. Restoring the remembered
  company does the same (kind from the server's list, never from localStorage); if main cannot take
  the folder, the company is not opened.
- **No git ever runs there.** `withoutWorkingFolders` wraps the app's one git factory
  (`services/app-git.ts`): a git for a registered working folder throws
  `NO_GIT_IN_WORKING_FOLDER` — so also not in a repository *around* the folder on disk. Folders
  match exactly (a git company's folder is a repository root with its own `.git`, so it is never
  one). Entry points: `git:sync` refused before anything runs (no dialog); `git:autoSync` →
  `skipped` / `no-company-folder` (never an error loop); `git:preview` / `revertFile` / diffs /
  `generateSummary` / `log` / `unsharedLargeFiles`, `git:sparse*`, `git:folderSizes`,
  `git:setupCompanyRemote` → refused by the git factory; `git:inspectCompanyFolder` → `refuse`
  (the folder belongs to a company without the shared folder); `skills:makePrivate` → success
  (every skill there is the member's own), `skills:publish` → refused (the way there is `skillShelf:publish`, `plugins.md` "The Skill shelf in the app"); `git:listFiles` /
  `git:grep` (探す, Cmd+P) read the disk (`electron/plain-search.ts`, git-search's caps; never
  `.git` / `.backups` / `.workspace` / `node_modules`). The renderer passes no folder to sync,
  automatic sync, download choices and private folders (their hooks stay idle) and hides their
  buttons. Test: `client/tests/ipc-company-without-folder.test.ts` (mutation-checked; the folder
  sits inside another repository there, so a missed guard would act on that one).
