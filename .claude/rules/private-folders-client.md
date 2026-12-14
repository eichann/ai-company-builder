---
paths:
  - "client/electron/sync/private-*.ts"
  - "client/electron/sync/path-check.ts"
  - "client/electron/sync/reserved-path.ts"
  - "client/electron/private-folders-api.ts"
  - "client/electron/private-read-guard.ts"
  - "client/electron/features/private-folders/**"
  - "client/shared/private-folder-*.ts"
  - "client/src/features/files/hooks/usePrivateFolders.ts"
  - "client/src/features/files/components/PrivateFolderHelp.tsx"
  - "client/src/features/files/components/NewFolderDialog.tsx"
  - "client/src/features/files/api.ts"
  - "client/tests/private-folder*"
  - "client/tests/sync/private-folders.test.ts"
---

# Private folders in the app (client sync, stage 3b)

Builds on the server contract in `private-folders.md` / `shared/types/private-folders.ts`.
Names never leak (owner decision B) applies here too: nothing the app commits to the company
repository, and nothing it shows to a non-reader, may name a private folder. Full text:
`docs/architecture/private-folders.md` (internal).

## Code

`sync/private-folders.ts` (scope cache, `.git/info/exclude` block, clone checks, `safeScopeDir`,
`cloneUrlAllowed`, `privateBackupsDir`), `sync/private-sync.ts` (prepare / place / read-only
sync), `sync/path-check.ts` (`POST …/paths/check`), `sync/reserved-path.ts` (`[RESERVED_PATH]`),
orchestration in `sync/git-sync.ts`; IPC `features/private-folders/` (`guards.ts` serves the
chat guards and the file-operation refusal). The renderer reaches them through
`src/features/files/api.ts`: `PrivateFolderReads` (the member's readable folders, who may
create where) and `PrivateFolderOutbound` (create one: the server makes its repository; only
people, never the chat). A 非公開 案件・プロジェクト (`records.md` "Private 案件・プロジェクト") uses the same
create from 「新しい〇〇にする」 and from an existing 案件's 「非公開にする」 (`src/features/tasks/api.ts`
`createPrivateBundleFolder`, `makeExistingBundlePrivate`) and changes its
参加者 on the 案件's card through `privateFolders:members` / `privateFolders:setMembers` (`GET` /
`PUT …/private-folders/:scopeId[/members]`, the server decides who may; the whole list is sent with
everyone else's editing kept, owners / admins never named: `src/features/records/participants.ts`).
`recordViews:card` reads the 参加者 with the card (the full list only when the server answers it).

## Model

- On disk a readable private folder is a full clone of its scope repository at its path inside
  the company checkout (also for a partial-clone member). The company repo ignores it through
  its own `.git/info/exclude` (managed block, NFC and NFD, `writePrivateExcludes`) — never the
  shared `.gitignore`, which would show the name to everyone.
- Cache: the last `/me/scopes` answer (readable folders only) in `.git/acb-private-scopes.json`
  (companyId, version, scopes, `pendingPublic`). Offline syncs and the chat's read-only check use
  it. Without any answer the cached one applies: nothing is deleted or handed over, and an
  existing `info/exclude` block is kept when the cache is missing.
- **The cache is one account's** (`owner`, `SyncDeps.owner`, security review 2026-12-13 #13): a list written for
  another account — or one with no owner — is never this account's at a sync: nothing in it is "gone", nothing deleted.
  Once the server answered, each of its folders this account may not read (a clone, its own history and unsynced work
  included) and each private backup holding a file outside the folders it reads are moved as they are **out of the
  company folder** to `<userData>/private-held/<digest of the checkout>/<time>/` (`heldForOtherAccountDir`,
  `SyncDeps.heldRoot`, `holdForOtherAccount` in `private-sync.ts`; across disks copied whole, then removed): nothing
  under an allowed root reaches it — neither the file IPC nor the AI's own reads —, never deleted. The list
  (`.git/acb-private-scopes.json`) and the managed lines of `.git/info/exclude` keep only what still stands in the
  checkout (still excluded, never staged); the whole list goes beside what was held (`private-list.json`; Codex review
  2026-12-13 round 2 #3).
- **Before a checkout is reachable** (opened again, set up from the selector, picked in the dialog: `main.ts`
  `beforeOpening`, before the setup rewrites the folder's git identity; Codex review 2026-12-13 #1 #3): an older app's
  list (no owner) gets one — the signed-in account when the folder's git identity is its email (`legacyOwnerIsMe`,
  `electron/account-scope.ts`), else `OWNER_BEFORE_UPDATE` —, and a list that is not this account's has every private
  folder and private backup held as above at once (`isolateCheckoutFor`); this account's sync clones again what it may
  read. Tests: `tests/sync/private-folders.test.ts` 「another account syncing the same folder…」, 「an older app's list
  (no owner)…」, `ipc-git.test.ts` 「git:setupCompanyRemote of a folder an older app used…」.
- A private folder is downloaded or not as a whole (no exclusions inside). It is excluded when it
  lies at or under an excluded folder. The settings tree lists readable ones under their parent
  (lock, 「非公開」, no size). Applying runs `applyPrivateFolderChoices` at once: an excluded
  clone is synced one last time and removed only when nothing is left unpushed (`removeExcludedClone`;
  a status git cannot give counts as "something left"). Files git does not show there — ignored ones:
  `.personal/` notes, `.env`, large files — first move to the private backups
  (`<ts>_private_excluded`, reason `private_folder_excluded`, OS files left out); the report says how
  many files (counted one by one), that they are in the 「バックアップ」 list and that they are not
  deleted automatically (`setAside`, `backupPath`): such a folder is never pruned by age
  (`isPrivateExcludedBackup`; it is the only copy). Losing access still removes it (owner decision Q1).
  If one cannot be moved, what moved goes back where its place is free (a copy-and-remove that
  stopped half-way leaves its part in the backup, which is removed only when it holds nothing of the
  member's) and the clone stays. The member is told the truth (`excludedCloneMessage`): nothing moved →
  「…移せなかったため、この PC から削除せずに残しました。何も削除していません。」; some in the backup (a
  half-way stop, a change or a failing check right before the removal) → how many are already there
  and where; a full disk (ENOSPC / EDQUOT) is said as such. The sentence names no folder; the sync's
  note adds the reader's own 『…』; the next sync tries again. Known gap: between the last check and
  the removal there is no await, but the check itself takes a moment, so a file written exactly then
  is removed with the clone. They were deleted silently before (code review
  2026-11-22). Scenarios: 「leaving the private folder out keeps the files it never shares…」, 「…when
  its never-shared files cannot be saved…」; unit `private-folders-sync.test.ts` (status failing; a move that stops half-way; a full disk; the
  last check failing).
- Backups go to `.git/acb-private-backups/` with the folder's path as prefix; dialogs and
  metadata use company-relative paths; messages say 「非公開フォルダのバックアップ」.

## Names the member may not use

Known only per path, from `POST /paths/check` (≤ 50 paths per request, 60 per minute). One
checker per app (`gitSync.pathChecker`, 5-minute cache) serves sync's hold-back, the app's file
operations (`fs:*` backstop; `privateFolders:reservedPathRefusal` for the file tree's new file /
新しいフォルダ… / rename / move) and the chat guard (`decideReservedWrite`). All ask for every
prefix; the first "not usable" one is named: 「『<prefix as typed>』というフォルダ名は使えません。別の名前にしてください。」.
`reservedFolderOf(companyId, rel, { file: true })` also asks the last segment as a file (only
the chat guard does today). Unknown answers (offline, error, older server) never block — the
server's `[RESERVED_PATH]` and sync's recovery are the safety net.

## Guards (keep them; tests in `client/tests/sync/private-folders.test.ts` unless noted)

- The company repo never tracks private content: after every `git add` there, anything under a
  private folder, `.backups/` or `.workspace/` (a link named so too: `shared/core/local-folders.ts`) is unstaged (index only) before committing. A
  shared `.gitignore` negation (`!評価/`, `!*`) outranks `info/exclude`, once staged the clone as
  a gitlink and blocked the reader's sync for good. Exclusion pathspecs cannot be used (git
  refuses an `add` naming an ignored path). `assertPrivacy` checks this in every harness world.
- Large-file scan and nested-repository detection skip readable private paths (the scan would
  name a file in the shared `.gitignore`, detection would ask about the clone); a nested repository at a reserved name moves whole to
  `.backups/<ts>_reserved_path/`. A large file inside a private folder is ignored in that scope
  repository's own `.gitignore`.
- `[RESERVED_PATH]` is resolved without a dialog and the files leave their place: before staging
  (`holdBackReservedPaths`: new folder prefixes of new paths, ≤ 50 per sync) or after a rejection
  (`untrackReservedPaths`: squash with the ancestor check, back up from the commit, `rm --cached`
  + delete, an exact move put back, commit with the fixed subject 「Sync from AI Company Builder」 — never the squashed
  commits' messages, which an AI may have written naming the folder (audit 2026-12-05 中18) —, push once) → `.backups/<ts>_reserved_path/` with
  `_metadata.json`; the server's reason lines are shown verbatim (since 2026-12-13 one generic line
  naming no folder, `RESERVED_PATH_GENERIC_REASON`; older servers' 『folder』 lines are still read). A second rejection →
  `errorType: 'reserved_path'`, no loop, no PENDING_PUSH. Left in place, the file would be
  rejected on every sync; ignored, it would silently never reach anyone.
- Placing, deleting or cloning a private folder first checks that every existing segment of its
  path is a real directory whose real path stays inside the company folder (`safeScopeDir`).
  Before the company pull, sync stops (`errorType: 'conflict'`, nothing changed) when
  `origin/main` has a file or symlink at a readable private folder or an ancestor. A teammate's
  symlink once made the pull delete the clone and the next placement clone outside the company.
- A clone URL must be the company server's (same scheme/host and clone path; never `-…` or
  `ext::`) and is passed after `--`: a forged `/me/scopes` must not send credentials elsewhere.
- At placement a folder at the path that is not a clone of the scope's URL (same URL or same
  server path) moves to the private backups (`<ts>_private_folder_existing`) first; an empty
  folder (OS files only) is reused. Never overwritten.

## Access changes

- **Gained** (new in `/me/scopes`): cloned at the next sync (the create dialog starts one).
- **Lost**: gone from `/me/scopes`, the company repo does not have it, and `paths/check` says
  "not usable" — or `/me/scopes` says "not a member" (404) while `/api/me` confirms the session.
  The clone is deleted **without a backup** (owner decision Q1), private backups included, with
  「このフォルダを見る権限がなくなったため、手元から削除しました（『…』）。同期していなかった変更も削除されています。」.
  Only on a fresh, definite answer; offline, failed checks or transient auth errors delete
  nothing (the folder waits in `pendingPublic`).
- **Made public** (gone from `/me/scopes`, the company repo has it): handed over only once
  company `origin/main` has the folder (fetched first). Unsynced edits go to the private backups
  (`<ts>_made_public`), then the inner `.git` and the scope's files are removed so the company
  pull checks the public version out.
- **Read-only viewer** (`canWrite: false`; pushes get 403): sync never commits there — it
  fetches, offers local edits back with the WRITE_DENIED dialog (member's version to the private
  backups, `<ts>_write_denied`) and resets the clone. Cancel → `errorType: 'write_denied'`.

## Companies without the shared company folder

No private folders: 「新しいフォルダ」 offers no 公開範囲 (one note: the folder stays on this PC),
the private-folder list is not loaded, and the server refuses creating one (`NO_COMPANY_FOLDER`).
A read-restricted place without git is a later decision.

## Notes

- `shared/package.json` is `"type": "module"` so tsx (harness) sees named exports of the shared
  contract the client imports directly.
- Private paths may appear in the member's local console log only; it is not sent anywhere.
- Deferred: exclusions / partial clone inside a private folder; moving a private folder.
- Nested-repository exclusions live in `.git/info/exclude` since 2026-10-24 (`sync-guards.md`),
  in their own managed block next to this one; neither writer touches the other's block. Inside
  a private folder's clone they go into the clone's own `.git/info/exclude`.
