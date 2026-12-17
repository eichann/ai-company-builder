---
paths:
  - "client/electron/write-guard.ts"
  - "client/electron/write-access-store.ts"
  - "client/electron/private-read-guard.ts"
  - "client/electron/agents/claude.ts"
  - "client/electron/features/private-folders/guards.ts"
  - "client/shared/write-access.ts"
  - "shared/core/write-access.ts"
  - "client/src/shared/hooks/useWriteAccess.ts"
  - "client/src/shared/ipc/write-access.ts"
  - "client/src/shared/ui/ReadOnlyBadge.tsx"
  - "server/src/routes/permissions.ts"
  - "client/tests/write-guard.test.ts"
  - "client/tests/write-access*.test.ts"
  - "client/tests/private-read-guard.test.ts"
  - "client/tests/rule-parity-write-access.test.ts"
  - "client/tests/step-deliverable-folder.test.ts"
---

# Chat write guard (what the AI may write)

The chat runs Claude Code in the member's checkout. Write permission is enforced at push
(`[WRITE_DENIED]`), so an AI edit in a read-only folder used to be rejected at sync and moved to
`.backups/` — "the AI's work vanished". The chat now refuses such edits before they run, and
tells the AI to ask the member instead of retrying. The server check and the sync recovery stay
the safety net. Full text: `docs/architecture/chat-and-agents.md` (internal).

## Where the answer comes from

- Server: `GET /api/companies/:companyId/me/write-access` → `{ version, role, all, scopes: [{
  path, write, private? }] }` (`writeAccessSummary`, `shared/core/permissions.ts`; ETag =
  version, `If-None-Match` → 304). The server resolves every rule subject (department rules
  included) into `write` per scope, so the app never evaluates a subject itself: released apps
  follow new subjects and membership changes on their next fetch. `all: true` for owner/admin or when nothing restricts the
  member; `private: true` marks a readable private folder; unreadable ones are omitted.
- Client: `evaluateWrite` (`shared/core/write-access.ts`, the same code the server uses) decides
  exactly like `resolveAccess` + the push gate: NFC, the deepest listed scope decides, and the
  spelling a disk folds it to (`diskKey`) must be writable too. Inside a readable private folder the folder part is
  taken in its stored spelling (on a case-insensitive disk `評価/CAFé/x` lands in the clone of
  `評価/café`); of two scopes that differ only in A–Z case, the one sorting first
  (`compareScopePaths`) decides, as the push check does (`foldScopePaths`).
- `client/electron/write-access-store.ts` caches it per company: fetched when a company opens,
  after every successful sync, and at each chat turn (3 s budget, cached answer on failure).
- Parity: `client/tests/rule-parity-write-access.test.ts` (seeded generated companies,
  `RULE_PARITY_SEEDS`, default 600) requires the chat guard's decision from `/me/write-access` +
  `/me/scopes` + `paths/check` to equal the push gate, `[RESERVED_PATH]` and the scope-repository
  gate, independent of scope order.

## The hook (`client/electron/write-guard.ts` + PreToolUse in `agents/claude.ts`)

- Denies `Write` / `Edit` / `MultiEdit` / `NotebookEdit`, and best-effort Bash `>` / `>>` / `&>`
  / `tee` to a literal path, whose target resolves inside the company root to a read-only
  folder, with a Japanese reason. Hooks run in every permission mode (bypass included) and for
  subagents. The api-key mode's `writeFile` / `executeCommand` use the same check.
- **A business plugin step's run or consultation** (`WriteGuard.writeArea`, owner decision
  2026-11-06; `plugin-steps.md` "The deliverable folder"): checked before everything else, every
  write — outside the company folder too — must land inside `<department>/.personal/<folder>/`
  (`insideDeliverableFolder`, `shared/core/plugin-step-runs.ts`: a visible top folder, `.personal`,
  the step's folder, something inside; NFC, A–Z folded), **both as written and where it resolves on
  disk** (`realpathSync` of the deepest existing part, links followed), so a link cannot lead out.
  Else guard reason `deliverable-folder` 「この手順では、AI がファイルを保存できるのは「（部署のフォルダ）
  /.personal/<folder>/」の中だけです…」. The only line for `.personal` (never synced: no server check
  behind it). Bash: literal redirect / `tee` targets as below; an automatic run has no shell at all.
  Test: `client/tests/step-deliverable-folder.test.ts` (mutation-checked).
- **A scheduled job's run** (`jobs.md` "The app's runner", B PR 5a-2): `writeArea` names the grant's place —
  `<place>/.personal/<folder>/<something>` (`insideDeliverableAt`, the place's segments compared as the disk folds
  them, as written and as resolved) — or `{ nowhere: true }` for a grant that writes nothing (every write refused,
  「この定期の仕事では、AI はファイルを保存できません。…」). `readArea` (only for such a run) holds Claude Code's
  Read / Glob / Grep to the grant's read paths or that area, as written and as resolved (a link cannot lead out);
  Glob and Grep must name a `path`, a Glob pattern may not start with `/` or climb with `..`. Guard reason
  `deliverable-folder` for both (the wire's list of reasons is unchanged). Test: `client/tests/job-runs.test.ts`
  (mutation-checked). **A set watch's run** (4b-4 PR5, `jobs.md` "The set watch" "The app runs it") narrows it twice:
  `writeArea.run` — null until `proposal_folder` made the run's folder (every write refused,
  `RUN_FOLDER_FIRST_MESSAGE`), then only `<place>/.personal/<folder>/<run>/…` as written and as resolved (read live: the
  area object is main's, so the guard built at the turn's start sees the folder once made) — and `writeArea.readOutside`,
  the one folder outside the company folder its file tools may read (the pinned Skills' copy in the app's data; as written
  and as resolved, so a link inside it leads nowhere; Claude Code gets it as `additionalDirectories`). With it, nothing in an
  agent folder of the company folder (`.claude/`, `.agents/`) is read, by a path, a Glob / Grep pattern or a search root that
  holds one; the run folder's mark `.acb-job.json` is never written. Test:
  `client/tests/job-set-watch-run.test.ts` (mutation-checked).
- **Git's own folder** (audit #5, 2026-12-05; `checkGitDir`, before every other check, the deliverable
  folder's included): a write inside a `.git` — at any depth (the company folder, a private folder's
  clone, `.workspace/`, outside the company), a file named `.git` (a gitfile points git elsewhere), any
  spelling a disk folds to it (`lookalikeKey`; Windows' trailing dots and spaces, an NTFS stream
  suffix `.git::$INDEX_ALLOCATION`, the NTFS short names `GIT~1` / `GI7EBA~1`), as written **and where
  it resolves on disk** (a link cannot lead in; a dangling link counts as its target: `realPathOf`) — is refused for
  **everyone**, owners and unknown access included: 「このファイル（…）は、同期の仕組み（.git）が使う場所の
  ため、AI は書き込めません。…」, guard reason `agent-config` (the wire's list is unchanged). Why: the
  app's git (sync) reads `.git/config` outside the agent's sandbox with the sync pass, so a line there
  (`core.fsmonitor`, a filter, an `include`, a remote URL) would run or send on the next sync. The
  api-key mode's `writeFile` and Claude Code's hook ask it even without a guard (none built, or
  building it failed: `decideGitDirWrite`). Bash beyond literal redirects (`cd x && … >`, `git
  config`, scripts) is not covered here: under 「AI の囲い」 enforce Claude Code's own sandbox refuses
  writes to `.git/config` and `.git/hooks` (its `allowGitConfig` is off by default; read in CLI
  2.1.334), and without the sandbox the AI's shell already runs as the member. The app's git also pins
  what it can (`sync-guards.md` "Git configuration"). Test: `client/tests/agent-git-dir.test.ts`
  (mutation-checked).
- Checked first, regardless of write access: a folder **not downloaded** on this computer
  (`WriteGuard.getNotDownloaded`) →
  「このフォルダ（コンテンツ/動画）はダウンロードしていないため、ここには保存できません。必要ならユーザーに設定でダウンロードしてもらってください。」
- AI instruction files (`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, and the
  `.md` files of `.claude/rules/`) are refused unless the
  member may change them (owner/admin; a manager inside their department), mirroring the push
  checker (`mayChangeInstructionFile`).
- Agent config (`.mcp.json`, `.claude/settings*.json`, `.claude/hooks/`, `.codex/`, and by default
  everything else in `.claude/` and `.agents/` that is neither a skill nor an instruction file:
  `isAgentConfig`, `shared/core/agent-config.ts`) is refused for anyone but owner/admin (guard
  reason `agent-config`, 「…会社のオーナーと管理者だけが変更できます」); unknown authority never
  blocks. The app's own file operations ask the same (`agentConfigRefusal`). Before 2026-11-05
  these edits ran and were caught at sync by the protected-config dialog. Tests:
  `client/tests/write-guard.test.ts`, `client/tests/skill-file-refusal.test.ts`.
- Skill files (everything under `.claude/skills|agents|commands` and `.agents/skills`, `shared/core/skill-files.ts`) are
  refused unless the member may change them (`mayChangeSkillFile`, guard reason `skill-file`):
  owner/admin; a manager inside their department; 「Skill を直せる人」 (`skillEditing` from
  `/me/capabilities`). Unknown authority or a server without `skillEditing` never blocks; neither
  `.workspace/`, `.personal/` nor a skill this member keeps private (`getPrivateSkills`: the lines of
  `.git/info/exclude`) is judged, since none of them is shared. The app's own file operations ask
  the same rule (`files-and-editor.md`). Tests: `client/tests/write-guard.test.ts`,
  `client/tests/skill-file-refusal.test.ts`. A native agent's system prompt says to write Skill
  files with its file tools (`skillFileInstruction`, owner decision 2026-11-16): its command
  sandbox keeps the shell out of `.claude/` (a python write → EPERM), and the AI took that for a
  missing right and told an owner it could not change their own private Skill.
- The company map (`records.md`): `.acb/types/` (type definitions) only for owners/admins
  (unknown authority never blocks; the push checker's rule), guard reason `type-definition`; and
  `decideRecordEdit` refuses Write / Edit / MultiEdit (and the api-key mode's writeFile) that put
  state & co. into a record file's frontmatter or change an existing record's id / type
  (`recordFileEditProblem`), guard reason `record-file` — the AI changes records only through
  its record tools. Tests: `client/tests/records-tools.test.ts`.
- External repositories go to `.workspace/` (never shared): Bash `git clone` / `gh repo clone`
  and a new `git init` whose target resolves inside the company folder outside `.workspace/<x>`
  are refused (`checkGitClone`; re-initialising the company folder itself is allowed), with a
  `.workspace/<name>` suggestion. The chat's system prompt says so first
  (`externalRepositoryInstruction`, also in api-key mode). Sync's nested-repository step is the
  safety net: such a repository is kept on that computer by default (`sync-guards.md`).
  Tests: `client/tests/write-guard.test.ts`.
- Private folders (`WriteGuard.getPrivateFolders`): creating something at a name the member may
  not use (`decideReservedWrite`, via sync's cached `paths/check`, the target asked as a file too)
  → 「『<what the AI typed>』というフォルダ名は使えません。別の名前にしてください。」; a write into a
  private folder the member may only read (`canWrite: false` from the cached `/me/scopes`) → the
  read-only message. Writable private folders follow `/me/write-access`.
- Private-read guard (`private-read-guard.ts`, pure; fed by the hooks in `agents/claude.ts` and
  `chat-server.ts`): once a conversation has *read* something inside a private folder (locally or
  via `company_read_file` / `company_search`), the app asks the member before the AI writes into
  a public place of the company or sends anything out (web, MCP, the app's 「Web で調べる」
  `mcp__acb_web__web_research`, whose question goes out — `web-research.md`). Best-effort by design (Bash it
  cannot parse, scripts, a resumed conversation can slip past); the server's `[RESERVED_PATH]`
  keeps private content out of the company repository either way.
  - Not public: private folders, `.workspace/`, `.backups/`, outside the company, and anything
    inside a `.personal/` at any depth (never synced, `[PERSONAL_PATH]`; NFC, A–Z-folded,
    lexical — `..` out of it is public again) except the `.gitignore` directly in it (shared).
    Bash asks nothing only when every literal redirect / `tee` target is such a place and
    nothing opaque is in the command (`cp`/`mv`/scripts/interpreters, `cd … >`, a write after a
    heredoc). The body of one heredoc fed to a data sink (`cat > .personal/x.md <<'EOF'`) is
    text, not commands: its words do not trigger a question.
  - Consent per conversation and kind (`write` = public places, `send` = web / MCP / Web で調べる /
    `curl`…): 許可 (`recordPrivateConsent`, in `PrivateReadState.consented`, main memory) stops
    that kind's questions for the rest of the conversation; the other kind still asks once. The
    member's confirm ends with 「許可すると、この会話ではこれ以降は確認しません。」 (not the AI's
    refusal). A new conversation, or one reopened after a restart / new chat
    (`forgetPrivateReads`), asks again. Tests: `client/tests/private-read-guard.test.ts`.
  - Carried over (とまり's finishing, I16c): a conversation made from consultations that read a private folder is
    marked every turn (`ChatServerConfig.carriesPrivateReads` → `carryPrivateReads`: `CARRIED_PRIVATE_READ`, a mark
    that names no folder, so no private file counts as read by it); a throw counts as carried. Test:
    `client/tests/tomari-finish.test.ts` 「the chat marks a conversation made from private reads…」.
  - Carried by reading another consultation (audit F17, 2026-12-17): a tool that hands another consultation's words
    to the AI — `search_consultations` (a memo's excerpt), `read_consultation` (memo or original), とまり's
    `tomari_handed_results` — reports that consultation (`onRead` → chat-server.ts `onConsultationRead`, through
    `NarrowedTurnContext.onConsultationRead` for a narrowed turn's own tools), and the one rule
    `carryFromConsultation` (private-read-guard.ts) carries the mark when that consultation is marked in this run or
    carries the mark itself, and otherwise whenever the member may read a private folder at all (unknown folders
    count as some: fails closed) — an unmarked consultation is never known to be clean (not opened since the app
    started, or reopened: the stored history keeps no tool inputs) — never for a member who reads none. Not covered
    (open, owner): the words とまり's AI writes into a consultation it hands work to or relays to, the 「渡した仕事の今」
    review question in とまり's prompt, and Codex turns (the guard has no Codex hook at all). `tomari_consultations_about` answers titles only and
    reports nothing. A new tool that reads another consultation's words reports too. Test:
    `client/tests/consultation-private-carry.test.ts` (the rule; every such tool by name, typed — mutation-checked).

## とまり's finishing held to its folder (`{ within }`)

A finishing とまり started without the member's press (`chat-and-agents.md` "A group's finishing", D-N5) writes only
inside its folder: `WriteArea { within }` (company-relative, never `''`), judged by `checkDeliverableFolder` as written
and where it resolves on disk (links followed; `.` / `..` refuse), message `withinMessage`. Its turn has no shell
(`ownTools: 'files'`), so the writes this guard cannot see (Bash beyond literal redirects) are not there to slip past it.
main.ts's `stepWriteArea` answers it from とまり's file (`finishingAnywhere`); a file that cannot be read gives no area
(the turn still has no shell). Until the member writes there themselves: a turn with their own words (redeemed marks;
never a relayed, app-sent or step message) lets it go from that turn on (`ChatServerConfig.ownWordsTurn` → the queue's
`memberSpoke`, `releasedAt` kept; owner 2026-12-04 夜) — no area, its shell back; its carried private-read mark stays.
Not for Codex: its sandbox's writable place is the whole working folder and this guard does not see its writes, so a
finishing on Codex never starts without the press. Tests: `client/tests/tomari-finish.test.ts` 「`within` holds every
write…」, 「the member's own words in a held finishing let it go…」, 「the chat asks to let go only on a turn with the
member's own words…」.

## Companies without the shared company folder (`WriteGuard.folderKind: 'none'`)

In the working folder of a company without the shared folder (`services/working-folders.ts`;
`sync.md` "Companies without the shared company folder") nothing reaches the push checker, so
`checkWritePath` makes only the app's own checks: the step's deliverable folder, agent config
(owner/admin only, as everywhere: what the AI loads and runs), what the company delivered
(`getShelfPaths`: a delivered Skill folder or rule file, as written or where it resolves, for every
role, even owners — guard reason `skill-file` / `instruction-file`, 「…AI は変更できません…」;
`plugins.md` "The Skill shelf in the app") and — in `decideToolWrite` — record
frontmatter. Bash beyond literal redirects and Codex are not covered, as everywhere: the next fetch
puts a changed file back. Instruction texts have no file to protect. Write access, not downloaded, private folders, the member's own instruction and skill
files, type definitions and the git clone / init rule are not judged there; `features/chat/server-config.ts`
builds that guard (no access, no private-folder view). `.claude/settings.json` / `.mcp.json` in such
a folder are the member's own, never shared. The renderer shows no 閲覧のみ there
(`useWriteAccess`). Git companies keep every check. Test: `client/tests/company-without-folder.test.ts`
(mutation-checked).

## Decisions and limits

- Claude Code permission deny rules (`disallowedTools: ['Edit(...)']`) are deliberately not used:
  deny beats allow, so a writable folder inside a read-only one cannot be expressed; matching is
  case/NFD-sensitive; and the provider ignores `disallowedTools` whenever `allowedTools` is set.
- Not covered: other Bash writes (`cp`, `mv`, `sed -i`, scripts, `cd x && … > y`) and Codex —
  also inside a person's step consultation (its deliverable folder holds the file tools and literal
  redirects; the automatic run has no shell).
  Unknown access (offline, server error) blocks nothing and is logged. Paths are judged
  lexically (no symlink resolution), except git's own folder and the deliverable folder, judged
  where they resolve too.
- Renderer: `useWriteAccess` + `ReadOnlyBadge` (Phosphor `Lock`, 閲覧のみ) in the file tree
  (where read-only starts) and above the open file. It reads the access through
  `src/shared/ipc/write-access.ts` (`WriteAccessReads`); a window without that API (preview
  pages) shows nothing read-only.
