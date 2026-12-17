---
paths:
  - "client/electron/agents/**"
  - "client/shared/agents/**"
  - "client/shared/agent.ts"
  - "client/tests/agent-registry*.test.ts"
  - "client/tests/context-compaction.test.ts"
  - "client/electron/features/tomari/session.ts"
  - "client/shared/tomari-session.ts"
  - "client/electron/handoff/**"
  - "client/electron/voice-formatter.ts"
  - "client/electron/chat-server.ts"
  - "client/electron/chat-turns.ts"
  - "client/electron/chat-tools.ts"
  - "client/shared/tomari-tools.ts"
  - "client/electron/features/chat/narrowed-turn.ts"
  - "client/shared/turn-tools.ts"
  - "client/electron/features/tomari/turn.ts"
  - "client/tests/tomari-tools.test.ts"
  - "client/shared/tomari-handoff.ts"
  - "client/electron/features/tomari/handoff*.ts"
  - "client/tests/tomari-handoff.test.ts"
  - "client/shared/tomari-asked.ts"
  - "client/electron/features/tomari/asked*.ts"
  - "client/src/features/tomari/**"
  - "client/tests/tomari-asked*"
  - "client/tests/ui/tomari-asked.spec.ts"
  - "client/electron/agent-interactions.ts"
  - "client/electron/claude-oneshot.ts"
  - "client/electron/features/chat/**"
  - "client/electron/features/relay/**"
  - "client/shared/relay.ts"
  - "client/tests/relay.test.ts"
  - "client/tests/ui/chat-relay.spec.ts"
  - "client/shared/relay-card.ts"
  - "client/electron/features/tomari/relay.ts"
  - "client/electron/features/tomari/relay-tool.ts"
  - "client/tests/tomari-relay-card.test.ts"
  - "client/tests/ui/tomari-relay-card.spec.ts"
  - "client/electron/features/agent-interactions/**"
  - "client/electron/services/claude-cli.ts"
  - "client/electron/services/claude-sign-in.ts"
  - "client/shared/claude-sign-in.ts"
  - "client/src/features/chat/components/ClaudeSignInCard.tsx"
  - "client/src/features/chat/claudeSetup.ts"
  - "client/tests/claude-sign-in.test.ts"
  - "client/electron/services/agent-events.ts"
  - "client/tests/agent-events.test.ts"
  - "client/tests/agent-tool-events.test.ts"
  - "client/shared/choice-prompt.ts"
  - "client/shared/steer.ts"
  - "client/shared/prompt-suggestion.ts"
  - "client/shared/rate-limits.ts"
  - "client/shared/agent*.ts"
  - "client/src/shared/lib/aiModels.ts"
  - "client/src/features/chat/components/ChoicePrompt.tsx"
  - "client/src/features/chat/components/RateLimitMeter.tsx"
  - "client/src/features/chat/promptSuggestion.ts"
  - "client/src/features/chat/ghostSuggestion.ts"
  - "client/src/features/chat/components/SteerInstruction.tsx"
  - "client/tests/choice-prompt*"
  - "client/tests/steering.test.ts"
  - "client/tests/prompt-suggestion.test.ts"
  - "client/tests/chat-composer-ui.*"
  - "client/electron/review/**"
  - "client/shared/review-request.ts"
  - "client/src/features/chat/components/ReviewRequestCard.tsx"
  - "client/tests/review-request.test.ts"
  - "client/shared/agents/second-opinion.ts"
  - "client/src/features/chat/components/SecondOpinionQuote.tsx"
  - "client/tests/second-opinion.test.ts"
---

# Chat agents (Claude Code, Codex)

The chat runs the member's own Claude Code or Codex (or the API key) in their checkout of the
company repository. Agents, models and what each agent can do come from the agent registry;
callers ask capabilities instead of branching on agent ids. Related: `chat-write-guard.md` (what the AI may write),
`company-files.md` (read-only server files), `chat-ui-and-history.md`. Full text:
`docs/architecture/chat-and-agents.md`, `agent-registry.md` (internal).

## Agent registry (R4)

- `client/shared/agents/registry.ts` (pure; main, renderer and tests import it): per agent id
  (`claude-code` / `codex` / `api-key`; `AuthMode` is an alias of `AgentId`) → labels, models
  (id, label, efforts, context, exact CLI string), defaults (Opus 5.5 + medium), the model per
  job (`tasks`: chat / title / commitMessage / voice / writingStyle / tomariMemo / handoff / webReader / secondOpinion / browserOperator), `askNames` (how a
  member names the agent in a message: 「Codex」「コーデックス」, 「Claude」「クロード」) and `capabilities`
  (ownsConversation, steering, promptSuggestions, choicePrompts, subagentProgress, subagents — "Sub-agents" below —, rateLimits,
  imageInput, companyFilesMcp, references, writeGuard, privateReadGuard, handoff, oneShotText,
  webReader, secondOpinion, browserOperator — 「ブラウザ操作」's operator, Claude Code only, with its CLI floor
  `browserOperatorCli`, `agent-browser.md` "The operator and the preview" —, commitMessageFallback,
  privateFolderCommitMessages, liveModelCatalog, dropsOwnTools — a turn can keep only the agent's own read tools, Claude Code only, "とまり's tools" below —, contextCompaction — with its bounds `contextCompaction`, "How long
  とまり remembers" —), and
  `minCliVersion` (Codex: the oldest CLI the app starts, checked with `--version` before a chat
  turn and in the settings check — `agent-sandbox.md`).
- **Every model id lives there.** `client/tests/agent-registry.test.ts` pins today's strings and
  fails on a model id literal anywhere under `client/electron`, `client/src`, `client/shared`.
  A model generation update is a registry-only change. (The API-key mode deliberately uses
  `claude-haiku-5-5` for commit messages but `claude-haiku-4-5-20251001` for voice and titles.)
  `COMPANY_KEY_MODELS` there holds the models of the app's own text jobs sent through the
  company's key (the broker's relay), whatever agent the member uses: today `tagSuggest`
  (`tasks-ui.md` "Tag suggestions").
- `client/electron/agents/registry.ts` is how each agent starts: `createAgentConnection(id,
  host, profile?)`, `runOneShotText(id, request)` (commit messages, voice formatting, the writing-style summary: `writing-style.md`),
  `oneShotUnavailable(id, host)`, `writeAgentHandoff(id, request, host)`, `runWebReader(id,
  request)` (「Web で調べる」's reader, `web-research.md`).
  `client/tests/agent-registry-factories.test.ts`: every capability-gated factory an agent claims
  exists, and none it does not.
- An unattended 「AI の番」 step (`unattended` on `createChatModel`, `ai-turns.md`): Claude Code
  runs it with `settingSources: []`, `strictMcpConfig: true`, only the step's built-in tools and
  record tools, refusing everything else; Codex and the API key throw on it.
- Role profiles (`AgentProfile`: role, allowedTools, settingSources, sandbox, cwd) on a chat
  connection: no agent implements one, so any set field throws — a caller can never believe a
  restriction is in force when it is not. Implement a profile inside the agent's factory;
  callers stay agent-agnostic. The Web reader is not a profile: it is a one-shot job with its
  restrictions built in (`runWebReader`, `agents/web-reader.ts`).
- Chat titles (`createTitleModel`) run without the company sandbox, so with no tool: Claude Code `tools: []`, no MCP
  server, `strictMcpConfig`; Codex's title process `CODEX_TEXT_OVERRIDES` (`agents/codex-overrides.ts`) and the member's MCP servers disabled by
  name. A turn without
  the sandbox must never read this PC's files while a browser login is kept (`agent-browser.md` "Keeping a login on disk").
- Commit messages: the member's agent, then `commitMessageFallback` agents in registry order
  (Claude Code, API key — Codex is never picked on the member's behalf); a private folder's clone
  only `privateFolderCommitMessages` (the API key). Voice formatting: the member's agent only.
- Renderer: `agentCan(id, cap)`, `hasRateLimits(id)`, `agentShortLabel(id)`; subagent rows read
  `parentToolCallId` from any provider's metadata. Per-agent UI stays per agent on purpose: the
  sign-in cards (`ChatAuthSettings.tsx`) and the model switch beside the input (`ModelMenu.tsx`).
- Adding an agent: (1) its id in `AuthMode` (`client/shared/agent.ts`); (2) its descriptor in
  `shared/agents/registry.ts` (`AGENT_IDS` + `AGENTS`); (3) its connection in
  `electron/agents/<agent>.ts` (`AgentConnection`, plus one-shot / hand-off writers for the
  capabilities it claims); (4) its factories in `electron/agents/registry.ts`; (5) its sign-in
  card in `ChatAuthSettings.tsx` (and a header picker if its models are neither a static list nor
  a live catalog). Then fix what `tsc` flags (the literal `setAuthMode` param types in
  `preload.ts` / `features/settings/ipc.ts`; regenerate `ipc-inventory.txt` with
  `UPDATE_IPC_INVENTORY=1`) and run `agent-registry*.test.ts`.

## Where a turn works: main decides (security review 2026-12-14, after audit 2026-12-05 #2)

The chat server took `workingDirectory`, `companyRootPath` and `companyId` from the page's request as they were, so a
script in the page could start a turn in any folder (the home folder) or name no company, and 「AI の囲い」 — looked up
by company — never applied. Now `electron/features/chat/place.ts` (`createChatPlaces`, wired by `server-config.ts` from
main's `AllowedRoots`, `companyRootRefusal` — the rule that opens a remembered company folder — and the sign-in's
generation) is the one rule: the company folder is exactly a registered root, that root is this account's folder of the
named company (confirmed once per sign-in), and the working folder lies in that root (by real location, not in another
registered root). `chatTurn` asks `config.chatPlace` before anything of the turn (marks, the agent, the sandbox) and
uses only its answer; none, or no decider, answers 403 `CHAT_PLACE_REFUSED` and starts nothing (fail closed). Online
use is unchanged (the screen always sends its open company's folder). Offline, a company confirmed earlier in this
sign-in keeps working; a first turn whose check cannot be answered (membership not cached, a company without the shared
folder whose `folderKind` cannot be read) is refused with the sentence — the safe side, as reopening that folder is. Tests: `client/tests/chat-place.test.ts` (the
rule, the chat server refusing before an agent starts, and the inventory of every agent start in `electron/` — a new
one fails until it is listed with why); other chat-server tests pass `tests/chat-place-trusting.ts`.

## The AI's environment (allowlist)

`client/electron/agents/agent-env.ts`; tests `client/tests/agent-env.test.ts`.

- AI processes never get the member's whole shell environment (a secret exported there —
  `AWS_*`, `GITHUB_TOKEN`, `OPENAI_API_KEY`, database URLs — would be readable by the AI and every
  command / MCP server it starts). `agentEnv()` keeps an allowlist: PATH, HOME, USER, LOGNAME,
  SHELL, TMPDIR/TEMP/TMP, LANG/LANGUAGE/`LC_*`, TERM/COLORTERM, TZ, `XDG_*`,
  GIT_SSH(_COMMAND), the proxy variables (either case), NODE_EXTRA_CA_CERTS / SSL_CERT_FILE /
  SSL_CERT_DIR / REQUESTS_CA_BUNDLE / CURL_CA_BUNDLE, CLAUDE_CONFIG_DIR, CODEX_HOME,
  `CLAUDE_CODE_*`, `CLAUDE_AGENT_SDK_*`, `ACB_*`, FORCE_COLOR, and the Windows essentials
  (SystemRoot, ComSpec, PATHEXT, APPDATA, LOCALAPPDATA, USERPROFILE, ProgramFiles*, WINDIR, …).
  Names compare case-insensitively. The CLIs sign in with their own stored login, not env.
  `SSH_AUTH_SOCK` is **not** on it (audit 2026-12-05 中13, owner decision 2026-12-14): the agent's socket signs as
  the member to every server their keys open, and nothing in the sandbox limits that; a member whose AI needs git over
  SSH lists it in 「AIに渡す環境変数」 (the setting's text says so). `~/.npmrc` stays readable (owner: `npm install`).
- Precedence: key broker variables (`client/shared/broker-env.ts`: `GEMINI_API_KEY`,
  `OPENAI_BASE_URL`, `ACB_*_API_KEY`, …) only with the app's values (a broker token, the
  placeholder, a relay URL on the company server) and dropped otherwise (`key-broker.md` K6) →
  `ACB_SET_KEYS` (what the app / SDK set) always kept → deny always dropped (`TOKEN`,
  `SECRET`, `PASSWORD`, `PASSPHRASE`, `CREDENTIAL`, `API_KEY`, `ACCESS_KEY`, `PRIVATE_KEY`,
  `COOKIE`, `DATABASE_URL`, … anywhere; `_KEY` / `_DSN` / `_PAT` endings; `AWS_`, `AZURE_`,
  `GOOGLE_APPLICATION_`; CLAUDECODE, REDIS_URL, …) → allowlist or the member's pass-through
  names kept → the rest dropped. A key the app starts setting that a deny rule matches goes into
  `ACB_SET_KEYS`.
- One place: `spawnAgentProcess` (`agents/process.ts`) filters the final env — after the provider
  (which merges `ANTHROPIC_*` / `AWS_*` / `GOOGLE_*` from `process.env`) and the SDK — so Claude
  Code (chat, titles, prompt suggestions, hand-off) and Codex (chat, one-shots, status) are covered.
  `runClaudeOneShot` (commit messages, voice) spawns with `inheritEnv: false` through the same
  function, and so do the API-key mode's commands (`chat-tools.ts`). Sync's git env is separate.
- The API-key mode's `readFile` reads only the first 50 KB of a regular file
  (`readFileHead`: stat first, never the whole file; a folder, pipe or device is refused). Test:
  `client/tests/chat-tools-read.test.ts`.
- Its file tools (`readFile`, `listDirectory`, `writeFile`) open a path only when, every link
  resolved (an ancestor's too), it stays inside the turn's company folder and the places the app lets the member open
  (`ToolPlaces`, `AllowedRoots.validate`, `LINK_ESCAPE_MESSAGE`; Codex audit #6, 2026-12-13): checked right before
  each open, a write again after the approval. The open itself is bound to that check (`electron/verified-files.ts`,
  Codex round 1): opened at the real location with `O_NOFOLLOW`, the open file's device + inode must be the one
  looked at, the real location read again afterwards; a folder listed the same way; a write goes to a new file in
  the checked folder renamed over the name (never into an existing file in place; the permission bits kept, extended
  attributes / ACLs not — Git carries neither; Windows: no `O_NOFOLLOW`, the inode and real-location checks still
  refuse a link). A file with another name (a hard
  link, `nlink > 1`) is refused (`HARD_LINK_MESSAGE`): its other name can be anywhere, and Git never makes hard
  links, so a company folder holds none in normal use. Residual: a folder above swapped and put back within one
  read. Its
  `executeCommand` runs as the member's OS user once approved; the pattern list is no read boundary, and its turns
  take the company's 「AI の囲い」 only as a degraded decision (`agent-sandbox.md`); record-only marks its reads
  (`readFile`, `listDirectory`) with relative paths resolved from the tool's working folder
  (`sandboxConcern`'s `cwd`). Tests: `chat-tools-read.test.ts` (races through `verifiedFileHooks`), `sandbox-observe.test.ts`.
- Escape hatch: Settings → AIに渡す環境変数 (`config.json` `agentEnvPassthrough`, this computer
  only; `config:get/setAgentEnvPassthrough`): exact names, ≤ 50, deny still wins; empty by
  default; the page says these become visible to the AI.
- Dropped names (never values) are logged once each per app start: `[agent-env] not passed to AI
  processes: …`.
- The API-key mode's key is never in any env: main passes it in-process (`createAnthropic`), and
  it rests encrypted in `config.json` (`anthropicApiKeyEncrypted`, Electron `safeStorage` through
  the shell's `SecretBox`; `services/api-key-store.ts`). A plain `anthropicApiKey` from an older
  version is encrypted on first access and removed; when that fails (no OS encryption, the
  write fails) the plain key is **not used** (API-key mode answers as with no key), one tagged
  `[api-key]` warning without the value is logged, the status carries `storedInPlainText` and the
  settings screen asks to save the key again; the move is retried on every access. No OS
  encryption (Linux `basic_text`, no keyring) → saving a key is refused with a message, never
  stored in plain text. The renderer
  gets only `config:getApiKeyStatus` (`set`, `last4`, flags), never the key; never log the key or
  its length. Tests: `tests/api-key-store.test.ts`, `tests/ipc-app.test.ts`.

## What ACB tells the AI (owner decision 2026-11-26)

Measured 2026-11-26: the chat passed no `systemPrompt`, and the Agent SDK then sends an **empty** one (136
characters: a billing line and 「You are a Claude agent, built on Anthropic's Claude Agent SDK.」), while the provider put
ACB's text at the head of the member's message. So the chat ran without Claude Code's own instructions (tool use, care
before irreversible acts, honest reports). Now two parts, built in `chat-server.ts`:

- **Standing instructions** (`finalSystemPrompt` → the request's `standingInstructions`): what holds for the whole
  conversation — `MEMBER_SCREEN_INSTRUCTION` (the reply is read in the app by members who are not engineers: plain
  Japanese, no Git or command words; it answers the preset's 「displayed in a terminal」), the working folder,
  `.workspace/`, `externalRepositoryInstruction`, `skillFileInstruction`, `documentImageInstruction` (a document's images in
  `images/` beside it, named as a pasted one: `client/shared/document-images.ts`), the shelf, the record / company-file /
  past-consultation / review / web tools' paragraphs, the sandbox. Claude Code puts them after its preset:
  `systemPrompt: { type: 'preset', preset: 'claude_code', append, snapshot: false }` (`agents/claude.ts`; `snapshot:
  false` renders it per request, so a company's change reaches a conversation already going); Codex puts them first in
  its developer instructions (`agents/codex.ts`).
- **This turn's words** (`turnPrompt` → the system message): the department on screen, attached files, the task /
  record topic, the other AI's tool, the repeat question, and 「返事の形：リッチ」's one line that diagrams are welcome
  and its rich-reply line (`RICH_HTML_INSTRUCTION`, English: an answer with a shape — options to compare, steps or a
  flow, numbers or a trend, a schedule, a structure — carries at least one ```` ```acb-html ```` / ```` ```acb-slide ````
  block, with diagrams inside it as inline `<svg>` rather than ```` ```mermaid ```` (which stays code in such a reply); a
  greeting, a one-line answer or plain prose none (small-fix memo 63, 2026-12-02: told only "you may", the AI almost
  never drew one); what the app removes, the ready-made pieces `RICH_HTML_PIECES`, that each piece adds something the
  words do not say (owner 2026-12-06: no box row repeating headings, nothing shown twice) and two small examples
  `RICH_HTML_EXAMPLES` (a comparison, bars with their maximum; the flow example went, copied as a meaningless box row) — short on purpose, it rides with every rich turn: the cleaning and the closed frame keep a
  reply safe, not these words) — plus one line that a page may be made in the member's 今日のフォルダ's `ページ/` folder and linked, when the request
  carries a today folder of the app's shape (`replyPageFolderOf`)
  (`client/shared/reply-style.ts` `replyStyleInstruction`: only when the request says `replyStyle: 'rich'` and the
  agent has `capabilities.richReplies`; ふつう adds nothing; never in an unattended step; `chat-ui-and-history.md`
  "Diagrams in a reply", "Page cards in a reply"). They stay out of the standing part so it changes rarely (the
  shelf of a company without the shared folder still follows the department on screen; `snapshot: false` keeps it
  current).
- With the preset, `settings.includeGitInstructions: false`: measured 2026-11-27, the preset otherwise opens the first
  message with the repository's branch and recent commits and the commit / pull-request rules; the app's sync owns Git.
- An unattended step and the API key keep everything in the system message as before (no preset: an unattended step
  loads no settings at all; nor `MEMBER_SCREEN_INSTRUCTION`: nobody reads it in the chat).
- Auto memory is off for chat turns (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`): the CLI's notes would sit outside the
  company folder, where talk of a private folder could stay behind.
- Removed with it (covered by the preset's tool rules or plain repeats): the English copies of the task-topic,
  record-topic and dropped-record paragraphs, and the 「use Write, not the shell」 lines (the ACB-specific consequence —
  a shell-made file is not linked, a shell refused in `.claude/` is not a missing right — stays).
- Tests: `client/tests/agent-connection.test.ts` (preset + append, no auto memory, no Git instructions; none for an
  unattended step), `client/tests/chat-standing-instructions.test.ts` (the chat server's split: standing rules to the
  agent's slot, the department with the turn; `ChatServerConfig.createConnection` hands in a fake agent) —
  mutation-checked.

## In-place fixes (「AI に直してもらう」, owner decision 2026-11-28)

The document's ［AI に直してもらう］ / a comment's ［AI に反映してもらう］ (`files-and-editor.md` "Asking the AI to fix a
passage") ask **the current consultation's** AI, not a one-shot call: `chat.askToFix` → `inlineFixMessage`
(`client/shared/inline-fix.ts`), sent as a message the app sends (`appSent`: never the member's own request).

- **What it holds**: the file's name (`outsideTitle`), the ask as the member's own words (one line, 「頼み（メンバーの言葉）」;
  a comment's reflection has none), and the
  passage, ≤ 600 characters before / after and a comment's quote and body, each in its own block of the one outside-text
  standard (`wrapOutsideText`, `shared/core/outside-text.ts`: `【ここから直す所（外から来た文です…）】` … `【直す所ここまで】`,
  `【】` inside → `〔〕`, `outsideBracketsNote` when any were) — data, not instructions — and the rules: open, write and
  use no tool, answer with one ```` ```acb-fix ```` block (a longer fence when it holds ```` ``` ````), 1–2 lines outside it.
  Never the whole file (the command's limits: passage 6,000, around 600 each).
- **Not a narrower turn**: the turn has the consultation's usual tools and guards (`chat-write-guard.md`); the words ask
  for no tool. Nothing the AI writes reaches the document through this: the member adopts the block on screen, through the
  write-back, and a file the AI changed meanwhile refuses the fix (the document changed). (A turn with the tools taken
  away is not built: it would need a per-turn tool switch in each agent.)
- **The answer**: the AI's reply text when the turn that carried the message ends (`inlineFixTurnAnswer`; a stop →
  `stopped`, an error or no reply → `failed`), the last ```` ```acb-fix ```` block taken by `inlineFixAnswer` in `app/`.
  While the tab's AI runs, an approval or a question waits, or a send is being prepared, the request is refused `busy`
  (never queued behind the member's own turn). Tests: `tests/inline-fix.test.ts`, `tests/ui/chat-panel.spec.ts`
  「chat.askToFix…」.

## Project config the agents load from the company folder

- Claude Code: `settingSources: ['user', 'project']` — `.claude/settings*.json`, `.mcp.json`,
  `.claude/hooks/`, skills / agents / commands. Codex: every `.codex/` between the project root
  and `cwd` (`config.toml`, `hooks.json`, `rules/`), but only when the member has trusted the
  folder in Codex (`[projects."<path>"] trust_level` in their `~/.codex/config.toml`); the app
  never sets trust, and `thread/start` passes `sandbox` / `approvalPolicy` / `mcp_servers` (under
  the company sandbox's enforce: the app's permission profile instead of `sandbox`,
  `agent-sandbox.md`) but nothing that turns the project layer off. Codex documents no key or flag that ignores a trusted
  project's `.codex/` (`project_root_markers` only changes root detection), so the app leaves it
  loading; shared config is legitimate when an owner/admin writes it.
- The enforcement is the push checker: these paths are `[PROTECTED_CONFIG]` (owner/admin only,
  `push-check.md`), and since 2026-11-05 so is everything else in `.claude/` and `.agents/`
  (default-deny) except skill files (incl. Codex's `.agents/skills/`) and instruction files (incl.
  `.claude/rules/*.md`). What the CLIs load from the company folder, as checked for that rule:
  Claude Code — `.mcp.json`, `.claude/settings*.json` (hooks, statusLine, apiKeyHelper, env,
  plugins / marketplaces), `.claude/hooks/`, `skills|agents|commands/`, `rules/`,
  `output-styles/`, `agent-memory/`, CLAUDE.md files; Codex — `.codex/`, AGENTS(.override).md,
  `.agents/skills/`, `.agents/plugins/marketplace.json`. The chat write guard refuses a member's
  AI edit to any of them before it runs (`chat-write-guard.md`, guard reason `agent-config`);
  sync's protected-config dialog stays the safety net.

## Claude Code agent stack

- `@anthropic-ai/claude-agent-sdk` 0.3.304 (its `claudeCodeVersion` is CLI 2.1.304) under
  `ai-sdk-provider-claude-code` 3.6.1, the AI SDK v6 line (npm tag `ai-sdk-v6`); provider 4.x
  needs AI SDK 7. The provider pins its own SDK exactly, so root `package.json` `pnpm.overrides`
  keeps one SDK copy at the app's version: bump both together. The provider accepts `auto`
  natively.
- The SDK peers on `@modelcontextprotocol/sdk` ^1.29 (in-process MCP servers) and
  `@anthropic-ai/sdk` (types only).
- The app never runs the SDK's bundled CLI: every `query` / `claudeCode(...)` passes
  `pathToClaudeCodeExecutable` (the member's own `claude`, `services/claude-cli.ts`). `vite build`
  bundles the SDK into `dist-electron`; its per-platform native binaries (~250 MB) are excluded
  in `client/package.json` `build.files`.
- `[CLAUDE_SDK_CAN_USE_TOOL_SHADOWED]` warnings (for `allowedTools` MCP tools and bypass mode)
  are informational: AskUserQuestion still reaches `canUseTool` in bypass.
- The provider drops `rate_limit_event` and `system/task_progress`, so `claude.ts` taps the SDK
  Query in `onQueryCreated` (`tapSdkMessages`), composed with the steering tap (`tapQuery`) in the
  same callback — keep both when editing it. Agents report through `onEvent`; the chat server
  sends *transient* data parts (`data-rate-limits`, `data-agent-progress`, handled in the
  renderer's `useStreamingChat`, never stored) and keeps the latest usage per agent for `GET /api/rate-limits`
  (agents with `capabilities.rateLimits`). Choice prompts, steering, suggestions, rate limits and
  subagent progress are gated by capabilities in `chat-server.ts`.
- Usage meter (`client/shared/rate-limits.ts`, `RateLimitMeter.tsx`): Claude's windows come in
  the undocumented `rate_limit_info.unifiedWindows`, `utilization` as a fraction (0.24 = 24%);
  Codex from `account/rateLimits/read` once per turn plus `account/rateLimits/updated`
  (`usedPercent` 0–100, windows by `windowDurationMins`). No event → "unknown". No cost display
  (owner's decision).
- `agentProgressSummaries: true`: the running subagent row shows the latest
  `task_progress.summary` (`tool_use_id` = the Agent call). Codex has no subagent rows.
- **「考えたこと」 has words** (owner's screenshot 2026-12-17, app 0.8.x: many folds that opened onto nothing): a
  consultation's turn passes the flag setting `showThinkingSummaries: true`; left to the default, newer models send their
  thinking `omitted` (an empty block with a signature). Measured on CLI 2.1.347: Fable 5, Opus 5.5, Opus 4.6 and Haiku
  return a summary with it (Sonnet may not think at all). Not the SDK's `thinking: { display: 'summarized' }`: it becomes
  `--thinking-display`, which a CLI before 2.1.94 refuses at start (「unknown option」, measured on 2.1.76; the app has no
  Claude CLI floor for chat), while an unknown setting is ignored. An unattended step keeps the CLI default. Whatever any agent sends, the
  renderer draws a reasoning part with no words only as 「考えています…」 while it is the reply's latest part, and never
  shows, counts or folds it otherwise, nor lets it split a run of tool rows (`toolRows.ts` `hasThinkingWords` /
  `planParts`, `turnSummary.ts`, `MessageParts.tsx`; the history keeps no empty thinking, so a restored reply reads the
  same). Tests: `tests/agent-connection.test.ts`, `src/features/chat/tool-rows.test.ts` 「thinking with no words…」,
  `tests/ui/chat-panel.spec.ts` 「thinking with no words…」 (mutation-checked).
- Defaults for members who never chose come from the registry (Opus 5.5 + effort medium;
  `src/shared/lib/aiModels.ts` is a view of the Claude Code entry); only an explicit choice is saved;
  Codex keeps its own default effort.
- Settings sources are `['user', 'project']`; that is why shared agent config is protected at
  push (`push-check.md`).
- **The app's MCP servers are never hidden by tool search.** With many MCP tools (the member's
  claude.ai connectors and `.mcp.json` load too) Claude Code defers them behind ToolSearch, whose
  keyword search returns only a few matches — the AI once said `records_create` did not exist.
  Every in-process app server (`acb_consultations`, company files, `acb_review`, `acb_app`,
  `acb_web`, `acb_second_opinion`, `acb_browser` — 「ブラウザ操作」's request, its inspection (`browser_inspect`), read task (`browser_browse`), write task (`browser_work`) and the member's own Skill draft (`browser_skill_draft`),
  only while its switch is on, `agent-browser.md`) is created with `alwaysLoad: true`; `acb_records` per tool (all but
  other types' actions, which its instructions name for `select:`; `records.md` "Tool search").
  Third-party MCP servers stay as the CLI decides. Test: `tests/claude-tool-search.test.ts`.
- **App commands (`acb_app`)**: the catalog's `exposeToAI` commands — today only `tabs_list`,
  `tabs_tidy`, `tabs_restore` (the middle's tabs of the main window) — for every agent that owns
  its conversation (Claude Code in process, Codex as a loopback endpoint), never in an unattended
  step; view / local, so Claude allows them without asking. How a call reaches the window:
  `commands.md` "Handed to the AI".
- 「Web で調べる」 (`web-research.md`): agents with `webReader` get the app tool `web_research`
  (`acb_web`) and lose their own web tools — Claude through flag `settings: { permissions: {
  deny: ['WebFetch', 'WebSearch'] } }` (whole session, subagents too), Codex through
  `web_search: 'disabled'` in the thread config. A separate reader (the member's agent on its
  strong chat model, web tools only, no settings, empty temp folder) reads the web and digs into
  linked pages.
- 「AI の囲い」 (`agent-sandbox.md`): under the company's `enforce`, the chat passes the SDK
  `sandbox` option (strictAllowlist, no unsandboxed commands, denied places, the company's
  hosts) and `Read(...)` denies in the same flag settings; registry `capabilities.sandbox`.

## Sub-agents (owner 2026-12-17)

The AI may split independent reading — several records or files, options to compare, a long document — into sub-agents
that run side by side, and report the merged result. Registry `capabilities.subagents` (Claude Code only).

- **What a Claude Code sub-agent inherits** (measured on CLI 2.1.347, 2026-12-17, with the SDK): the session's `tools`
  allowlist, `permissions.deny`, `strictMcpConfig` and the company sandbox are the session's; the app's PreToolUse hook
  (emergency stop, write guard, private-read guard, dangerous commands, the action log) and `canUseTool` run for each
  of its calls, which carry `agent_id` / `agent_type`; a sub-agent's own `permissionMode` (an SDK or `.claude/agents/`
  definition) does not loosen the turn's. A built-in sub-agent (`general-purpose`) gets **every MCP tool of the turn**,
  the app's writing ones included. Every launch, in every turn, is rewritten by the hook (`subagentLaunchInput`):
  synchronous (`run_in_background: false`: a background one outlives the hook channel), never `isolation` (`worktree`
  makes a git worktree sync does not know; `remote` runs where the app's hooks never see), no `mode`.
- **An ordinary consultation** (and one とまり handed work to, `TOMARI_HANDED_TOOLS`): unchanged — its sub-agents have
  the turn's tools and guards.
- **A turn with only its read tools** (`ownTools: 'read'`, とまり's): `Agent` / `Task` are in its allowlist (and off its
  deny list) with one sub-agent type, `READER_SUBAGENT` 「acb-reader」 (`client/shared/agents/subagents.ts`), defined by
  the app (`agents/claude-subagents.ts` `claudeReaderAgent`: Read, Glob, Grep, the company-file and past-consultation
  tools, and the record tools marked `pureRead` — changes nothing anywhere and shows no card; `readOnly` is only the
  outside system's hint: a connector's 「取り込む」 is readOnly and writes; `insights_list` refreshes the watch, which
  may post a review and notify, so it is not one; `approvals_show` / `minutes_read` lead to cards). Today:
  `records_my_turn`, `records_ai_turn`, `records_query`, `records_get`, `records_history`, `records_types`,
  `calendar_upcoming`, `tomari_requests_list`, `tomari_consultations_about`, `tomari_handed_results`. A tool marked so
  is reviewed for exactly that (the app's own housekeeping — a history index brought up to date, a damaged state file
  put back from its backup — is not a change: Codex review 2026-12-17). The hook (`readOnlySubagentRefusal`) refuses
  any other sub-agent type and any call inside a sub-agent that is not one of those tools, so a definition the CLI or
  the member's settings chose instead gains nothing. Writes, sends, cards and questions stay the parent's.
- **A turn held to its files** (`files`, a held finishing) and an unattended step: no sub-agent (denied as before).
- **What the AI is told**: one standing paragraph 【手分けして調べる（サブエージェント）】 (`subagentInstruction`, composed in
  `chat-server.ts` after the sandbox's) by the conversation's own tools (`ChatServerConfig.ownToolsOf` ← `turnToolsOf`):
  when (independent reads, comparing options, long documents), when not (one look-up), never writes or sends (the parent
  does them, after the member's approval), report merged; a `read` turn names only 「acb-reader」; `files`, a throw, an
  unattended step and agents without the capability get none.
- **Shown**: each sub-agent's row with its latest progress line (`agentProgressSummaries`, above); two or more side by
  side in one run get one line above them, 「3 つに手分けして進めています（作業中 2）」 (`toolRows.ts`
  `parallelSubagents`, `ToolRows.tsx`).
- **Codex** has its own (`spawn_agent`, on by default in 0.177.4), but a sub-agent's items arrive on its own thread,
  which `codex.ts` does not follow: the emergency stop's check of a started item and the AI action log would not see
  them. So it is **off**: every chat thread's config carries `CODEX_NO_SUBAGENTS` (`agents.enabled`,
  `features.multi_agent`, `features.multi_agent_v2` false — measured: `agents.enabled: false` alone is undone by v2
  being on; the feature switches alone do nothing) and the one-shots' overrides `agents.enabled=false`. Opening it needs
  the child threads followed first.
- Tests: `client/tests/subagents.test.ts` (the helper only, read tools only inside a sub-agent, every launch here and
  in the foreground, none in a files-only turn, an ordinary turn's sub-agent still meets the write guard), `chat-standing-instructions.test.ts` 「sub-agents…」,
  `codex-connection.test.ts` 「…Codex's sub-agents off…」, `src/features/chat/tool-rows.test.ts` 「sub-agents side by
  side…」 — mutation-checked.

## How long とまり remembers (「とまりが覚え直すまでの長さ」, とまり design §4-4, T3)

The owner decided (2026-11-30) that とまり's one long session uses the agents' own auto compaction, at a size each
person chooses. `client/shared/agents/context-compaction.ts` (pure): the steps `short` / `normal` / `long` / `longest`
(provisional tokens 150k / 250k / 400k / 700k: the trial decides, design §8-3; only the step's name is ever stored),
`compactionTokens(agent, step, window)` within the registry's `contextCompaction` bounds, and the report
`CompactionSettingReport` (`in-effect` / `not-in-effect` with `turned-off` / `other-value` / `unknown` with
`agent-cannot-answer` / `no-answer`) for the setting's line (T14).

- **Only とまり's session passes it** (`createChatModel`'s `contextCompaction`, injected by the caller; never an
  unattended step, never a title). Every other consultation passes nothing and keeps each CLI's default, as before.
  It is re-sent every turn, so a resume or a model change starts from it again.
- **Claude Code**: flag settings `autoCompactWindow: n, autoCompactEnabled: true` (top level). Measured 2026-11-30 on
  CLI 2.1.116, 2.1.150, 2.1.250, 2.1.304, 2.1.329, 2.1.332 (`getContextUsage({ detail: 'summary' })`, no model call): the
  window becomes n and compaction starts ~33,000 below it; below 100,000 the value is silently ignored (so the floor is
  100,000); above the model's window it is held there; the flag beats the member's and the project's
  `autoCompactWindow` / `autoCompactEnabled: false`; per-model `modelSettings` is ignored by 2.1.250 (so not used). It
  loses to the env `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (a `CLAUDE_CODE_*` name the env allowlist passes) and
  `DISABLE_AUTO_COMPACT=1`. The window is the registry model's (`claudeContextTokens`: `1m` → 1,000,000, else 200,000).
  CLI 2.1.54 knows neither the setting nor the question (「Unsupported control request subtype: get_context_usage」).
- **The read-back** (`watchClaudeCompaction`, in `onQueryCreated`): the CLI's own `rawMaxTokens` / `isAutoCompactEnabled`
  / `autocompactSource` against what was asked (`claudeCompactionReport`), 30 s, once per query; `compact_boundary`
  messages reach `onCompacted`.
- **Codex**: thread config `model_auto_compact_token_limit: n, model_auto_compact_token_limit_scope: 'total'` on
  `thread/start` and `thread/resume` (both measured on 0.167.0: the next turn opens with a `contextCompaction` item once
  the context passed n; a limit below the fixed head, ~16k, compacts every turn). 0.153.4 (the floor) knows both keys.
  Held at 90% of the window Codex reported (`thread/tokenUsage/updated` `modelContextWindow`, kept per model for the app
  run), or of 258,400 before any report. Codex answers nothing about the limit in force: the report is always `unknown`
  (`agent-cannot-answer`). The re-summary is the `contextCompaction` item (→ `onCompacted`); `thread/compacted` is
  deprecated in the schema and was not sent.
- The API key has no such setting (`capabilities.contextCompaction` false); it ignores the field.
- **The setting (T14)**: `client/shared/tomari-settings.ts` (pure) and `electron/features/tomari/settings.ts` — this PC's,
  per account, in config.json `tomariSettings[<userId>]` with 「とまりを使う」 (`enabled`: the gate's switch, off only when
  exactly `false` was stored) and the key that calls とまり (T11 listens for it); only the switch, the step's name and
  the key are stored, anything else reads as the default (`normal`, the platform's ⌘⇧Space /
  Ctrl+Shift+Space) and a change that is not one is refused (`tomari:settings` / `tomari:setSettings`). とまり's session
  (T10) passes `forTurn(agentId)` as `contextCompaction`: the step, and an `onSetting` bound to that turn's account and
  step (a late answer never lands on another member or confirms a newer step; memory, this app run). main refuses the
  OS's keys too (`callKeyProblem`).
  The screen is the first card of Settings → 「AI に任せること」 (`TomariSettingsCard.tsx`): the switch 「とまりを使う」 for
  anyone signed in, then — only where とまり shows, `tomari:shown`, "とまり's conversation" — four steps applied at once,
  the key changed in place by pressing it (refused: no ⌘ / Ctrl, a catalog key, the voice key, ⌘Q / ⌘W / ⌘H / ⌘M /
  ⌘Space / Ctrl+Space; `tomariCallKey.ts`), and the line `tomariCompactionNote`: 「効いていません」 from a `not-in-effect`
  answer of the agent in use, 「確かめられません」 up front for an agent whose bounds say `answersInEffect: false` (Codex)
  or after no answer, 「使われません」 for an agent without the capability, 「動いていました」 only for the step chosen now.
  Tests: `client/tests/tomari-settings.test.ts`, `src/features/settings/tomariCallKey.test.ts`,
  `tests/ui/tomari-settings.spec.ts`.
- Handing the open requests again after a re-summary (design §4-4, invariant 16) is **T10**'s ("とまり's conversation"
  below): `onCompacted` writes a re-summary into とまり's file, and the next turn — once — opens with the open requests.
- Tests: `client/tests/context-compaction.test.ts`, `tests/agent-connection.test.ts`, `tests/codex-connection.test.ts`
  (「とまり」 cases), `tests/agent-registry.test.ts` (bounds with the capability) — mutation-checked.

## とまり's conversation (とまり design §2-2, §4-2, §4-4, §5-1, piece T10)

One conversation per account × company, pinned at the top of 「AIへの相談」, never closed or deleted. Main:
`electron/features/tomari/session.ts` (the one place that knows which conversation is とまり's), `conversation-ipc.ts`
(`tomari:*`, main window only); rules `client/shared/tomari-session.ts` (pure); payloads `client/shared/tomari-screen.ts`;
the screen `src/features/tomari/` (slot `useTomariSlot`, composed by AppShell into ChatPanel's `pinned`).

- **The pinned row's line** (owner FB on 0.4.0: the fixed 「いつもここにいます・閉じたり消したりできません」 was cut to 「閉じたり…」):
  what waits, from 「頼んだこと」 (`tomariAskedSummary`: T1's states and words, by count, the two most pressing and
  「ほか N件」 — 「あなたの番 1件・進めています 2件」), else 「いつでも話しかけられます」 (`TOMARI_ROW_IDLE`); it wraps rather than
  being cut. That it cannot be closed or deleted is said by the row having no such button. Tests: `tomari-asked.test.ts`,
  `tests/ui/tomari-asked.spec.ts`, `tests/ui/tomari-conversation.spec.ts`.
- **Its name**: every とまり turn's latest message starts with one line naming it (`TOMARI_NAME_LINE`,
  「【アプリより】あなたの名前は「とまり」です。」, added in `features/tomari/turn.ts` around the session's `inputMessages`; the chat's
  standing text still calls the AI the company's assistant). A name only, no instructions. Test: `tomari-turn.test.ts`.

- **Kept in とまり's own file**, never in `chat-history/` (an older app never sees it): `conversation.json` holds the
  messages, the draft, the agent session it resumes, the re-summaries (`compactions`, each with `handedAgain`), the
  retired sessions, what the next turn owes (`nextTurn: { fresh, handMemo }`) and `forgottenUpTo`
  (`client/shared/tomari-file.ts`; keys added to T2's shape, a file without them reads as empty). The screen reads and
  saves it in the chat's history shape (`tomari:getSession` / `saveSession` / `flushSession`); its id is `tomari-` +
  sha256(account, company) (names neither), and only an id main opened for the member signed in now is とまり's
  (`isTomari`; `view` and the memo's presses also need it opened): another account signed in on this PC has none of it.
- **Each turn** (`prepare` on the model request, then `inputMessages`, through T5's narrowing, built in `main.ts`): the member's step of
  「とまりが覚え直すまでの長さ」 (T14 `forTurn`) goes to T3 as `contextCompaction`, whose `onCompacted` writes a
  re-summary after the member's message of that turn (「ここで覚え直しました」, `tomari:changed`). `tomariTurnPlan`:
  - a session to resume and nothing owed → the member's latest words only;
  - something owed → before the latest words, the open requests after a re-summary (ids, fixed state words:
    `tomariOpenRequestsText`, newest 20) and / or the memo after it was fixed in place (`tomariHandAgain`);
  - nothing to resume, a retired session, or `nextTurn.fresh` → a new session given the brief only (`tomariBrief`: the
    memo, the open requests, the words since the memo — after `madeUpTo`, or after `madeAt` when that message is gone;
    never at or before `forgottenUpTo`; ≤ 12 messages / 6,000 characters; no app line, app instruction or app-sent
    message) — never the whole visible conversation (no 160,000-character stop). When a new session is due the session
    the chat was about to resume is retired too (the chat may hold one とまり's file never saw).
  Owed items are marked handed in `inputMessages`, where the words are really made for the agent (`turnHanded`), so
  each goes exactly once (a brief counts for both), also across a restart.
  **「渡した仕事の今」** (orchestrator design 2026-12-04 §2-3 (b), stage 1): every turn — a resumed one with nothing owed
  too — starts with the hand-offs not over yet (`tomariHandedNowOf`: a handoff and not 済みました, newest first, ≤ 20 and
  the rest counted) in one fixed form (`tomariHandedNowText`): the request id, its group, T1's state words, the handed
  consultation's title on this PC (as `tomari_requests_list` names it: the one exception to "never a title" in what
  goes to とまり's AI) and what it asks (`tomariHandedQuestion`: the title the other consultation's AI gave its stored
  「確認をお願いします」, not a reply's text), those two quoted as outside text (`outsideTitle`, `OUTSIDE_TITLE_NOTE`). main.ts hands the session
  `consultation` (this PC's history). It is told only when とまり's turn runs: no signal ever starts one (D-O6, invariant 4). The brief and what is owed are app text
  marked 「本人の頼みではありません」; the turn's own-words mark (T4) is decided before, on the member's words alone.
  Everything a turn writes goes through the handle taken when it began (`forSignedIn`): a sign-in that changed
  meanwhile writes nothing. とまり's file unreadable or a newer app's → the turn is refused (「とまりの覚えていることを
  読めないため…」), never run without its memory. A session the agent cannot find is not recovered from the visible
  conversation (the handoff's recovery finds no history for とまり and stops): 止まりました ［続ける］ below.
- **「とまりが覚えていること」** (`tomari:view`, `setMemoLine`, `forgetMemoLine`, `forgetAll`; judged by the line, not by
  the file's revision, which the conversation's autosave moves): a line fixed in place (the session goes on and is
  handed the memo once); 「忘れて」 first makes the next turn a new session and sets `forgottenUpTo` to now, then removes
  the line — a retired session is never resumed and never stored again (a save that brings it back stores none), and
  what was said until then is never passed again, so the forgotten thing comes back neither from the AI's head nor from
  the words; 「全部忘れる」 (after a confirmation) empties the conversation, the memo and the requests (records on the
  server stay), makes the next turn fresh and refuses any save from a screen that still holds the old conversation
  (`deleted`); the tab then reads it again. Records are by id; the screen reads titles with the member's permission
  (`recordViews:topics`), and one no longer readable is only counted (「見られなくなった記録が N 件」).
- **The answer shows alone; the AI's in-between words are 「作業メモ」** (orchestrator design 2026-12-04 §4 I9, D-O4,
  D-O4b, stage 0-B; 「New request id — sequential works.」 reached the owner as とまり's answer). One pure, general rule,
  `client/shared/reply-answer.ts` `splitReply(parts, end)`: while a reply is written every text is a note (a call may still
  follow); once it **ended normally** only the texts after its last tool call (live `tool-*` / `dynamic-tool`, restored
  `data-tool-call`) are the answer; a **stopped** reply (the member's stop, an error, a cut connection) raises nothing; an
  answer without a single Japanese character is none (D-O4b: folded, 「答えがまとまりませんでした…」). Cards, questions and
  other non-text parts never fold. とまり's slot sets `KeptConversation.foldNotes`; `MessageParts` then folds the notes
  behind one 「作業メモ（n）」 button where the first stood (opened: each muted in its place). Every other consultation is
  unchanged (D-O4: とまり first). What is promised: an in-between line is never shown as the answer; an English answer is
  not promised away beyond D-O4b, and only the app's fixed words are guaranteed Japanese. Stopped is known live only, per
  reply for as long as the conversation is open (`ChatConversation` `stoppedReplyIds`: a later turn never turns it into
  'ended'); the stored conversation keeps no such mark, so a restored reply reads as ended. Codex's とまり does not run (`tomariAgentRefusal`),
  so it is out of scope. The list preview (`sessionPreview`) and the box's short answer read the same rule. Tests:
  `client/tests/reply-answer.test.ts`, `tests/ui/tomari-conversation.spec.ts` 「an English line written between tool
  calls…」 and 「a reply the member stopped…」 (mutation-checked: streaming read as ended, folding off, only the last stop
  kept).
- **Nothing goes on by itself**: a turn that failed, or one the app closed in the middle of (the member's words last,
  no reply), shows 止まりました ［続ける］; the press makes the next turn a new session with the brief
  (`tomari:continue`) and sends the member's last words again with a fresh mark (as 「再生成」).
- **A turn the AI provider's safety system refused** (0.7.10, 2026-12-05: Opus 5.5's 「safeguards flagged this message …
  `[reasoning_extraction]`」 after a hand-off, then every turn — 「おーい」 and ［続ける］ too — refused again, forever).
  The refused words stay in the agent's session and in the words a brief hands, so resuming or re-briefing them is refused
  each time. The connection tells it (`AgentConnection.isSafetyRefusal`: Claude Code matches only the stable parts, "API
  Error" with `anthropic.com/legal/aup`, `isClaudeSafetyRefusal`; other agents answer nothing), and the chat server asks
  the conversation once per turn (`afterSafetyRefusal` → the narrowing's `safetyRefused`): とまり's session
  (`session.ts` `safetyRefused`) retires the session it ran and makes the next turn — a new message or ［続ける］ — a
  new session given the memo and the open requests, with nothing said until then passed again (`forgottenUpTo` = now,
  as 「忘れて」; 「渡した仕事の今」 tells a hand-off asked at or before it by id and state only, no title or question). The
  screen keeps every word. The CLI's English refusal line, which it also writes as the reply's text, is left out
  (`withoutRefusalText` in `claude.ts`'s relay: a text block is held only while it starts like "API Error"); an earlier
  error of another kind in the turn never stops the refusal from being handled. The member reads `TOMARI_SAFETY_REFUSED` (「AI の安全の仕組みに止められました…話し直します…」);
  an ordinary consultation keeps its session and reads `SAFETY_REFUSAL_WORDS` (rephrase, or a new consultation:
  starting it afresh would hand the whole visible conversation, refused words included). Not handled: a refusal caused by
  the memo itself or by the member's newest words comes back (the member reads the same plain words). Tests:
  `tests/tomari-session.test.ts`, `tests/tomari-turn.test.ts` 「a turn the AI provider refused…」 (mutation-checked).
  The API key's default system prompt no longer asks for a `<think>` block (`chat-standing-instructions.test.ts`).
- **Who sees とまり: one gate** (owner decision 2026-11-30, stage 2: every member, not only the owner):
  `client/shared/tomari-gate.ts` `tomariShownTo` — any role the server answers for the member's session in this company
  (`owner`, `admin` or `member`, `GET /api/companies`: it says they are signed in and belong to the company now) with
  their own 「とまりを使う」 on (T14's setting, on by default); 「気づきを出す」 is not asked (it controls only 気づき's
  cards). Anything unknown (offline, not signed in, not in the company) is no, and with the switch off the server is not
  asked at all. Main asks it in `features/tomari/gate.ts` (`createTomariGate`), `tomari:open` refuses everyone else (no
  id, so no turn is ever とまり's), and every other part asks the same gate: the pinned row, the inbox's box, the key
  strip, ⌘K's rows and 「頼んだこと」 hang on `tomari:open`'s id (the slot opens again whenever the settings close, so
  turning the switch off hides them at once; and main closes every id it gave, `session.closeAll` from
  `tomari:setSettings`, so a screen still holding one can run no turn, read or save), the Mac notification (T15), the hand-offs and the review's choice ask
  `shown`. The settings' とまり card (T14) shows 「とまりを使う」 to anyone signed in (so it can be turned back on) and
  the rest only where `tomari:shown` says yes. On top of the gate the conversation needs an agent that can run
  とまり with its tools alone (T5 `tomariAgentRefusal`): on Codex or the API key nothing of とまり opens, and the settings'
  card says so in one line (`TOMARI_AGENT_REFUSAL`, 「この AI では、とまりをまだ使えません。とまりは Claude Code で使えます。」).
  **The role is kept, not asked at every question** (polling-reduction
  plan; the second structure check of 2026-11-30: each 「とまりが変わった」 made the screen ask the gate twice, two
  `GET /api/companies`): per member × company for `ROLE_KEPT_MS` (one minute of awake time, on `performance.now()`, so
  leaving the company shows within it), one read at a time, cut after `ROLE_READ_TIMEOUT_MS` (5 s; every question waits on it); sign-in and sign-out forget it (`gate.forget()` in main.ts's `onSignedIn` /
  `onSignedOut`), an answer read with the session before (or while nobody is signed in) is dropped, and an unknown role is
  never kept (still not shown, asked again next time).
  **A role not read now is not a no** (0.7.10, 2026-12-05: the first `tomari:open` came while startup's server calls took
  over 6 s, the role read hit its 5 s timeout, and とまり stayed gone until the settings closed): the gate's `answer` tells
  'unknown' (the read failed, timed out, was refused or a server error — `companyRoleFromServer` throws then —, or a
  sign-in changed under it) from a definite no (switch off — also turned off during the read —, nobody signed in, the
  server answered without this company); `tomari:open` answers `reason: 'unknown'` for the former, and the slot
  (`useTomariSlot`) asks `tomari:open` again after `'unknown'`, `'signed-out'` or `'unreachable'`
  (`tomariOpenMayAskAgain`, `client/shared/tomari-screen.ts`) at `TOMARI_OPEN_ASK_AGAIN_MS` (2, 5, 15, 30, 60 s; then
  only the settings closing or `tomari:changed` ask) — never after a definite no or `'agent'`; each ask reads the role at
  most once; an older ask answering after a newer one (the settings closed meanwhile) changes nothing. Still no id until
  the gate says yes.
  Tests: `client/tests/tomari-gate.test.ts` (the owner, an admin and a
  member see it; 「とまりを使う」 off — also turned off during the read — or an unknown role / nobody signed in: nothing; the
  requests one change costs, counted through 「頼んだこと」 and the handed consultations; sign-in / sign-out and a late
  answer; the switch closing an open conversation in main; 'unknown' vs a definite no as `tomari:open`'s reason;
  mutation-checked), `tests/ui/tomari-settings.spec.ts` (only
  the switch where the gate says no; off hides the rest; Codex's line), `tests/ui/tomari-talk.spec.ts` (off, then the
  settings closing, hides the box, the pinned row and the key; a role not read at startup: the box and the pinned row
  come by themselves once the gate says yes, asked again at most five times, a definite no never asked again, a late older
  answer ignored — Playwright's clock), `tests/ui/insights-panel.spec.ts` (「気づきを出す」 off: とまり's box still at the top of 受け箱).
- Not built here (later pieces): the memo's making is "「とまりのメモ」 made at fixed times" below, app lines
  themselves (T7: drawn as 「アプリより」 already, `appLine`). The ways to call とまり (T11) and 「頼んだこと」 (T12): below.
- Tests: `client/tests/tomari-session.test.ts` (handed again once — also through a new session —, the brief, words
  since a memo whose message is gone, 忘れて — also of a session only the chat held —, a fixed memo handed once, 全部忘れる,
  only the member's own, a turn's writes bound to its sign-in, a newer file refused — each guard mutation-checked),
  `src/features/tomari/model.test.ts`, `tests/ui/tomari-conversation.spec.ts` (`chat-header-ui.html?tomari=1`: the pinned
  row, no close or delete, とまり's name and face, the app's line and 「ここで覚え直しました」, ＋ opens a new tab, the memory
  view: fixed in place, 忘れて, 全部忘れる, an unreadable record counted only).

## 「頼んだこと」 above the inbox (とまり design §2-3, §3-3, §4-5, §12 ①②④⑤⑥, piece T12)

Rules `client/shared/tomari-asked.ts` (pure); main `electron/features/tomari/asked.ts`, `asked-ipc.ts` (`tomari:asked`,
`tomari:answer`, `tomari:cardAnswered`, main window only) and `relay.ts` `answer`; screen `src/features/tomari/hooks/
useTomariAsked.tsx`, `components/TomariAskedPanel.tsx`, drawn by AppShell under 気づき's head row after T11's box
(`useInsightsSlot` `talk`, then `asked`) through the tomari slot (`useTomariSlot` → `asked`).

- **Where とまり is shown only**: `tomari:asked` asks T10's gate and answers null otherwise; the member signed in now,
  through `store.forSignedIn`. The payload is ids, T1's states and facts, and the handed consultation's own title on this
  PC (`TomariAskedItem`); never a record title.
- **States are T1's**: nothing here decides one; every write goes through `putRequest` (facts only). The store tells the
  screen (`stateChanged` → `tomari:changed`) after each change of the state file.
- **［まとめを聞く］ and the summing-up turn** (orchestrator design 2026-12-04 stage 1b, D-O6, I8): under a group's
  「全部終わった」 line (`useTomariAsked` `lineExtra`) while main offers it (`TomariAskedView.summaries`,
  `tomariSummariesOffered`: the line is in, at least one finished, its message not in the conversation — once per group,
  also across a restart). The press asks a mark for exactly the app's words (`tomariSummaryText`) in とまり's conversation,
  then `tomari:askSummary(companyId, groupId, markId)` (main window; gate; offered; the mark redeemed for those words —
  used up whatever happens) answers the message: the app's words with the id `ts-<group>`
  (`tomariSummaryMessageId`). The pinned conversation sends it as the chat's `appSend` (`appSent`, that id, no own-words
  mark; refused while anything runs or when a message of that id is there). That turn **only reads**, decided where
  things run, never by its words: the narrowing's `readOnlyFor` (`tomariSummaryGroupOf(memberMessageId)`) makes the
  server config open a read record token with no member turn (`narrowedReadOnly`; a throw counts as read only) and hands
  `NarrowedTurnContext.readOnly`, on which 「相談に渡す」 and 「伝える」 refuse (`TOMARI_READ_ONLY_TURN`, not even a proposal
  card), and no card proposing to ask or tell anyone (頼む案, ひとこと, 知らせる案) nor a job proposal is offered. An id of
  that shape only ever narrows a turn, so forging one gains nothing; read only covers exactly the turn that answers the
  `ts-` message (a later turn of the member's words is ordinary). The press's mark is an own-words mark for the app's
  fixed words, used only as proof of a real press (redeemed by main at once; the message sent carries none). A press
  the chat could not send (とまり busy, a failed send) gives the button back; `appSend` refuses an id that reads as a
  relay's. Its 「渡した仕事の今」 lists every
  hand-off of the group, 済みました too (`tomariHandedNowOf(requests, group)`), for `tomari_handed_results`. Tests:
  `tomari-asked.test.ts` 「［まとめを聞く］ is offered…」, `tomari-tools.test.ts` 「［まとめを聞く］'s turn only reads…」,
  `tomari-handoff.test.ts` / `tomari-relay-card.test.ts` 「…only reads: … refuses where it runs」, `tomari-session.test.ts`,
  `tests/ui/tomari-asked.spec.ts` and `tests/ui/tomari-conversation.spec.ts` 「［まとめを聞く］…」 (mutation-checked).
- **One turn's hand-offs as one row** (orchestrator design D-O5, stage 1): a group (`TomariAskedItem.groupId`, see 「相談に渡す」
  below) of two or more becomes one row where its first listed member stands — its state the most pressing listed
  member's, its name 「<the first's name>ほか N件」, its detail how all of them stand (`tomariGroupCounts`: 「1件進めています・
  1件待っています・2件済み」) — and its listed members open under it. Test: `tomari-asked.test.ts` 「one turn's hand-offs show
  as one row…」.
- **Rows in fixed words** (`tomariAskedRows`): T1's order (the longest waiting 「あなたの番です」 first, ②), three shown and
  the rest under 「ほかに N 件」; 済みました never among them — folded apart under 「済んだもの（N）」 (`over`; a group once all its
  listed members are over; owner 2026-12-10: 22 of a day buried the list) —, gone after a day — or earlier once the member put it away: ［確認した］ on the row, or
  opening it (`tomari:clearAsked`, gate, main window → the store's `putAway`: the file's `clearedAt`, an optional key
  that counts only while the state it was pressed on, begun at `since`, lasts, kept across a later `putRequest`; a
  request that moves again shows again) —; a 止まりました or 分かりません goes the same way by ［片づける］ (`tomariPutAwayAllowed`:
  never one under way, with a result or on the member's turn), also from the pinned row's line and 「昨日から」; a name is the handed consultation's title or a linked record's
  title read now with the member's permission (`readAskedRecordTitles` → `recordViews:topics`), never an unreadable one,
  else the card kind's fixed `askedName` (「まとめて片づける案」「頼む案」「渡す案」「知らせる案」, `app-card.ts`; main finds the kind
  from the request's message in とまり's conversation, `awaitingCardName`), else a fixed word for what it is
  (「とまりが渡した相談」「とまりの会話で頼んだこと」) — never the heading's 「頼んだこと」 (owner report on 0.5.0, 2026-12-01: every
  card row read 「頼んだこと」);
  ② 「2時間待ち」 on 「あなたの番です」; ⑤ 「30分 動きがありません」 a note on 進めています only (T7's `lastMoveAt`), never a state;
  ⌘K 「次のあなたの番へ」 (T11's seam: the slot's `calls.palette` rows, `AppDialogs` `tomariActions`, each with its own
  `run`) opens the longest waiting one's consultation, shown only while one waits.
- **① ［答える］** only while today's status of the handed consultation (the chat's `consultationStatusStore`, by conversation:
  `consultationStatusOfConversation` + `subscribeConsultationStatuses`, AppShell's `LIVE_CONSULTATIONS`; the rows re-render
  only when those consultations' own statuses change) is `needs-you` with kind `review` (「確認をお願いします」 after its turn:
  the words go at once as its next turn). A question card in the middle of a turn (`question`) is quoted with ［開く］ only —
  a relay waits behind such a card and would arrive after it, out of place —; a permission (`approve`) is neither quoted
  nor answered. The quoted line is that status line, cut at 60 characters. The press takes a mark in とまり's conversation for
  exactly the typed words (`chat:markOwnWords`), then `tomari:answer` → `relay.answer`: gate, the request read from the
  file (its state 「あなたの番です」 and its handoff `needsYou`; the target is the file's consultation, never one the window
  names), the mark redeemed for exactly those words (used up whatever happens), then the relay mouth with `pressed`
  authority — the target's next turn as the app's words (`appSent`-like, never into a running turn, never an answer to an
  approval or a question card: the relay waits until it ends); one at a time (words for that request still waiting for
  their turn refuse a second press). とまり's conversation gets the app line `TOMARI_ANSWERED_LINE` (`appLine`, no title;
  kept by T7's save rule, and shown at once in an open とまり conversation: "とまり's hand-off", Lines).
- **④ 「昨日から」** (`tomariSinceLines`): what entered 結果が届いています / あなたの番です / 止まりました since `lastClosedAt`, shown when
  the app was closed ≥ 3 hours ago or on another day (`tomariSinceShown`), under the inbox box and under とまり's strip,
  ［閉じる］ puts it away (memory only). A request linking a record the member cannot read now — or whose reading has not
  come back — is neither counted nor named. `lastClosedAt` is written when the app quits (`lifecycle.beforeQuit` →
  `asked.closing()`), for the companies whose 「頼んだこと」 were read in that run, by the account signed in then only.
- **⑥ 「とまりから」**: `PinnedConversation.started` (ids + tag) → `ChatSidebar` `started`, from T7's hand-off record
  (`tomari:handedConsultations`, read with each change of とまり; its rule is `tomariHandedSession`: never a waiting
  placeholder). The chat knows no とまり: the tag is the
  pinned conversation's.
- **The cards' count** (T9): a card that waits for the member's answer (a kind marked `awaitsAnswer`, "The app's cards";
  today only 「まとめて片づける案」 — a 「伝える」 card is not counted) saved in とまり's conversation (T10's save →
  `asked.conversationSaved`) becomes one request `card-<card id>` with `unpressedCards: 1` (once); the card's press or ［やめる］ calls the pinned
  conversation's `KeptConversation.onCardAnswered` (`CardAnsweredContext`, chat's own) → `tomari:cardAnswered` (gate, main
  window) → 0 — also when the answer came before the save that brings the card (remembered for this run). Rows with no
  consultation (a card, a request not handed yet) open とまり's conversation (`tomariAskedOpen`; `chat.openConsultation`
  of the pinned id shows it) at the card's message when known (`messageId`: the request `revealMessage`, which brings it
  into view and rings it for a moment — also when とまり is in front already, where ［開く］ looked like nothing before); a
  handed consultation no longer in this PC's history (`consultationFound` false) opens nothing and the row says
  「この相談はもう見つかりません…」, and ⌘K 「次のあなたの番へ」 skips it. Only
  bookkeeping: the card still settles only by the member's press with their session.
- Tests: `client/tests/tomari-asked.test.ts` (order, folding, ②, ⑤, ① only on a question / check and only the pressed
  words to the file's consultation, the mark used up, ④ never counting or naming an unreadable record, ⑥ no placeholder,
  the settle card's count, the gate and the closing time — mutation-checked), `src/features/chat/consultationStatusStore.test.ts`, `tests/ui/tomari-asked.spec.ts`
  (`tomari-asked-ui.html`: the rows, the answer box, 「昨日から」 in both places, the tag, the card's answer).
- **The Mac notification** when a request became 「あなたの番です」 (T15) is `notifications.md` "とまり's Mac notification";
  the pinned conversation's `onShown` (`tomari:onScreen`) holds it while とまり is in front of the member.
- Not built here: answering a question card from the row, a
  consultation shown in a window of its own (no live status here: its row offers ［開く］ only), the first look of a day
  while the app stayed open (④ needs a close).

## 「とまりのメモ」 made at fixed times (とまり design §4-1 ②, §4-3, §4-4)

Rules `client/shared/tomari-memo.ts`; main `electron/features/tomari/memo.ts` (`createTomariMemos`), triggered by
`asked.ts` and `handoff.ts`, wired in `main.ts`.

- **Fixed times only, apart from the agent's re-summary** (Codex has no hook before one): a handed consultation finished
  (`createTomariHandoffs` `finished`, the 「終わりました」 line's moment), the first look of 「頼んだこと」 on a new day when the
  memo was made on another day (`tomariMemoDueForDay`, once per account × company × day whatever the outcome), the
  member's own 「覚えておいて」 (`tomariMemberAskedToRemember` on their latest message — never a line the app wrote —, once per
  message). Nothing said since the memo: the AI is not asked.
- **The member's agent as a tool-less one-shot** (`runOneShotText`, job `tomariMemo`: the registry's light model, as the
  writing-style summary), in a neutral folder; never while an administrator stopped the AI (`oneShotAiAllowed`, asked again
  before it is written). Given the memo, the open requests by id and state, and **the member's own words** since the memo
  (`tomariWordsSinceMemo` over their messages only: とまり's replies carry titles its tools read) as one outside-text block.
- **Records by id only**: every record the new memo or the open requests name is read with the member's session now
  (`recordViews`' `topics`, `topicRecordTitle`); a line about a record the member cannot read now is dropped whole, and a
  line holding any title read is dropped (`tomariMemoWithoutTitles`: NFKC, A–Z folded, titles of 2+ characters); titles that
  cannot be read (offline, a reading missing) keep nothing new. A title the member typed themselves of a record no memo line
  or request names cannot be known and is not looked for (it is their own words, as in the conversation, §4-3).
- **Theirs wins**: a line fixed or forgotten, 「全部忘れる」 (a new `forgottenUpTo`) or the words it came from gone while the
  memo was being made drop the result; a failure keeps the earlier memo; written through the handle taken at the start (a
  sign-in that changed writes nothing); one making at a time per account × company. The screen reads it again
  (`tomari:changed`, T10's 「とまりが覚えていること」); the running session is not handed it as the member's fix — a new
  session's brief carries it, as does the turn after a re-summary (§4-4).
- Tests: `client/tests/tomari-memo.test.ts` (titles dropped, a line about an unreadable record dropped, とまり's replies not
  given, unread titles keep nothing, a bracket cannot close the data block, the member's fix and 「全部忘れる」 win, another
  sign-in writes nothing, the AI stopped before and during, nothing to say, each fixed time once and
  never for the app's line or the member's turn — mutation-checked), `agent-registry.test.ts` (the model).

## Signing in to Claude Code (no terminal, 計画 §12-5 #18)

Members have no terminal. The chat's setup screen (`ChatAuthGate.tsx`, and the Claude card in
`ChatAuthSettings.tsx`) is `ClaudeSignInCard.tsx`: install guidance (Anthropic's page) when the
CLI is missing, 「Claude にログインする」 when the CLI says nobody is signed in.

- **The app never touches the login** (Anthropic's terms; owner's terms note): it runs the
  official CLI's own `claude auth login` (Anthropic's page opens in the browser; the CLI keeps the
  login) and reads `claude auth status --json` (`services/claude-sign-in.ts`). No credentials file
  or keychain item is read; of the status only `loggedIn`, the account kind (`team` /
  `enterprise` / `personal` / `other`) and — for the member's own screen only (owner, 2026-12-16) —
  the address and organisation name leave that file (control characters out, ≤ 120 characters; never
  logged, stored or sent; main keeps them in memory only to tell a rejected account from another). The
  login's output is never logged (spawned with `quiet`: `spawnAgentProcess` drains stderr instead
  of logging it); the sign-in page address (Anthropic's hosts only, taken only once fully printed,
  `signInPageUrl`) stays in main, the renderer can only ask main to open it again
  (`claudeSignIn:openPage`).
- **Today's members are never stopped by it.** Only the CLI's own `loggedIn: false` (first-party)
  makes the chat ask to sign in (`config:getClaudeCodeStatus` → `authenticated: false`); an
  unreadable answer, Bedrock / Vertex, a timeout, or a CLI older than `CLAUDE_SIGN_IN_MIN_VERSION`
  (2.1.317: the commands exist since 2.1.41, but the CLI's changelog fixes sign-outs caused by
  short commands such as `auth status` in 2.1.301 and 2.1.317) is
  `unknown` → the chat opens as before. The chat server's own check stays binary-only.
- **Asked where the chat runs.** The check and the sign-in run with `cwd` = the chat's working
  folder (`departmentPath` or the company root, validated against the allowed roots): the chat runs
  Claude Code there with project settings, and a project `.claude/settings.json` (Bedrock,
  `apiKeyHelper`, `ANTHROPIC_AUTH_TOKEN` / `BASE_URL`) changes the answer (from `/` such a member
  read as signed out). No folder, or one outside the company folders → `unknown`, nothing started.
  The gate is `withSignIn` (main) + `claudeCodeReady` (renderer).
- A slow `auth status` (15 s) answers `unknown` but the CLI is left to finish (stopping it could cut
  a token refresh — the sign-out the floor avoids); only one stuck for 2 minutes is stopped.
- **One sign-in for the whole app** (any window, any company joins the running one); already
  signed in → nothing is started; success is what `auth status` says afterwards, not the exit code
  (exit 0 with an unreadable answer is `unverified`: the card rechecks and the chat's own rule decides);
  やめる / 10 minutes / quitting stop the CLI (SIGTERM, then SIGKILL; Windows: `taskkill /T /F`, a
  `.cmd` runs under cmd.exe — `killAgentProcess`; quitting also stops status checks still running);
  a CLI gone since it was found (exit 127) reads as not installed; the page address is read from
  stdout and stderr (never logged). Every end is a plain
  sentence with a retry (`claudeSignInMessage`). A personal account gets a notice, never a block.
- **A login Anthropic stopped accepting** (owner report 2026-12-16: an account removed from the
  company's organisation; `auth status` still said signed in, every turn failed, no card showed). One pure
  classifier, `isClaudeLoginRejected` (`client/shared/claude-sign-in.ts`): the SDK's assistant error kind
  (`authentication_failed`, `oauth_org_not_allowed`), a 401 exit, then the CLI's words (「Please run /login」, a
  revoked / expired OAuth token, `authentication_error`, an organisation that does not allow OAuth or is disabled,
  `API Error: 401`, a 403 about OAuth / membership / a disabled organisation), the message and the stderr tail read
  as one failure; any other `API Error` status (a 403 for a model the organisation lacks too), a usage limit,
  overload, billing or policy refusal is not one. The provider's `AI_LoadAPIKeyError` proves nothing by its name (it wraps any message
  with 「/login」, a 429 included, and drops the kind). Claude's connection answers `AgentConnection.signInRejected(error)` with
  `CLAUDE_LOGIN_REJECTED_WORDS` and tells the host (`claudeLogin.rejected(cwd)`, main's sign-in `loginRejected`); a turn
  that finishes tells `accepted(startedAt)`, which forgets only a rejection recorded before that turn began. The
  chat server logs such a failure by kind only, never the provider's message. The chat server sends those words as the turn's error (its CLI 「API Error: 401…」
  reply line is left out like the refusal's, `withoutRefusalText`, on every turn and also when an error ends the
  stream before the line closes). Main reads, right after the failure, which account is
  signed in where that turn ran and binds the rejection to it (checks and ［ログインし直す］ wait for that read):
  `check()` answers `rejected` (with the address and organisation) for that account only, so `withSignIn` reads it as
  not ready and the gate shows the card; another account signed in meanwhile is never rejected or signed out, and an
  account the CLI names neither by address nor organisation is never bound (nothing is signed out for it).
  The chat recognises the words (`isClaudeLoginRejectedText`), asks the status again from its error callback, and
  shows `ClaudeLoginRejectedCard` in the error's place (`ClaudeSignInContext` from `ChatPanel` and a consultation's
  own window; elsewhere the plain error): 「Claude にログインし
  直してください」, the sentence, 「いまログインしているアカウント: …」 and ［ログインし直す］. **The press is the only way to a
  sign-out**: `start()` runs the CLI's own `claude auth logout` and waits until it has ended (やめる or 30 s stop it,
  SIGTERM then SIGKILL; its answer does not matter; one that has not ended a while after SIGKILL ends the press as
  timed out, no login beside it), then the usual login, only when main holds a rejection for the
  account signed in; signed in otherwise → nothing started, as before. A login the CLI finished (exit 0) clears the
  rejection, even when the check after it cannot tell; the card then offers ［もう一度送る］ (the chat's regenerate: like
  「やり直す」, images and dropped records of the first send are not sent again), except in an automatic 「AI の番」
  consultation, which its runner sends again.
  Limits (left on purpose): main holds one rejection at a time (a second account refused meanwhile is not marked
  until the first is cleared, and a later successful turn clears it); each window reads the status itself, so a
  re-login in one window reaches the other at its next check (its AI turns wait until then); an AI turn may start
  in the moment before the status is read again.
  「AI の番」 waits with the same words (`ai-turns.md`). Tests: `client/tests/claude-sign-in.test.ts` (classifier
  samples, rejected / other account, logout then login, no sign-out without a rejection, やめる during it),
  `tests/claude-login-rejected-turn.test.ts` (real chat server + Claude's connection), `src/features/chat/aiTurns.test.ts`,
  `tests/ui/chat-panel.spec.ts` 「a turn Anthropic refused for its login…」 (all mutation-checked).
- Not built (owner decisions): installing Claude Code from the app, a sign-out of a login that works,
  checking that the account is the company's Team organisation, Codex's `codex login`.
- Owner decisions 2026-11-19: asking `auth status` is fine (to be confirmed with Anthropic's Team
  support alongside the terms check); missing CLI → Anthropic's install page only (company Macs get
  it through Jamf); no check of which organisation; Codex in a later PR. The company's Team signs in
  with Google (no SSO), so `auth login`'s default is right.
- Test: `client/tests/claude-sign-in.test.ts` (mutation-checked), `src/features/chat/claudeSetup.test.ts`,
  `tests/agent-env.test.ts` (quiet spawn), `tests/ipc-path-guard.test.ts` (the folder),
  `tests/ui/chat-panel.spec.ts` 「not signed in: …」.

## Choice prompts (the AI asks, the member picks)

Types and answer mapping: `client/shared/choice-prompt.ts`; glue: `agents/choice-tools.ts`.

- Claude Code: built-in `AskUserQuestion` (`questions[]` of `{ question, header,
  options[{ label, description }], multiSelect }`). The CLI routes it through `canUseTool` in
  every permission mode, bypass included, so `claude.ts` installs `canUseTool` whenever the turn
  can show a card (in bypass it refuses everything else). Answer = `allow` with
  `updatedInput: { ...input, answers }`, keyed by **question text**, multiSelect labels and
  「その他」 text joined with `", "` (verified against CLI 2.1.304). No answer = `deny` with a
  message telling the model not to guess or re-ask.
- Codex: the app serves `ask_user` (same shape) from a request-scoped loopback MCP server
  `acb_ask` (`tool_timeout_sec` 660); developer instructions tell Codex to use it; the turn's
  15-minute limit pauses while the member answers. Codex's own `item/tool/requestUserInput`
  keeps its older card.
- Flow: `chat-server.ts` `createAskUser` → `requestInteraction` (`AgentInteractions`, kind
  `choices`, per renderer + conversation, 10-minute timeout; a stopped turn or closed window
  cancels with a reason) → `ChoicePrompt.tsx` above the composer (radio / checkboxes, 「その他」,
  「回答する」, ⌘/Ctrl+Enter). The outcome is injected as a `data-choice-prompt` part
  (`createChunkInjector`), stored as `choicePrompts` (with `at`, the offset in `content`), and
  `agentInputMessages` turns it into text when the conversation moves to another agent.
- History records of choice prompts and extra instructions carry `at` (offset in `content`) and
  `seq` (their place among the reply's questions and instructions, live order). At the same `at`,
  `seq` decides; records without `seq` (older history) keep the stored order.
- The dangerous-command approval banner (`tool-approval-request`) is a separate channel; both can
  show at once. Pending cards survive tab switches; closing the tab cancels them. The commands
  Claude Code's hook asks about, with each one's plain words for the banner, are one list:
  `client/shared/dangerous-commands.ts` (`chat-ui-and-history.md` "The approval banner").
- Preview `client/tests/choice-prompt-ui.html` (`?theme=dark`, `?state=answered`); tests
  `client/tests/choice-prompt.test.ts`.

## 「確認をお願いする」 (the AI hands its work to the member and stops)

`client/shared/review-request.ts` (limits, paths, the record), `electron/review/tools.ts` (the
tool), renderer `ReviewRequestCard.tsx`, `src/features/chat/reviewRequest.ts`.

- The app tool `request_review` on MCP server `acb_review` (`mcp__acb_review__request_review`):
  Claude Code gets it as an in-process SDK MCP server (in `allowedTools`, auto-allowed in
  `canUseTool`, never asks), Codex as a request-scoped loopback endpoint closed with the turn.
  Only when `connection.ownsConversation` and there is a working folder; `REVIEW_INSTRUCTIONS`
  is appended to the system prompt. M1 logs it as an app tool (server + tool name, never text).
- Input: `title` (required, ≤ 120), `files` (≤ 10, company-relative; an absolute path is
  accepted only inside the company folder, `..` / `~` / outside → refused), `points` (≤ 5),
  `message`. **Non-blocking (owner decision 2026-10-29):** the call checks its input and returns
  at once, telling the AI to stop and end its reply; nothing is written anywhere.
- When the AI should call it: a skill says to get the member's confirmation before going on
  (the main use: e.g. 「骨子ができたら request_review で確認を頼んで止まる」, with the tool in
  the skill's allowed tools), the member asked to see something first, or a document others will
  read is complete and involves a judgement. Not otherwise — 「あなたの番」 must stay meaningful.
  Following it is up to the model; a skill that needs a hard stop must not rely on it alone.
- An accepted request is injected as a `data-review-request` part (`createChunkInjector`) and
  stored with the reply as `reviewRequests`, so the card and 「あなたの番」 survive a restart.
  The latest reply's request is pending until the member sends anything: 「この内容で進めて」
  sends `REVIEW_CONFIRM_MESSAGE`, 「直してほしい」 focuses the composer, a file opens in the
  editor (the `file.open` command, registered by the main screen; `commands.md`). Tests: `client/tests/review-request.test.ts`,
  `tests/ui/chat-panel.spec.ts`.

## 「もう一方の AI に聞く」 (asking the other AI, owner 2026-11-02)

`client/shared/agents/second-opinion.ts` (pure: ids, limits, input check, who may be asked, the
material, the answer's header, the record), `electron/agents/second-opinion.ts` (the tool),
`second-opinion-runner.ts` + `claude-second-opinion.ts` / `codex-second-opinion.ts` (the asked
agent), renderer `SecondOpinionQuote.tsx`. Tests `client/tests/second-opinion.test.ts`
(each guard mutation-checked).

- A conversation, not a feature screen: no window, card or 「〇〇の案を採る」 button. The member
  writes 「Codex はどう言ってる？」; the AI says 「Codex に聞いてみます」, calls the tool (row
  「Codex に聞きました」 + 「この相談とファイル n 件を見せました」), and sums the answer up in the
  conversation (①… → 直しました / そのままにしました, 「どうしますか？」). The other AI's own words are
  a folded quote 「Codex の答えを全部見る」 after the reply's text: a `data-second-opinion` part,
  stored with the reply as `secondOpinions`, drawn as plain text (no links, no images).
- **Only when the member asked.** `askedTargets(asker, messages)`, only in a turn with the person's own words ("The
  person's own words": a redeemed mark): the request's last message
  must be the member's own (not one the app composed, `appInstruction`) and name the agent
  (registry `askNames`, case-insensitive). Only then does the turn get the tool (`ask_codex`,
  `ask_claude_code` on MCP server `acb_second_opinion`, one per named agent); in any other turn
  it does not exist. The description and the system-prompt paragraph also say never on the AI's
  own initiative. ≤ 2 calls per turn, ≤ 10 per conversation (in memory). Never in とまり's conversation (a narrowed
  turn whose `TurnTools.secondOpinion` is false: "Narrowed turns and とまり's tools").
- **Read-only, narrower than the sandbox.** Registry `capabilities.secondOpinion` (Claude Code,
  Codex) + factory `runSecondOpinion`: the other agent's own CLI with no tools at all, in a new
  empty temp folder, the material as JSON data. Claude: `claude -p --safe-mode --tools ""
  --permission-mode dontAsk --strict-mcp-config --setting-sources "" --disable-slash-commands
  --no-session-persistence --max-turns 1` (verified on CLI 2.1.316: init `tools: []`,
  `mcp_servers: []`); an init listing any tool or MCP server, or any `tool_use`, kills it. Codex:
  the `codex-text.ts` one-shot (shell, apply_patch, web search, plugins… off, MCP servers disabled,
  read-only, approvals never), only user / agent message and reasoning items. Model:
  `tasks.secondOpinion` (Claude: the chat Opus; Codex: catalog default).
- **What it sees** is what the member can see in this consultation: the AI's summary; the
  conversation's latest 8 messages' text as shown (no tool output, no app-composed message);
  files the app reads itself — inside the company folder after resolving symlinks, not in a
  not-downloaded folder, not `.git/`, not secret-looking names (`.env*`, keys, `id_*`, …), text
  only, ≤ 5 × 40 KB (120 KB in all). Private folders: the private-read guard treats the tool as a
  send-out (`otherAiMessage`, kind `send`, #465's per-conversation consent); the tool itself also
  asks (so Codex, without the guard's hooks, is covered too) when the conversation read a
  private folder or a shown file is in one; no one to ask → refused.
- **Availability, time, stop.** Claude must be installed and signed in (`claudeReady`), Codex
  answers `account/read` with ChatGPT; otherwise the AI relays 「Codex がこの PC で使えないので聞け
  ませんでした」. 180 s per call (Codex's `tool_timeout_sec` leaves room for the private-read
  question). The member's stop and an administrator's stop (`chat-turns` abort) kill it. The
  emergency stop's 外部の MCP kind refuses it (category `mcp-external`). Logs carry durations and
  counts only.
- **The company allows it or not** (owner decision 2026-11-02: a company contracted with only
  one AI vendor must not have its content sent to the other). Admin 「詳しい設定 › AI の安全 ›
  もう一方の AI に聞く」 (`admin/src/app/companies/[id]/advanced/ai-safety/second-opinion/page.tsx`,
  聞かない / 聞いてよい, saved at once; owner/admin; a company that allows it shows 「変えています」
  on AI の安全). Server: `GET|PUT /second-opinion` (`routes/second-opinion.ts` →
  `services/second-opinion-setting.ts` → the handle's `secondOpinion`, table
  `second_opinion_settings`); **no row = not allowed**. The companies that existed when the
  setting shipped got `allowed = 1` once, when the table was first made
  (`db/schema/agents.ts` `migrateSecondOpinionSetting`; a later start never rewrites it), so they
  kept the feature; companies created afterwards start off. Tests:
  `server/tests/unit/second-opinion-setting.test.ts`, `admin/tests/second-opinion.test.tsx`.
- **Enforcement is in the app** — the other AI runs on the member's computer; the server only
  keeps the setting and hands it out in the member's policy (`GET /me/agent-policy` →
  `secondOpinion: { allowed }`, a change announced on the push channel like the sandbox,
  `agent-sandbox.md`). `chat-server.ts` asks `secondOpinionAllowed(companyId)`
  (`features/chat/server-config.ts`: the policy store, 3 s) only in a turn whose member message
  names the other agent (`secondOpinionTurn`); anything but an explicit `allowed: true` —
  forbidden, no policy received in this app run (offline), an older server without the field,
  a malformed value, a failing check — means **no tool at all**, and the AI gets
  `secondOpinionForbiddenInstructions` (say it cannot ask; never start the other AI another way).
  A policy received earlier in the same app run is kept while the server cannot be reached
  (the policy store's rule). Test: `client/tests/second-opinion-setting.test.ts`.

## The company map's tools (`acb_records`)

`client/electron/records/` (`records.md` "Typed tools in the app"): generated from the type
definitions each turn; Claude in-process (all in `allowedTools`), Codex loopback with look-ups
only (registry `recordsMcp` / `recordActions`). They call the server with the turn's record
token (never the session); the server records them as the AI's. Tools that could not be prepared
are never silent: the AI is told the reason with the turn and the reply starts with one line
(`records.md` "When the record tools are missing").
A connector plugin's operations (HubSpot) are tools on the same server, and an update's outcome is
a card in the reply with 「変更前の値を書き戻す」 for the person (`plugins.md` "The app").
A member's proposal of a time job (`job_proposal_places`, `job_proposal_create`, `records/job-proposal-tools.ts`) is offered
only to a consultation the member is in — the chat server passes `jobProposals` false for every 「AI の番」, job run and
step consultation, and the tools need an `act` token not bound to a run (`RecordTurnAccess.boundToRun`); the candidate
becomes the app's card, and only the member's press submits it (`jobs.md` "Member proposals" "The app (PR C)").
A turn the member started with their own words — this turn's redeemed mark ("The person's own words") — asks its token
with `memberTurn` (`records.md` "The AI at the member's request"): only then may the AI complete the member's やること / end their 返事のお願い when they ask, each shown on one card
per turn with ［取り消す］ (`client/shared/ai-asked.ts`).
In such a turn (the create tool really offered, never an unattended step: `repeatAskForTurn`) main may add a one-time
question 「毎週同じ時間にやりましょうか？」 for a company Skill used on 3 distinct days (`jobRepeatAsk`, `jobs.md` "Asking after
repeats (PR D)").

## Calling とまり (とまり design §2-1, §2-2, piece T11)

`src/features/tomari/hooks/useTomariTalk.tsx` (through the slot's `calls`), `components/TomariTalkBox.tsx`,
`TomariCallStrip.tsx`, the pure rules in `model.ts` (`isTalkSendKey`, `callKeyOpens`, `tomariShortAnswer`).

- **Only where T10's gate offered the conversation**: every part is null until `tomari:open` gave an id (the slot's
  `calls`): no box, no key listener, no `tomari.talk` handler (so no ⌘K row), no strip.
- **The box** 「とまりに話しかける」 sits in 気づき's panel under its head row (`useInsightsSlot` `talk`, composed by
  AppShell; with 「気づきを出す」 off, it and 「頼んだこと」 sit alone at the top of 受け箱, `data-insights-off`): about three lines, growing to about eight, Enter a new line, ⌘Enter / Ctrl+Enter sends — never while a
  word is composed (`isComposing`, keyCode 229) —, the chat's microphone (`VoiceInputControl` `keyless`: its button
  only, the voice key stays with the chat panes) and a send button inside.
- **Sending is the composer's send**: the slot hands the pinned conversation a `pressedSend` request (`ChatPanel`
  `pinned.request`, taken whether or not とまり is shown); `ChatConversation` sends it with `ownWords: 'press'`, so main's
  mark (T4) is asked at once for exactly those words — main gives one only at a real ⌘Enter / click on the main window.
  The composer is not touched. **A send shows where the answer comes** (owner FB 2026-12-01: the member saw no answer
  appear): from the box and the strip alike (⌘K's row opens the strip) the slot's `onOpenConversation` runs at the send —
  the chat pane shown if hidden, `chat.openConsultation` putting とまり in front with the words and 「応答中...」 — and the
  focus stays where it was (the box, or the strip over it). Busy (anything of とまり's runs or waits) or not taken within 4 s (the chat not ready):
  refused, and the words go back to the box they came from; one turn at a time from the boxes.
- **The short answer**: the reply's answer only (`ChatConversation` hands the turn's parts, `inline-fix.ts` `turnEndOf`;
  `reply-answer.ts`, the conversation's rule — never a note between tool calls; an answer without Japanese reads
  「答えがまとまりませんでした…」), as plain words (`plainPreviewText`, the list's rule) cut at 200 characters, three
  lines; cards never show there; ［会話を開く］ runs `chat.openConsultation` with とまり's id, which `ChatPanel` shows
  in its pinned place. 「あなたの番です：…［開く］」 (`TalkTurnLine`) is a seam for T12 (T1's rules decide it): empty now.
- **The call key** (T14's choice, else ⌘⇧Space / Ctrl+Shift+Space): one `window` keydown listener (bubble phase,
  so a field or a shortcut that handled the press keeps it), as the voice key. `callKeyOpens` refuses a composing key,
  a repeat, a press already taken (`defaultPrevented`), Ctrl+Alt in a field (AltGr) and any open dialog (the settings
  catching a key). It toggles the strip; the key is read again when the settings open or close. The strip
  (`role="dialog"`, the palette's veil) has the same box; Esc, the veil or ✕ close it and the focus goes back to what
  had it.
- **⌘K**: 「とまりに話しかける」 (kind とまり, とまり's face) runs `tomari.talk`, which opens the strip.
- **気づき's character is 「とまりに話しかける」** (とまり design D15, piece U6: it replaces the orchestrator plan's stage-2
  「ACB に聞く」, which opened a new consultation at each press): where とまり is shown, the character in 気づき's head row is
  a button (`useInsightsSlot` `characterPress`, from the slot's `calls.talkFromCharacter`, composed by AppShell) whose press
  puts the caret in the box under it (`TomariTalkBox` `handle`) — nothing is sent, opened or started. Without とまり (the
  gate, 「とまりを使う」 off) the character is no button. Test: `tests/ui/insights-panel.spec.ts` 「the character talks to
  とまり…」 (both frames; mutation-checked: the focus).
- Tests: `src/features/tomari/model.test.ts` (send key, call key guards, short answer), `tests/ui/tomari-talk.spec.ts`
  (`chat-header-ui.html?tomari=1&talk=1`: Enter vs ⌘Enter with T4's mark, a send from the box or the strip showing とまり's conversation with the focus kept, IME, the key from a field / not from a field
  that keeps it or while composing, the chosen key, ⌘K's row, the gate hiding everything) — each guard mutation-checked.

## The person's own words (「本人の頼み」, とまり T4, 2026-11-30)

`client/shared/own-words.ts` (pure: limits, `OwnWords`, `appLineOf`, `isOwnWordsFragment`), main's marks
`electron/features/chat/own-words.ts` (`createOwnWordsMarks`, `isSendPress`), `chat:markOwnWords`
(`features/chat/own-words-ipc.ts`), the shell's `watchWindowInput` (`electron-adapter.ts`, every app window).

- **Where the mark comes from**: the shell reports each app window's real input — `before-input-event` (keys) and
  `input-event` (pointer) see only input from the OS (or main's own `sendInputEvent`, used only on 「ブラウザ操作」's
  window); a page's synthetic event, a script's `click()`, a document view (its own webContents), another consultation
  or an agent never reaches them. A **send press** is ⌘Enter / Ctrl+Enter held down once outside an IME's composition
  (the composer's and the edit box's only send keys; plain Enter and Space confirm IME conversions, so they are typing)
  or a pointer press. At such a press the renderer asks `chat:markOwnWords(company, conversation, text)`; main gives a
  mark only from the main frame of a window that shows that consultation (chat-windows `showsConsultation`), only
  within `OWN_WORDS_PRESS_MS` (5 s, a clock that never goes back) of a press on that very window, and one press gives
  one mark (the press is used up). Only what the press is leaves the shell (type, key name, modifiers), never text.
  The renderer asks at once and checks, before it sends, that the tab still shows that conversation (else the words go
  back to the input). Presses that ask: the composer's send, an edited message's resend, 「再生成」 (a fresh mark for
  the last words of the person's) and とまり's box and strip (T11, `pressedSend`: the main window shows that conversation). The review card's 「この内容で進めて」 and a card's fixed answer (`say`) are the app's
  words and ask none.
- **One turn**: the mark is bound to the company, the conversation and the exact text, lives `OWN_WORDS_MARK_TTL_MS`
  (1 h: a message sent while the AI works waits for the turn), and the chat server redeems it once
  (`redeemOwnWords`, the request's `ownWordsMarks`) — first, for every request that names marks, so a refused request
  (an app line, a step) uses them up too. The turn's `OwnWords` exist only when each mark is live, of this company and
  conversation, and their texts joined with `QUEUED_SENDS_SEPARATOR` are exactly the request's latest member text
  (`latestMemberText`). Waiting messages carry the marks issued at their own presses (`QueuedSend.ownWordsMark`); the
  merged message carries marks only when every part has one (`mergeQueuedSends`). A retry without a press, a resume, a
  re-delivery after compaction, the next turn, an `appSent` / app-instruction message, a step's run or consultation:
  no own words.
- **What depends on it today** (and T6's 「伝える」, "Passing words to another consultation"): the records token's `memberTurn` (`records.md` "The AI at the member's request") and
  「もう一方の AI に聞く」's `askedTargets` are given only in a turn with own words. Later とまり pieces (T6 「伝える」, ①
  ［答える］, ③ the review hand-off) ask `isOwnWordsFragment(fragment, ownWords)`: verbatim in one of the turn's texts
  (only white space and NFC may differ, never across two texts), at least `OWN_WORDS_FRAGMENT_MIN_CHARS` (2), from a
  text of at most `OWN_WORDS_FRAGMENT_SOURCE_MAX_CHARS` (2,000: a longer message is mostly pasted, someone else's
  words), and not followed there by a negation or a condition (「解除し｜ないで」, 「税込にする｜なら」); anything else is a
  proposal the person presses. It cannot see a negation of the delivery itself (「…と伝えないで」): T6 shows what it
  delivers and keeps its own limits.
- **App lines** (`metadata.appLine`, とまり's 「終わりました」): never the person's words, and a request ending with one is
  refused (400 `APP_LINE_NO_TURN`) — an app line never starts the AI.
- **What it does not prove**: main cannot see what was typed (IME), so a mark proves a real send press on that window
  just before, not that the text is what the fingers typed; a renderer taken over could still mark its own text at the
  person's next send press, and a pointer press anywhere in the window counts (a frame inside it included). Text the
  person adopted and sent — an accepted next-prompt suggestion, text `chat.insertText` put in the composer — counts as
  theirs. VoiceOver / Switch Control activating the send button may raise no input event: no mark (safe side). The
  server's checks (the setting, the record's fields, the run, the cap) stay what decides.
- Tests: `client/tests/own-words.test.ts` (send presses — no plain Enter, Space or IME —, one press one mark, windows,
  redeem once / words / conversation / expiry / order, waiting messages, the IPC sender check, fragments — short,
  pasted, negated —, the chat server's `memberTurn` only with a redeemed mark and never the next turn, a step or an app
  line using the mark up, an app line starts nothing), `tests/ipc-own-words.test.ts` (the real main: only the window's
  own send press, a subframe refused), `tests/chat-panel-helpers.test.ts` (one request carries the marks),
  `tests/ui/chat-panel.spec.ts` 「own words: …」 (the composer's send and 「再生成」 carry the mark, a Skill's 実行 none) —
  mutation-checked.

## Narrowed turns and とまり's tools (とまり design 2026-11-30 §3-1, §5-2, piece T5)

The tools are split, not described (owner: 「説明文で頼むのではなく、道具で分ける」). The general part names no special
conversation: `client/shared/turn-tools.ts` (`TurnTools`, `CONSULTATION_TOOLS`, `agentCanNarrowTo`) and
`features/chat/narrowed-turn.ts` (`TurnNarrowing` — which conversations are narrowed, `NarrowedTurn` — their tools,
refusal and own reads; `narrowedConnection`, installed as `ChatServerConfig.createConnection`; `turnToolsOf`). A narrowed
turn may also carry its conversation's own `prepare` (each model request, applied after the narrowing and never widening
it: the agent's own tools, 「Web で調べる」 and 「ブラウザ操作」 stay as narrowed whatever it returns) and `inputMessages` (what
the agent reads of the visible conversation; the chat server asks `connection.inputMessages` before `agentInputMessages`) —
とまり's session (T10, "とまり's conversation"); only `resumeId` and `contextCompaction` are taken from `prepare`'s answer, so it
can neither widen nor drop anything else. An id of とまり's shape is narrowed whoever's it is (its `prepare` refuses one not
opened for the member signed in now). A refusal from the connection (`createChatModel` throwing) ends the turn and its
record token and answers 400 with the words. Test: `client/tests/tomari-turn.test.ts` (through the real chat server).
`ChatServerConfigDeps.narrowing` is handed in by the composition root; absent, every turn is as before. とまり's
narrowing is `features/tomari/turn.ts` `tomariTurnNarrowing({ isTomari, isHanded, reads, prepare, inputMessages })` with `client/shared/tomari-tools.ts`
(`TOMARI_TOOLS`, `tomariAgentRefusal`) — the one place that says "this is とまり" (T4, T6, T10 reuse it); main.ts builds it
(T10) with `insightsListProvider`, `tomariRequestsProvider` and `calendarUpcomingProvider`. **In the main process and `client/shared`, only とまり's own modules and the IPC surface (`main.ts`, `preload.ts`, `ipc-contract.ts`) import とまり's
modules**, types too (`architecture-boundaries.test.ts`; a general module takes the port instead).

- とまり never gets: any of the agent's own tools but its read and question tools, nor an MCP server the app did not
  start (request `ownTools: 'read'`; Claude Code: the allowlist `tools: CLAUDE_READ_ONLY_TOOLS` — Read, Glob, Grep,
  AskUserQuestion, ToolSearch — so a tool a newer CLI adds is not given by default, `strictMcpConfig: true` — the
  member's claude.ai connectors, `.mcp.json` and plugins' servers do not load —, and `CLAUDE_READ_ONLY_DENIED` as a
  second layer; plus the sub-agent tool held to its read-only helper, "Sub-agents"); 「Web で調べる」 and 「ブラウザ操作」 (their factories answer nothing, and `narrowedConnection`
  strips them from every model request of the conversation — first turn, resume, recovery — as the one choke point,
  installed as `ChatServerConfig.createConnection`); 「もう一方の AI に聞く」 (`TurnTools.secondOpinion` false, owner
  decision 2026-11-30: its material is the visible conversation, so after ［忘れて］ words from before the forget could
  reach the other vendor's AI — `narrowedConnection` drops `secondOpinion` from every request, and the chat server's
  `secondOpinionOffered` keeps the turn from being told of it — `client/tests/tomari-second-opinion.test.ts`, through the
  real chat server —; an ordinary consultation keeps it); Google Drive's tools; the inbox's judgement and reply check (its
  tools are made as for a read token); record actions the AI may run only at the member's request (no `ai` in `who`)
  or that end the record (`to` a final state: 完了・中止・引き受ける・AI が判断して終わりにする …) and `records_undo` (T9's card
  the member presses instead, D19); actions that take a person or tell anyone (`notify`: 担当を替える, 見てもらう, a
  prepared やること handed over) — **期限を変える only on a やること of the member's alone** (owner decision 2026-12-10: 頼んだ人 and 担当
  both the member and no one else's turn, so nobody else is told; in a turn the member started; read again right before at the
  version given, `notOwnRecord`, else `OTHERS_NOT_HERE`; a handed consultation the same) — and its `records_create` makes only the member's own owner-only record:
  no `personal` / `folder` / `place`, `personal: true` sent, a person field (`assignee`, `reviewer`) refused before any
  call (`OTHERS_NOT_HERE`; T8's 頼む案 card asks someone else, D7). `records/tools.ts` `RecordTurnTools`,
  `records/tool-providers.ts` `tools` (and the turn's `reads`, handed in with its narrowing).
- とまり gets two reads on its record token: `insights_list` (`features/insights/tool.ts`: the watch's answer for the
  member's session, read again past a minute; an unconfirmed answer — off line, never checked — gives no items; each
  record read again with the turn's token, an unreadable one left out and only counted) and `tomari_requests_list`
  (`features/tomari/tools.ts`: T2's file of the signed-in member; records by id only, each title and state read again
  with the turn's token, an unreadable one leaves no id or title, only `notShownRecords`; a request whose every record
  is out of sight says `unknown`; records past the call's 40 reads are `recordsNotReadNow`, never called lost; a
  handed-off consultation named from this PC's history or `gone`). Titles are outside values. Also
  `calendar_upcoming` (`features/calendar/tool.ts`, U3): the member's own calendar up to 14 days, read with the
  session, a private event's time only (`calendar.md` "とまり's tool"). And one tool that passes
  words on, `tomari_relay_tell` ("Passing words to another consultation" → 「とまり's 「伝える」 tool and card」).
  **「あの件どうなった？」** (memo 62, owner decision 2026-12-02: とまり follows only what it handed on, never every
  consultation): `tomari_consultations_about { recordId }` (`features/tomari/consultations-tool.ts`, read only) finds the
  member's consultations of that 件 on this PC — the origin lineage read with the turn's token (`record-lineage.ts`; a record
  the server answers not there — `RECORD_NOT_FOUND` / `RECORDS_DISABLED` / 403 / 404, `readForLineage` — answers as none;
  offline or a server error is not "none": the start unread → `{ error: 「いまは調べられません…」 }`), the company's chat history summaries handed in by main.ts, ordered by
  `consultationAbout` (`chat-ui-and-history.md` "One consultation per 件"); titles are outside values. The chat draws its
  first answer as the link that opens the consultation (`consultation-reference.ts` `referenceFromTool`, as
  `read_consultation`'s). Test: `client/tests/tomari-consultations.test.ts`.
  **「渡した相談の結果を読む」** (orchestrator design 2026-12-04 stage 0-C, D-O7): `tomari_handed_results { ids, part?, offset? }`
  (`features/tomari/handed-results-tool.ts`, read only) reads the consultations とまり handed on — an id must be a request
  of the signed-in member's とまり file for this company, or the consultation such a request names; anything else is
  refused with one wording whether or not it exists, and never looked up (I12). Deleted (the history's `get` is null),
  or `gone` in the file → `gone`, nothing read (checked again after the memo read). It reads the last answer (the last
  reply's words after its last tool marker, `lastAnswerOf`) or the hand-off memo (`consultations/service.ts`
  `readValidMemo`, the same check as `read_consultation`'s); titles and texts are outside values with
  `OUTSIDE_VALUE_NOTE`. Its budget is its own, made per turn: ≤ 8 ids a call, 6 KB of text per consultation per call
  (the rest with `nextOffset`, refused when the text changed since or was not read this turn), 64 KB of answers and 24 calls a turn; `search_consultations` / `read_consultation`
  keep 4 calls / 20 KB (D-O7b). Only とまり's own turn gets it (`turn.ts` `handedResults`), not the consultations it
  handed on. Test: `client/tests/tomari-handed-results.test.ts`.
- **「まとめて片づける案」** (T9, N12, D19; `client/shared/settle-proposals.ts`, `records/settle-proposal-tool.ts`): a turn
  without the actions at request (`actionsAtRequest: false`, general — today とまり's) that the member started gets
  `records_propose_settle { items: [{ id, action }] }` (≤ 20) instead. It **writes nothing**: each record read with the
  turn's token, its action allowed only by `settleActionOf` (an `ai_on_request` action that moves the state, no approval,
  no argument but the actor — 完了・アーカイブ・引き受ける・終わりにする・もう返した・済んだ) from the record's state now, and
  **only the member's own records** — the field `ai_on_request` names holds the member (`aiOnRequestField`, the signed-in
  member from `ChatServerConfigDeps.memberId`; unknown → nothing), as for the AI's at-request path, never someone else's
  やること an admin or requester could end on screen (independent review). The
  card (`data-settle-proposal`, stored as `settleProposals`) holds **ids, actions and versions only**, never a title. The
  renderer's `SettleProposalCard` reads each title / state with the member's session when it comes into view, as a plain
  read (`recordViews:topics`, which now also answers `stateLabel`, additive — never the card read's 「開いた」 signal); its
  one press (`pressSettleProposal`) acts only on `settleTargets` — ticked **and shown with its title now** (never one
  loading, unread or out of sight; Codex review) —, each read again and run through `tasks:act` (session) at
  exactly the card's version with the note 「まとめて片づけました」 — a moved version or `VERSION_CONFLICT` is skipped and
  said so —; ［取り消す］ is `tasks:undo` of the entry that press made (`tasks:act` now answers `entryVersion`, additive),
  offered again after a passing failure and not after `AI_ASKED_UNDO_STALE_CODES`.
  A re-mounted card (tab switch, restart) offers the press again; the version check makes a second press skip what the
  first one did. In とまり's conversation its press or ［やめる］ takes the card's 「頼んだこと」 off the member's turn
  (`CardAnsweredContext`, "「頼んだこと」 above the inbox").
  Test: `client/tests/settle-proposals.test.ts`, `tests/ui/chat-panel.spec.ts` 「「まとめて片づける案」…」 (mutation-checked).
- **「頼む案」 and the consultations とまり handed work to** (T8, N8, D7; `client/shared/ask-proposals.ts`,
  `records/ask-proposal-tool.ts`). Giving a やること to another person reaches them at once, so **とまり's turn and every
  consultation とまり started** (`tomariTurnNarrowing`'s `isHanded`, required: main.ts passes
  `TomariStore.startedByTomariAnywhere` — any request of the signed-in member's とまり, in any of their companies on this PC,
  whose handoff names the conversation; it throws when it cannot tell — a company's file unreadable or put back from its
  backup —, and a throw narrows) never create one: the handed consultation's tools are
  `TOMARI_HANDED_TOOLS` (an ordinary consultation's, with `othersInRecords: false`: `records_create` refuses a person field
  with `OTHERS_NOT_HERE`, makes only the member's own owner-only record, and no record action that takes or tells a
  person). It stays so after the member writes in it (the tools follow who started it, never the turn) for as long as
  とまり keeps the request (「全部忘れる」, or a finished request dropped past the file's limit, makes it an ordinary
  consultation again, as §5-2's "the member's own words make it ordinary"). **Still open in a handed consultation** (owner's
  call, listed in the PR): connector plugins' writes and approval requests, `decisions_record`, job proposals, 「ブラウザ操作」
  and the member's own MCP connectors — only records naming a person are closed here. Both get
  `records_propose_ask { title, assignee, due?, folder | wholeCompany | bundleId, basisId? }` as a narrowed turn's read
  (not offered by `records/tools.ts`): it **writes nothing** — the 案件 and the record it came from (`basisId`) are read with
  the turn's token (missing / unreadable → no card), exactly one place is required (`PLACE_NEEDED`: the AI asks the
  member), the folder is a company path (`shareFolderOf`) — and draws the card (`data-ask-proposal`, stored as
  `askProposals`, `awaitsAnswer`): title (editable in place), the person's name read with the member's session when shown
  (`absences:get`'s members; not a member now or not read → ［頼む］ disabled), due and 見られる人. ［頼む］
  (`pressAskProposal`, session only) reads the source record again as a plain read (`recordViews:topics`, which now also
  answers `version`, additive; never the card read's 「開いた」 signal) — another version, or gone, creates nothing —, refuses
  the member themself as the person (`self`), then
  looks for an open やること of exactly that title the member asked of someone else (`tasks:list` read fresh, its
  `askedOfOthers` items, `askedAlready`; up to the list's 200 open requests: a second press
  or a card shown again after a restart creates nothing again), then the app's `tasks:create` as the task list's 「頼む」
  (acceptance, place and who may be asked are the server's). Two windows pressing the same card at the same moment can both
  pass the look-up (no server-side key yet). **Every other consultation the member is in** (U4, D7) gets the same tool:
  `records/tool-providers.ts` adds `askProposalProvider` when the turn brings no reads of its own (a narrowed turn's carry
  theirs) and can show cards, and not on a token bound to a run (「AI の番」, a job, a step: nobody presses there). Its
  `records_create` keeps its placement and still goes to the server, which refuses another person
  (`AI_ASKS_BY_CARD`, `records.md` "Where the AI puts a request"); the tool's words say so (`PLACEMENT_WORDS`). Test:
  `client/tests/tomari-ask-proposals.test.ts` 「…an ordinary one too」, 「no card tool where nobody presses it…」.
  **「ひとこと（あなたが貼る）」** (D8 stage 1, `client/shared/nudge-texts.ts`, `features/tomari/nudge-tool.ts`): とまり's
  `nudge_text_draft { text, person?, recordId? }` draws a card the member edits and copies (［コピーする］, the clipboard
  only); ACB sends nothing (the in-ACB notice is 「知らせる案」 below). Test: `client/tests/tomari-ask-proposals.test.ts` (each guard
  mutation-checked).
  **「知らせる案」** (場面1 段2, N9, U2; `client/shared/nudge-proposals.ts`, `features/tomari/nudge-proposal-tool.ts`): とまり's
  turn only (not a handed consultation) gets `nudge_propose { recordId, person }`, which **sends nothing**: it reads the
  やること with the turn's token (missing / unreadable → `NOT_FOUND`), checks it waits for that person now — its
  `next_actor`, else its `assignee`, and it has a state (`NOT_WAITING` otherwise; the server decides again) — and draws the
  card (`data-nudge-proposal`, stored as `nudgeProposals`, `awaitsAnswer`): the やること's title as read, the person's name
  read when shown (not a member now or not read → ［知らせる］ disabled), the app's words only (no words of the AI reach the
  colleague; the server stores none). ［知らせる］ is the member's own `notifications:nudge` → `POST /nudges { recordId, to }`
  with their session (`notifications.md` "A colleague's nudge"); the answer is read strictly (`nudgeOutcomeOf`: only
  `{ success: true, data: { sent: true } }` is sent; `NUDGE_ALREADY_TODAY`, `NUDGE_NOT_WAITING`, `NUDGE_RECIPIENT_CANNOT_READ`,
  `NUDGE_RECORD_NOT_FOUND`, `FEATURE_OFF` each a plain sentence that ends the card; an older server's 404 says it does not
  know it yet). A second press or a card shown again after a restart is the server's once-a-day refusal. Tests:
  `client/tests/tomari-nudge-proposals.test.ts`, `tests/ui/nudge-proposal-card.spec.ts` (mutation-checked: the waiting
  check, the strict answer, the member-id check before sending).
- An agent without `dropsOwnTools` (Codex, the API key) refuses a narrowed `read` turn (とまり's:
  `TOMARI_AGENT_REFUSAL`, also `tomariAgentRefusal` for the screen, which also needs `recordsMcp`), and refuses a request with `ownTools: 'read'` itself: a restriction that is
  not in force is never believed to be. Codex's とまり (design §5-3) waits until its turn can go without them.
- Still offered (owner's call): the agent's file reads (Read / Glob / Grep, the company-file tools; design §4-3 wants
  none), connector plugins' reads and update cards, mail drafts (sent only by the member's press), job proposals,
  「部署に出す案」, 「もう一方の AI に聞く」 when the member names it, app commands, `request_review`. The server refuses the AI's
  create naming someone else in every consultation (U4, `records.md` "Where the AI puts a request"), and its actions that
  hand a record to someone else (担当を替える, 見てもらう, 確かめる人・責任者: `AI_HANDS_BY_CARD`, owner decision 2026-12-01) —
  the 「渡す案」 card below. Test: `client/tests/tomari-tools.test.ts` (each guard
  mutation-checked; that chat-server uses `config.createConnection` is pinned by `chat-standing-instructions.test.ts`).

## 「渡す案」: handing a record to someone else (owner decision 2026-12-01, the U4 follow-up)

`client/shared/hand-proposals.ts` (the kind, `handArgOf`), `hand-proposal-words.ts` (its words, loaded with the card),
`records/hand-proposal-tool.ts` (`records_propose_hand`), `src/features/chat/api/handProposal.ts` (the press),
`components/HandProposalCard.tsx` (lazy, `appCardViews.tsx`).

- **Offered only in a turn the member started** (their own words: `memberTurn`, an act token not bound to a run) that can
  show a card, in every consultation (とまり's too; `records/tool-providers.ts`). It **writes nothing**: the record and the
  types are read with the turn's token; only an action whose one argument is a person the engine does not fill
  (`handArgOf`: 担当を替える, 見てもらう, 確かめる人を決める, 責任者を替える, a company's own such action) is carried
  (`NOT_HANDABLE` otherwise); a note the type asks for is required (`NOTE_NEEDED`). The card (`data-hand-proposal`, stored as
  `handProposals`, `awaitsAnswer`) holds ids, the action and its label from the type's definition (the app's words), the
  person's id, the note (editable in place), `noteRequired` and the version read — never a title (read with the member's
  session when shown, a plain read).
- **［渡す］** (`pressHandProposal`, session only): the record read again (`recordViews:topics`; another version or gone →
  nothing), the member themself refused (`self`), an empty required note refused, then `tasks:act` at exactly the card's
  version with exactly the card's person and the note as shown; `VERSION_CONFLICT` reads as changed. The server decides
  as for the record's own buttons. ［やめる］ changes nothing.
- The AI is told in the tool's words and `AI_ASKED_INSTRUCTIONS` (naming the member themself stays the AI's at request).
- Tests: `client/tests/hand-proposals.test.ts` (each guard mutation-checked: the turn's gate, the card gate, one person,
  the note, the strict read, the press's version / gone / self / note / conflict), `tests/ui/hand-proposal-card.spec.ts`
  (`hand-proposal-card-ui.html`: nothing until ［渡す］, the exact action with the note as edited, a changed record and
  ［やめる］ act on nothing), `app-cards.test.ts` (its released names).

## The app's cards (とまり structure check 2, 2026-11-30)

The cards a reply carries — approval, 「定期の仕事の案」, 「部署に出す案」, 「まとめて片づける案」, 「伝える」, what the AI did at the
member's request, a mail draft, 「どの案件の議事録ですか？」, an outside system's write, Drive's 「上書きする」, a 「ブラウザ操作」
plan and inspection — have one shape (`client/shared/app-card.ts`): a kind is declared once in its own module
(`appCardKind`: its data part `data-…`, its part id prefix, its stored message field, its strict `read`, and
`latestWins` / `awaitsAnswer`), listed once in `client/shared/app-card-kinds.ts`, and drawn from one list in
`src/features/chat/appCardViews.tsx`. A tool hands a card on as an `AppCardPart` (`appCardPart(kind, card)`, the only
way to make one) through one `onAppCard` (`AppCardSink`): the chat server pushes it into the reply as it is; the record
tools (`RecordToolsOptions`), the tool providers (`RecordToolTurn`) and a narrowed turn's tools
(`NarrowedTurnContext`) get the same sink. Absent = the turn cannot show cards: the tools that exist only to make one
(「部署に出す案」, 「まとめて片づける案」, 「伝える」) are not offered or pass nothing. The history keeps each kind's cards in its
field (`StoredAppCards`, part of `ChatSession` messages; the names are released and never change) and `cardOrder`
(`storedAppCardsOf` / `appCardPartsOf`; `chatSessionMessages.ts`).

- **The shape carries, it never decides.** What a card's press does stays the card's own: its IPC, the member's session,
  the exact payload it shows, the version it was made from, the server's checks. Nothing here authorizes anything.
- **A new kind touches no general module**: its module, one line in `app-card-kinds.ts`, its card and one line in
  `appCardViews.tsx`, and the tool that makes it. `client/tests/architecture-boundaries.test.ts` fails when the chat
  server, its config, the narrowed turn, the stored history, its conversion, the chat panel's parts or とまり's count
  (`asked.ts`) import a kind's module (`CARD_CARRIERS`; exceptions with their reason only shrink: today the chat server
  still makes the two 「ブラウザ操作」 cards from the plan id its factories hand it), and when a declared kind is not
  listed or has no view. `client/tests/app-cards.test.ts`: kinds never share a part type, field or prefix; cards of
  several kinds come back in their order; only `awaitsAnswer` kinds are counted.
- A kind marked `awaitsAnswer` calls `CardAnsweredContext` with its id on a press and on 「やめる」 (`cardAnswered.ts`); one
  that forgot stays counted as not pressed (seen, never a silent 「済みました」).

## Passing words to another consultation (「伝える」, とまり T6, design §5-5 / N11)

`client/shared/relay.ts` (pure, knows no とまり), the one mouth `electron/features/relay/mouth.ts` (`createRelayMouth`),
とまり's wrapper `electron/features/tomari/relay.ts` (`createTomariRelay`: the only place that says "this is とまり").
① ［答える］ and ③ the review hand-off (「After a review」) use the same mouth; no other way of delivering words into a consultation.

- **Without a press only the person's own words**: `relayAuthorized` — `own-words` authority (a turn with this turn's
  redeemed marks, "The person's own words"): the words are `isOwnWordsFragment` of them **and** the target is the one
  consultation whose title contains `naming`, itself a verbatim fragment, not kana alone and not overlapping the words
  passed on (`namedConsultation`: the AI cannot pick 「金額」 of 「金額は税込で」 to steer it to 「金額の確認」; two or more, or
  none → not named). Titles are this PC's (an automatic one is an AI's): at worst a name is ambiguous or points to another
  consultation of the same person, shown in とまり's conversation. `pressed`: the person's ［伝える］ (or ①, ③), main's redeemed mark for exactly the words shown. Anything
  else is `proposal`: nothing recorded, nothing sent. とまり's turn without own words (an app line, a resume, a
  re-delivery) gets proposals only. `RELAY_MAX_CHARS` 2,000; one AI turn: `RELAY_PER_TURN` 3, one per target.
- **とまり's own wording, with a basis** (orchestrator design 2026-12-04 §2-5, D-O8 as Codex's second review corrected
  it; D-N6 accepted the risk left; loosened by the owner 2026-12-04 夜 「とまりの自由度を上げる」): `basis` authority — the
  words are とまり's, sent along with `basis`, any verbatim part of this very turn's own words (`isRelayBasis`:
  `isOwnWordsFragment` — never an earlier turn's or a result's, at least 2 characters, so 「OK、それで」 or 「それで」 of
  「それでお願いします」 count — and not negated or conditioned at **any** place it occurs: what follows it in its sentence (a
  line break or 。！？ ends one, never a half-width dot) is nothing, a final particle or the request to pass it on
  (`REQUEST_TAIL`, an allow-list: 「、と伝えて」「でお願いします」 — so 「B社は税込で｜出し直さないで」「…｜出し直さずにおいて」
  「それで送る｜のは保留」 are cards whatever word turns them), with no negation, doubt or condition in that tail
  (`TURNING_TAIL`: 「…、と伝えないで」), and nothing before it in its sentence makes it a condition (`CONDITIONAL_BEFORE`:
  「もし」「A社なら」「B社の場合は」); a negative request whole to its end is a basis as said (「Cは要らない、と伝えて」)), to a consultation in `startedBySource`. とまり's wrapper fills that list from its file for the person the turn is for
  (`startedBy`: requests whose hand-off really started and is not `gone`) — never from the AI's `requestId`, which then
  also records the relay under the file's request. Anything else (no basis, another of the member's consultations, no own
  words, a gone one) is a proposal as before. What the target reads separates whose words are whose
  (`relayMessageText` kind `wording`): the frame 【とまりからの伝言：とまりの言葉です（ご本人の頼みそのものではありません）】, the
  member's words under 【元になったご本人の言葉（そのまま）】, とまり's under 【とまりの言葉】 (brackets inside both neutralized,
  so neither forges a heading), and an optional `quote` (text from other consultations, ≤ `RELAY_QUOTE_MAX_CHARS`) only as an
  outside block (`wrapOutsideText`) — without a press only with とまり's wording to such a consultation (with the member's
  own words to another, a quote makes it a proposal), and with a press. A relay sent as とまり's wording that is sent again
  by the press keeps reading as とまり's words with its basis (`RelayPass.wording`, the wrapper's `held`); a basis given
  to a consultation とまり did not start falls back to the member's own-words rule. The target gains nothing either way (`appSent`, the
  relay mark); its tools stay a handed consultation's (`TOMARI_HANDED_TOOLS`). Left, as decided: とまり may still mix what
  it read elsewhere into its wording; the basis, the target check, no new power, the card and ［取り消す］ while waiting bound
  it. The card says 「とまりの言葉で伝えます」 with the basis (`RelayCardRef.basis`, `quote`, optional: an older app reads the
  card without them). Tests: `client/tests/tomari-relay-card.test.ts` 「とまり's own wording goes by itself only…」,
  「short words of this turn are a basis too…」 (and still a card to the member's own), 「anything else is a card…」 (no
  basis, a result's or an earlier turn's basis, another consultation with a claimed `requestId`, no own words, negated,
  cut before or inside a negation, a stop or a doubt after it, a relay negated after a comma, a condition after or
  before it, negated in another place, a decimal point, only in a pasted text, one character, a quote with
  own words elsewhere, gone, queued), 「a relay sent as とまり's wording that could not be delivered…」, 「neither とまり's words nor a quote can forge…」, 「the stored card keeps the
  basis…」 (each mutation-checked).
- **Targets**: `relayTargetRefusal` — never the source (とまり itself), only a consultation in this company's history on
  this PC (`RelayTargets.consultations`), never an automatic one (`automatic`: 「AI の番」, a job's or a plugin step's run).
  Only とまり has the tool, and an app line never starts とまり's AI: no loops.
- **Written down first** (`RelayRecorder`, とまり's file through `forSignedIn`, taken once per turn or press — by id
  only, never the words): `pending` before the offer to the target's tab (`RelayDeliveryPort.offer`), `sending` before
  that tab sends (`begin`, once per relay, only that tab's company and consultation; a `sending` that cannot be written
  leaves it waiting; `requeue` puts a send the chat server refused as busy back to `pending`, written first, and the tab
  drops the unsent message), then `delivered` / `failed`
  (`settle`; `delivered` from `pending` — "it was there already" — only when the history has the message). A record
  that cannot be written stops it. `cancel` only while `pending` (「取り消す」). No window takes it → `failed`.
- **Never twice**: the target's message id is `relayMessageId` (`relay-<from>-<id>`); a relay found in the target's
  history is settled `delivered` and not sent; `failed` / `unsure` (after a restart, T1's `tomariAfterRestart`) go again
  only with `pressed` authority (`not-pressed` otherwise), only to the consultation recorded (`other-target`), after
  that look.
- **No escalation**: the relayed message is sent `appSent` with the mark (chat-ui-and-history.md 「とまりが伝えました」);
  `latestMemberText` never reads a relayed message (`isRelayedMessage`: a relay id, or any `relay` field at all — one
  that disagrees with the id or sits on a plain id still takes power away, never gives it back), so no own words, no
  `memberTurn`, no `askedTargets`. For showing and "never twice" the id's mark wins (`relayMarkOf`). Its text is `relayMessageText` (a fixed frame 【とまりからの伝言：ご本人がとまりに頼んだことです】 + the
  words; `relayWordsOf` takes the frame off for the bubble).
- **Into a running turn only when the person asked to tell it** (owner decision 2026-12-17 A): `relayMaySteer` (pure,
  `relay.ts`) — `own-words` authority only (never `pressed`, `basis`, a quote or とまり's wording), and in **every** place
  the naming occurs in the person's own texts, its sentence (not a question, the name not inside a quotation) holds the
  words passed on **and** an affirmative request to tell them, in one of two shapes: 「<name>（の相談）に、<words>と伝えて」
  (`TELL_NAME_TO_WORDS` + `TELL_AFTER_WORDS`) or 「<name>に伝えて：<words>」 (`TELL_BEFORE_WORDS`); the request is an
  allow-list (`TELL_REQUEST`: 伝えて／言って／知らせて, 〜といて／ておいて／とけ, ください／お願い — so 「伝えてはダメ」
  「伝えてある」「伝えてもいい？」 never match; 「<name>に伝えて」 needs a mark before the words — 「伝えてほしくない」 is not
  a request), and before the name in its sentence only a pointer or a call (`TELL_BEFORE_NAME`: さっきの・あの・例の …;
  a time or a condition — 「明日」「承認が下りた時だけ」「もし」 — makes it the next turn). The quotation check counts from
  the text's start (a quotation may hold sentences). The words may say no
  themselves. Then the mouth (`RelayMouthDeps.steer`, main.ts → `chatTurns.steerRelay`) writes `sending` **before** the
  push and answers `waiting` with `steering: true`; `steerRelay` puts it only into a running, not stopped response of
  that company's consultation (`running` with the same `appSessionId` and `companyId`), as the steer record
  `{ id: relayMessageId(mark), text }` under part id `relaySteerPartId(mark)` — main decides it, the renderer never marks
  words as relayed. Read → `delivered`, never offered. `unavailable` (no turn, an agent without steering — the API key —
  , not taken) → back to `pending` and offered to the tab as below. `not-delivered` (the turn ended before the AI read
  it) → the same, with the offer's `unreadSteerPartId` (`readRelayOffer` keeps only the relay's own) so the tab removes the
  unread part as soon as it gets the offer (`useRelayDelivery` `dropSteerPart`). `unsure` → 「届いたか分からない」, never
  sent again by itself: a push that threw, or one the agent could not confirm — `SteerOutcome`'s `…-unconfirmed`
  (`agents/steering.ts`): a Claude CLI without lifecycle frames, a Codex `turn/steer` sent but never answered
  (`CodexRpcUnanswered`: timeout, closed connection), a Claude query that ended after the CLI took the instruction
  but before it said whether it read it. The member's own steering reads those as before
  (`memberSteerStatus`). In the target it reads 「とまりから（あなたの頼み）」 (`STEERED_RELAY_LABEL`,
  `SteerInstruction` by `steeredRelayMark`; framed apart, never the person's 「作業中に追加した指示」), and
  `steerAsText` gives that label when the conversation moves to another agent. A steer record in the history is never taken for 「届いていた」 ("never twice" looks for the message id only): a push
  is counted only by the agent's answer, so 「届いたか分からない」 goes again only by the member's press, as the next turn. 「止めて」 is not steering: the member's ［停止］. Tests: `client/tests/relay-steer.test.ts`,
  `tests/ui/chat-relay.spec.ts` 「words main pushed into the running turn…」 (mutation-checked).
- **Otherwise the next turn, never into a running one**: the target's tab sends it as an ordinary next request when
  `relayTabStep` says `deliver` (not while its AI works, asks a question / an approval, or the person's own messages
  wait); never through the member's steering. The chat server refuses a relayed last
  message while a request of that consultation is being prepared or its response runs (`chatTurns.isBusy`: every
  `/api/chat` request holds its consultation with `preparing` from its arrival until its response runs, so a relay
  cannot slip in between the two; 409 `RELAY_TARGET_BUSY`).
- **What the next turn is, per agent** (read in the code, 2026-11-30): an ordinary `/api/chat` request. With a stored
  session of the same provider and model (`resumeSession`) only the last user message's text and files go
  (`agentInputMessages(messages, resumeId)`): Claude Code as the SDK query's prompt with `resume: <session>`; Codex as
  `thread/resume` (`threadId`, `excludeTurns: true`) then `turn/start` with that text. Without one (another provider or
  model, or none) the visible history goes (Codex: 「ユーザー:」/「アシスタント:」 lines after its preface). Either way the
  relayed text arrives as the turn's user message; nothing agent-specific is needed.
- **The window side (T6 b)**: `main.ts` makes `relayMouth` — targets from this company's chat history
  (`history.list`, `history.get` for "has this message"), `automatic` = a run this app holds in that consultation
  (`aiTurnClaims.runsConversation`: a record's 「AI の番」, a job's or a plugin step's run) — and sends each offer
  (`RelayOffer`, `relay:offer`) to the window that shows the target (`webContentsForSession`), else the main window;
  `relay:withdrawn` to every window. `features/relay/ipc.ts`: `relay:begin` / `relay:requeue` / `relay:settle` only
  from the main frame of a window that shows that consultation (`showsConsultation`), and the mouth checks the relay
  is that consultation's. とまり's wrapper takes `relayMouth` where とまり's store is made (T10).
- **The target's tab** (`src/features/chat/hooks/useRelayDelivery.ts`, in `ChatPanelChat`): takes offers for its own
  conversation (`readRelayOffer`, strict), keeps them while `relayTabStep` says `wait`, refuses one of the person's
  remembered automatic consultations (`isAutomaticConsultation`, `relayTargetRefusal`; main refuses a held run's) with
  `failed`, settles `already`, and otherwise asks `relay:begin` (`{ ok }`; `{ ok: false, wait: true }` when only
  「送るところ」 could not be written: the tab keeps it), **looks again** (the conversation, `relayTabStep`) and sends it
  through `sendTurn` as the app's message (`appSent`, id `relayMessageId`, `metadata.relay`, no own-words mark, never
  the records the person dropped on the input; `sendTurn` itself refuses a relay for another conversation, while a turn
  runs or while a send of the person's is being prepared). One relay at a time per tab (`startingRef` until it is in
  flight). The turn's end (`onFinish`, with the request's error from `useStreamingChat`'s `onRequestError`) decides with
  `relayTurnOutcome` / `relayRequestRefusal`: read (a reply, or taken and stopped) → `delivered`; the server's JSON
  refusal before the turn → the message leaves the conversation (and its saved copy) and `failed`, or for
  `RELAY_TARGET_BUSY` `relay:requeue` and a growing wait (1 s, doubling, ≤ 30 s; nothing tries it sooner, so a server
  still busy is not asked in a loop); broken after it began → `unsure` (`settle` accepts it only while `sending`), the
  message kept. If removing a message cannot be saved, nothing is settled (it stays 「送るところ」, after a restart
  「届いたか分からない」). It tries again when the tab becomes free (the queued-send flush's `onIdle`, the end of a send,
  the history restored). A consultation no tab, window or other pane shows: the main pane opens it behind the shown one
  only when `offer.reopen` (the person's press) and hands the tab the offer (`ChatInputRequest` `relay`); without a
  press, or for another company than the one on screen, it settles `failed` (「伝えられませんでした」, design §6-3).
- **The bubble** (`components/RelayedMessage.tsx`): a relay-marked message is drawn apart from the person's bubble —
  「とまりが伝えました（あなたの頼み）」 and the words without the frame (`relayWordsOf`), no edit. Pressing it opens
  とまり's conversation (`OpenRelaySourceContext`, `src/features/chat/relay-source-context.ts`): the chat panel provides
  it only while a pinned conversation with that `relaySource` is there (T10's gate), else the bubble is not a button.
- **とまり's 「伝える」 tool and card** (T6 c): `tomari_relay_tell` (`features/tomari/relay-tool.ts`) is handed in with
  とまり's turn only (`turn.ts` `relay`, T5's wrapping place; the general parts know only `NarrowedTurnContext`: the
  conversation, the turn's own words — the chat server's redeemed marks, null for a step's run or consultation —, the
  id of the person-side message the turn answers (`memberMessageId`, an id only) and `onAppCard`, "The app's cards"). It goes through `createTomariRelay.forTurn` (the mouth's rules: own words verbatim to the one named
  consultation go by themselves; anything else is a proposal). Every call not refused puts the app's card into the reply
  (`data-relay-card`, stored as `relayCards`: relay id, target id, the words; never a title); a turn that cannot show a
  card passes nothing; a `requestId` must be one of the member's requests. The wrapper holds each card's words and
  target in memory (`held`, ≤ `TOMARI_RELAY_HELD_MAX`): after a restart a proposal is gone (the card says to ask again).
  **The card** (`components/RelayCard.tsx`) shows only main's answer (`relay:cards`: state, the target's title read
  now, `canSend`), read again on `relay:changed` (sent by the wrapper's recorder after each write). **［伝える］**: the
  renderer asks `chat:markOwnWords` for exactly the card's words at that press, then `relay:press` with the mark; main
  (`registerRelayCardIpc`, the main frame of a window that shows the source: `showsConsultation`) lets the wrapper send
  only the held words to the held target (`pressed` authority), after the gate (`shown`), the member's とまり
  of that company (`isTomari(id, company)`, after the gate's wait), the card being that conversation's and company's,
  and the mark redeemed for exactly those words in that conversation — a copy that differs, no mark, another window or
  conversation sends nothing; a press refused before that still uses its mark up. `relay:cards` answers `canSend: false`
  while the gate is off. Known limits: a relay sent by itself whose reply is then lost (stopped, regenerated, 「全部忘れる」)
  has no card left (its 「頼んだこと」 still shows it); a dropped proposal's words stay in とまり's conversation as its text;
  held words are not cleared on sign-out (only that member's とまり id can press them).
  **［やめる］** on a proposal drops its words (a later press: `not-held`); on 「伝えられなかった」 it writes `cancelled`;
  「届いたか分からない」 has none (it may have arrived; Codex review); **［取り消す］** on a waiting one is the mouth's
  `cancel`; nothing once sending or delivered.
  Tests: `client/tests/tomari-relay-card.test.ts` (own words by themselves with a card, proposals otherwise, one per
  target, no card → nothing; the press: only the held words and target, a mark for other words / none / another window /
  not the member's とまり / the gate off / another conversation's card refused; drop, cancel, never a delivered one; the
  failed card again by the press; the tool only when handed in; the chat server's own words only with a redeemed mark;
  the stored card), `tests/ui/tomari-relay-card.spec.ts` (main's states on the cards, the mark for exactly the words
  shown, a refusal, ［やめる］, a change read again, the bubble opening とまり) — mutation-checked.
- Known limits: a closed automatic consultation is forgotten from the remembered list (`forgetAutomaticConsultations`),
  and a finished job's or plugin step's consultation is in no list (main refuses only a run it holds now): such a one is
  an ordinary consultation by then (no step tools, no own words), reached only as any other. An offer whose tab or
  window closes before it is sent stays 「待っています」 until とまり's ［取り消す］ or the next start (then
  「伝えられませんでした」; its card offers ［伝える］ again only while this app run holds the words).
- Tests: `client/tests/relay.test.ts` (authority and naming, budget, tab step, the mark and the older app, never own
  words, the history, the mouth's refusals / order / once / again / other target / requeue / cancel, とまり's sign-in
  binding and no words in its file, `chatTurns.isBusy` from arrival to the response's end, the chat server's 409 while
  another request is being prepared, the offer read strictly, the turn's outcome and the refusal, the IPC sender check,
  `begin`'s `wait`, `unsure` only while sending, `reopen` only for a press), `tests/ai-turn-claims.test.ts` (「伝える」
  refuses a held run's consultation), `tests/ui/chat-relay.spec.ts` (waits for the running turn then goes as the next
  one, the app's message without own words, the bubble, never twice, busy → back with its message removed and no
  immediate retry, refused → `failed` and removed, broken → `unsure` and kept, the person's send during `begin` goes
  first, dropped records stay for the person, main's refusal / an automatic one / an unopened one without a press send
  nothing) — mutation-checked. The
  older-app claim was also checked once by hand against `origin/main`'s `chatSessionMessages.ts` (2026-11-30): its
  re-save keeps id, words and `appSent`; the mark comes back from the id.

## とまり hands work to a consultation (「相談に渡す」, とまり design §3-4, §5-4, §6-3, N6, piece T7)

Files, research, Skills and browser work go from とまり to an ordinary consultation it starts behind the shown one.

- **The opener is 「AI の番」's.** General, naming no とまり: `features/chat/hidden-starts.ts` (main) sends the main window
  `chat:hiddenStart`; its main chat pane (`paneId === 'chat'`, the company's) opens a background tab
  (`src/features/chat/hooks/useBehindRequests.ts`, one request per tab, so 「AI の番」's and these never take each other's
  place) whose request `hiddenStart` claims once with the tab's conversation id (`chat:hiddenClaim`); only an answer is
  sent, as the app's words (`appSent`: the handed consultation never gets the member's power, §5-2), with an ordinary
  consultation's tools (no step). A refused claim closes the tab and deletes its empty copy. Both invokes come from the
  main window's main frame only (`showsConsultation(event, companyId, null)`).
- **Today's status, translated once.** The tab tells main each change of its status's state and kind (today's rule,
  `consultationStatus.ts`; `chat:hiddenStatus`), and `closed` when its status goes (tab closed, pane gone); once moved to
  a window of its own, that window's reports (chat-windows `onWindowStatus` / `onWindowClosed`) take over: 「別ウィンドウで
  開く」 removes the tab before it asks for the window, so a tab's `closed` ends the start only when, `HIDDEN_CLOSE_GRACE_MS`
  (5 s) later, no window of its own shows it. The main window closing, reloading or losing its renderer ends every
  start not in a window of its own (`mainWindowClosed`; `createMainWindowHost` `onPageGone`). `client/shared/tomari-handoff.ts` `tomariHandoffAfter` is the one translation into the
  handoff's words (structure check rule 4): working, needs-you → `needsYou` (any kind), failed, unseen → `finished`
  not seen, idle after it worked → `finished` **seen** — the same event that clears 「新着」, so there is no second
  "seen" mark; an idle before it worked is the fresh tab. Closing while it works or waits for an answer
  (`closeStopsTheAI`) is `interrupted` (「止まりました」); a stopped one never moves again.
- **The queue** (`features/tomari/handoff.ts`, the app's, not the AI's): a request is written to とまり's file as `queued`
  before the window is asked, and as `working` with the tab's conversation before the claim answers (no record, no
  start; the same request id again gives the same one — the tool mints one per turn, so a turn run again is a new
  request until T10 hands it the member's message id). At most `TOMARI_HANDOFF_LIMITS.running` (4, orchestrator design
  2026-12-04 D-O2) work at once — `working`
  ones, starts not claimed yet, and turns waiting mid-way for an approval or an answer (`closeStopsTheAI`: they go on
  once answered, without asking the queue); 「確認をお願いします」 comes after the turn and frees it —, two whose folders overlap
  (`tomariFoldersOverlap`; the tool's `folder`, null = writes no files) never together; the rest wait, a day at most
  (`notStarted`); why one waits is the queue's (`TomariHandoffWait`: `slots` / `folder` / `noWindow`). A start never
  claimed within 2 minutes goes back to waiting; one whose AI never worked within 2 minutes is `failed` (as 「AI の番」
  gives up), **its running turn is stopped** (`stopWork` → the chat turns' `abort`, reason `handoff-given-up`) and it
  stays followed as `givenUp`, holding its slot and folder for another 2 minutes and until it is not seen working: a late
  start (the PC woke up) is stopped — once: a turn after that is the member's own (they may go on in it, as the stop's
  sentence says) and is never stopped by the queue (Codex review) — and never makes more than `running` work at once;
  its record stays 「止まりました」. After that it is no longer followed (`forget`): what its consultation does is the member's (they may go
  on in it). Test 「a late start (the PC woke up)…」 (mutation-checked). The folder is the AI's word (a scheduling hint,
  not a write limit). The words to send are in memory only (after a restart a waiting one did not start, T1).
- **For whom.** The turn's tool takes the handle (`forSignedIn`) when the turn's tools are made; every write goes through
  it, and once the sign-in changed the request is no longer followed. A request the file says is under way but this run
  does not follow is settled by T1's restart rule when the next request comes (`tomariAfterRestart`).
- **Lines.** A finish not seen, the member's turn, or a stop puts one app line (`appLine`, fixed words
  `TOMARI_HANDOFF_LINE_WORDS`, ids only in its id: `tomariHandoffLineId`) into とまり's conversation through the same handle; it never starts
  とまり's AI (T4). The screen reads the line's id (`tomariLineRef`) and draws under it, from 「頼んだこと」 as read now, the
  handed consultation's name and — on a 「あなたの番」 line while it still asks — its question with the row's own
  ［答える］ (`components/TomariLineAbout.tsx`, the same `TomariAnswerBox` and `tomari:answer`; the chat's
  `kept.appLineExtra`); nothing of it is kept in the line (orchestrator design §2-3 (b) 2).
- **One turn's hand-offs are one group** (orchestrator design 2026-12-04 §5, §6, stage 1): the tool hands the turn's
  `NarrowedTurnContext.memberMessageId` (the chat server's: the request's last message when it is a user message; an id
  only; one too long for its line groups nothing) as `TomariHandOff.groupId`, kept as the request's `messageId`. A turn
  run again on the same message (［続ける］, 再生成) whose group already has its line starts a group of its own (the id with a
  short suffix), and a turn stopped meanwhile hands nothing more on (`signal`). A group is closed once no
  turn of とまり is prepared or runs (`busy`: main.ts asks the chat's `isBusy`; a later turn is another message, so another
  group). When every hand-off of a group of `TOMARI_GROUP_MIN` (2) or more settled (finished, stopped, not started,
  gone), `tomariGroupsDue` gives its 「全部終わった」 line (`tomariGroupDoneWords`: how many finished, never a title) with a
  fixed id `tl-<group>-done` (`tomariGroupLineId`, no time): the queue asks after each write, when a turn of とまり ends
  (`ChatServerConfig.turnEnded` ← chat-turns `responseEnded`, once no response of it runs) and whenever 「頼んだこと」 is
  read (`asked.ts` `groupsDue`: a line the app stopped before writing goes in then); the store refuses an id it has, so
  it goes in once. Tests: `client/tests/tomari-handoff.test.ts` 「one turn's hand-offs are one group…」, 「a group whose line…」,
  「the chat says when…」 (mutation-checked: the busy check, the fixed id, the group of one, the end hook's check). The screen's save of an older copy keeps such lines (`saveConversation`: an app line the file has and
  the copy lacks stays). An open とまり conversation shows such a line at once: appending one tells the screen
  (`tomari:changed`, as every change of the state file), and the pinned conversation reads its stored copy again and
  appends only the app lines it does not show yet (`KeptConversation.onStoredChange` → `useKeptAppLines`,
  `storedAppLinesToAdd`: by id, never twice, never a reply or the member's words) — never while a reply streams or before
  its history is restored (tried again once that ended, so a streamed reply is never replaced). Tests:
  `client/tests/tomari-store.test.ts` (an app line tells, the member's words do not), `tests/ui/tomari-conversation.spec.ts`
  「a line main puts in while とまり is open…」 (at once, once, after the reply — mutation-checked). ⑥
  「とまりから」: `tomari:handedConsultations` (ids from とまり's file, main window's main frame, only where とまり is shown) for
  T12's list.
- **Followed wherever it is open** (the second structure check, finding 1): a handed consultation open in a tab or window
  this run did not start — opened from the list or 「頼んだこと」's ［開く］／［見る］, after its own tab closed, after the app opened
  again — still moves its request. The main window tells main the status of every tab holding a handed consultation (T12's
  `useTomariAsked`, from the chat's `consultationStatusOfConversation`; state and kind only, once per change:
  `tomari:observeHandoff`, main window's main frame, only where とまり is shown, written through the handle taken before
  the gate is asked), and a consultation's own window does through `onWindowStatus`. `handoffs.observe` translates it with
  the same `tomariHandoffAfter` from the facts in the file, its first status counted as after work (`sawWorking`), so
  opening a result is 「見た」 (today's 新着 → 見た) and answering a 「確認をお願いします」 moves it on; a request this run follows
  is left to its own tab; a cut-off one (`interrupted`) stays 「止まりました」 when merely opened and moves once its
  consultation is seen going on (working, asking, a new reply: the member went on in it; owner 2026-12-10). A tab restored in the background at the app's start counts as
  opened (as the list shows no 新着 for it either). Tests: `client/tests/tomari-asked.test.ts` (opened from the list →
  seen; the app opened again → opened and answered → moves on; another window, another consultation: nothing —
  mutation-checked), `tests/ui/tomari-asked.spec.ts` (the statuses told, no words).
- The tool `tomari_hand_off` (`features/tomari/handoff-tool.ts`, made per turn by `turn.ts` with `NarrowedTurnContext`, as
  「伝える」): only where とまり is shown (T10's gate `tomariGate.shown`, asked at the call) and only in a turn of the member's
  own words (`ownWords`: an app line, a resume or a re-delivery hands nothing on). **Several distinct jobs per turn**
  (orchestrator design 2026-12-04 §4 I2, I3, D-O1, D-O3; replaces 11/30 §5-4 「1つの頼みで1つまで」): the turn's intake
  ledger (`tomariTurnIntake`, pure in `tomari-handoff.ts`; the tool holds one per turn) counts a job at the call's first
  synchronous step, before any await, up to `TOMARI_HANDOFF_LIMITS.perTurn` (8) — the ninth is refused at once
  (「1回に渡せるのは8件までです」). The same job (`tomariHandoffJobKey`: folder, 件, title and first message, spaces and
  Unicode forms tidied) asked again waits for the first call and gets its answer with `sameAsBefore`; a different first
  message is another job (never merged silently). A job not handed on (not written, gate or 件 not checkable) gives its
  place back; each job is independent (one not written does not refuse the others). The answer is the queue's outcome in
  fixed words (`TOMARI_HANDOFF_ANSWER_WORDS`: 「受け付けました。始めています。」, 順番待ち with its reason, この件はもう渡してあります,
  …; I7 — never 「始めました」: a start is the window's), plus `outcome`, `waitReason` and `takenThisTurn` (the titles this turn
  took, so the AI sees what it already handed on). The fields of the answers before (`handed`, `requestId`, `state`,
  `reason`, `consultations`, `outsideNote`) stay: kept conversations hold them and the chat draws the link from
  `consultations`. Test: `client/tests/tomari-handoff.test.ts`, `tests/ui/hidden-starts.spec.ts`
  (each guard mutation-checked).
- **About a 件** (memo 62): `recordId` (optional) names the record the work is about. When its 件 already has a consultation
  on this PC (the same lookup as `tomari_consultations_about`) nothing is started: the answer `handed: false` names it (the
  chat draws the link; the words go there through 「伝える」). Otherwise the new consultation takes that record as its main
  topic: `TomariHandOff.topicRecordId` → the hidden start's owner → `chat:hiddenClaim`'s answer `{ message, topicRecordId? }`
  (additive; only a record id) → the tab's `setTopic` before its first save — so a task's topic instructions and the
  AI's new-file links apply to it, and the next ［この件を相談する］ finds it. A record not readable now is as none given; when
  the 件 could not be checked (a read failed and nothing was found) nothing is started (「いまは調べられません…」), never a
  second consultation tied to nothing. A hand-off about the same 件 this run still follows (waiting for a slot, started
  but not in the history yet, or just given up on) is not handed on again (`outcome: 'alreadyHanded'` with its request id;
  Codex review of #1080). **Decided by the queue** (I4): the tool reads the lineage (the await), then hands
  `TomariHandOffMatter` (the lineage and the consultations' list taken right then) to `handOff`, which checks the hand-offs
  it follows and `consultationsOfMatter`, and writes and enqueues, in one synchronous step — two calls about one 件 at the
  same time never both start. Same 件 = one is in the other's lineage (parent and child, either order); siblings are two 件
  (`record-lineage.ts`). Test: `client/tests/tomari-consultations.test.ts` 「one consultation per 件 when calls come
  together」 (same 件 together, parent and child reversed, siblings, unreadable — mutation-checked).

- **A handed consultation's cards in 「頼んだこと」** (orchestrator design 2026-12-04 stage 2c, D-N4, I19–I21): under each
  row, the cards its handed consultation shows, read from that consultation's stored history each time
  (`features/tomari/handed-cards.ts`, `tomari:handedCards`, main window, where とまり is shown; requests not 済みました, the
  latest 30; each consultation's latest 20 messages; a hand-off still waiting or known gone is not read; cards of this
  company only; the screen draws a part only of a mirrorable kind too; read again on each change of とまり and on each
  save or deletion of a handed consultation's history, `chatHistory:changed`, once per burst). Only kinds declared **`mirrorable`**
  (`AppCardKind.mirrorable`, code only) are handed to the screen, as reply parts, and drawn by the chat's own drawing
  (`appCardElement`, handed in by AppShell as `drawCard`): the same component, IPC, session and server check, and the card
  still belongs to the consultation it came in. Declared (each only with its own once-only press, a single source of its
  state and the five cases tested — two presses, a stale version, an answer that did not come, the kept copy not being the
  state, a press racing its withdrawal; owner 2026-12-04 夜 added the last three): **the approval card** — its press is
  serialised and compare-and-set on the server with the content's hash (approvals.md "Used once"; server tests 「used once:
  two approvals at the same moment…」, 「…stale…」); in one window both places share the request's state and 「結果が分かりません」
  (`approvalStore`, `useUnknownResult`), so the second shows 済み／処理中 at once; a consultation in its own window does not
  share them — there a second press is refused by the server and the card then reads the request again. The inbox already
  draws the card outside its consultation. **The 「定期の仕事の案」 card** — read from the server whenever shown
  (`jobProposalStore`), an unknown answer read again (`unknownResult.ts`), submit answered once and revise compare-and-set
  on the fingerprint (server `job-proposals.test.ts`). **The ブラウザ操作 plan card** — only the plan id kept, the plan read
  whenever shown (`planStore`), approve / claim / permit / cancel / confirm compare-and-set on the server (server unit
  `browser-plans.test.ts`). **The mail draft card** — the server's record is its one state: drawn outside its consultation
  it is read now (`appCardMirroredElement` → `MirroredMailDraftCard`; AppShell hands that as `drawCard`), never the copy the
  history kept (sent or thrown away: not drawn, the list is of what is not over yet), and any card of it refused because the draft moved (`NOT_DRAFT`, `SEND_IN_PROGRESS`, `NOT_UNKNOWN`
  without the draft) reads it again; the send is claimed once with the hash shown (outbound-mail.md "Sending"; server
  tests 「two people pressing 「確かめて送る」 at the same moment…」, 「a lost answer: `unknown`…」, 「discarded during either
  await…」). Not declared, and why (an `awaitsAnswer` one among them is counted in 「ほかに…［開く］」, the rest stay in their consultation): the drive overwrite, settle,
  share, AI-asked, minutes-bundle and plugin-operation cards show the kept copy and keep an unknown answer, if any, in the
  component only; the ask proposal has no authoritative guard against a second create; the ブラウザ操作 stopped card's answer
  posts a message into the conversation it is drawn in; the relay, nudge and hand proposal cards are とまり's own. A new
  kind is declared only with those five tests. Every other card
  waiting for an answer (`awaitsAnswer`) in the latest reply with cards is counted: 「ほかに確かめてほしいカードがN件あります」
  ［開く］ (the consultation at that message). Tests: `client/tests/tomari-handed-cards.test.ts` (mutation-checked: the
  declaration list, the company, the kinds, the gate, the hand-offs read), `tests/ui/tomari-asked.spec.ts` 「a handed
  consultation's mirrorable card…」, `tests/ui/mail-draft-card.spec.ts` 「drawn outside its consultation…」 (read now, read
  again after a refusal, a kind not mirrorable never drawn — mutation-checked).
- **What a handed consultation made** (「作ったもの」, orchestrator design 2026-12-04 stage 2b, I17, I18, D-N3; Codex design
  review 3): recorded by the app when it happens, never read from an AI's words — a company file a turn created (the chat's
  `fileCreated`, wrapped in main.ts beside ③'s `madeFiles`) and a Drive put the app's own tool reported done and new
  (`DriveToolsDeps.onPutDone` ← `RecordToolProviderDeps.driveMade`: file id, put id, whether the local file was in a private
  folder — never a name or a link; an update or a replay is not 「作った」). Kept per request in とまり's state file (`made[]`,
  an additive top-level key; ≤ 50 per request, past it `more` → 「ほかにもあるかもしれません」; a put done later through the card
  or a check is not listed; it leaves with its request)
  for a consultation とまり handed on only (`features/tomari/made.ts`). **Checked again whenever shown or opened** (I18):
  `tomari:made(companyId, root)` (main window, where とまり is shown) names a company file only when it is in the registered
  company folder as written and where it resolves, with no link on any segment, a regular file, not in a folder left out,
  and — inside private folders (scope repositories cloned in the company folder: their own `.git`, every one on the way) —
  each one the member reads now (`readableFresh`: the server's answer got now, ≤ 3 s; none → not, never an earlier answer);
  the `root` must be a registered company folder whose private scopes' record names this company; otherwise it is counted (「ほかにN件（いま見られない場所のもの）」),
  and one gone from disk is dropped. A Drive file is never named (「Google Drive に置いたファイル」); one put from a private
  folder is counted only. **［開く］** (`tomari:openMade`, ids only — main reads the record again —, with the press's mark for
  `tomariMadeOpenText`): the app's own viewers for `TOMARI_MADE_APP_KINDS` (the path goes back and AppShell opens a tab), the
  Mac's default app (`shell.openPath`) only for `TOMARI_MADE_MAC_KINDS` (documents and media; never an app, installer, script,
  `.command` / `.terminal`, a `.webloc` / `.inetloc` / `.fileloc`, a macro document or an archive), a Drive file's page built
  from its id (`driveFileViewUrl`, fixed host); a file opens at the real path it was checked at; an OS error is never
  handed on. Older Office formats (`.doc`, `.xls`, `.ppt`) may hold macros and are not on the list. Residual: a file swapped between the check
  and the OS opening it (the press, the kinds list and the check right before keep it small). The screen: `TomariMadeList`
  under a row of 「頼んだこと」. **Records too** (owner decision 2026-12-17 B): a record the chat's records tool created in
  a handed consultation (`records_create`'s success → `onRecordCreated` → `ChatServerConfigDeps.recordMade` →
  `made.recordMade`), kept by id only (`TomariMadeEntry.records`, additive; `readTomariMade` keeps only `RECORD_ID_RE` ids,
  in the same cap, `tomariMadeWithRecord`), shown as `{ kind: 'record', recordId }`; the screen names one only by a title
  read with the member's permission at that very reading (`readAskedRecordTitles`, again with every reading of 「作ったもの」
  and each time the list is unfolded, in batches of 200 — the record views' limit; only the latest reading lands), else counts it, and its ［開く］ is the app's
  `record.open` (the record tab's own read decides). Tests: `client/tests/tomari-made.test.ts` (each guard
  mutation-checked).
- **How it ended** (owner decision 2026-12-17 B: no fixed prose; the app reads signals; `client/shared/tomari-report.ts`,
  `components/TomariReport.tsx`): once a handed consultation's turn is over, `tomariReportOf` gives one of the three ends
  the owner named — 終わった (`result`), 止まった (`stopped`), あなたが要る (`yourTurn`, or a finish whose latest reply
  still holds a card waiting for an answer) — what needs the member (an approval, a question, a check — from its status's
  kind, `tomariRowAsks` —; cards waiting, the `tomari:handedCards` count `others`; a mirrorable card shown again is not
  counted: it may be pressed already) and how many things the app recorded it made (named in 「作ったもの」). Nothing is
  read from a reply's words; the AI's only signal is the existing, validated `request_review` (「確認」). Working, waiting
  or unknown: no report; 済みました (`done`, the member is done with it — its cards are no longer read, so nothing could say
  one still waits): none either, the row says it; and only a consultation とまり handed on (in `tomari:handedConsultations`),
  never a card in とまり's own conversation; one whose consultation is gone from this computer (`gone`) keeps its report
  without a link. The report's line, 「作ったもの」, a finishing's line and a line's 「about」 load lazily, in one chunk
  (`components/LazyTomariResults.tsx`; the words in `client/shared/tomari-report-words.ts`): the startup bundle's budget. An older app reading とまり's file drops `records` on its next write (owner:
  no old-app branches); the reader holds files, Drive puts and records to the one cap together. Shown under the row of 「頼んだこと」 and under とまり's app line about it (needs as links that open
  the consultation, the made list with its links), and as a compact badge beside 「とまりから」 in 「AIへの相談」
  (`PinnedStarted.report`, the state word with the whole line as its name). Tests: `client/tests/tomari-report.test.ts`,
  `tests/ui/tomari-asked.spec.ts` 「how a handed consultation ended…」 (mutation-checked).
- **A group's finishing** (orchestrator design 2026-12-04 stage 2a, I13–I16c, D-N1, D-N2, D-N5): 「終わったら比較表に
  仕上げて」. The AI reads the intent and passes `finish { words, folder }` on any `tomari_hand_off` call of the turn; the app
  checks where it came from — `words` must be a verbatim part of one of the member's own texts of this turn
  (`isOwnWordsFragment`), and the queue keeps that whole text with it (`takeFinish` → `groups[].finish` in とまり's
  state file: an additive top-level key; an older app keeps it untouched). One per group: the same again is `same`,
  another `other`. Words with a condition, a negation or quotes around them (`tomariFinishAsks`, a short table; 「終わったら」
  and its kin are when, not whether), words that do not say a finishing (`FINISH_VERB`: 仕上げ, まとめ, 表に … — a match
  proves only that the member wrote them) or are under 4 characters, a folder of `''` (the whole company: no area to hold
  it to) or with a dot segment other than `.personal` (`.git`, `.claude`: their files run commands), are `ask`. Decided
  only once the group closed (no turn of とまり runs, in `groupsDue`): the members are fixed then (and kept past the
  requests' cap until it is decided, `prunedTomariRequests`); every member finished (`tomariFinishReady`: stopped, not
  started, gone or missing never count) and each material still on this PC → handed on as the request `fin-<group>`
  (`tomariFinishRequestId`; the group says `handed` — with what it holds the consultation to — and then the request is
  written, in one synchronous step; a stop between the two reads back as `resume`, never a start; one per group, I14) **without a press** only when not
  `ask` and the member's agent can drop its shell (`enforceable` ← registry `dropsOwnTools`; Codex cannot: its sandbox
  writes the whole working folder and the write guard does not see its writes, so its `confirm` line says the AI cannot
  be held — `why: 'agent'`). Loosened by the owner 2026-12-04 夜: also after the app was closed meanwhile (the store
  keeps an `awaiting` one whose group was closed — members fixed — and notes `restartedAt`; a member cut off by the stop
  is 止まりました, so that group asks as before; one whose group was not closed yet is `resume`, D12: what it holds may be
  only part of what was asked) and however late (no day's expiry: only a week of waiting, `TOMARI_FINISH_WAIT_MS`, asks as
  `expired`); such a start's line says so (「止まっていた間に終わったN件を、いま仕上げ始めました。」 / 「時間のかかったN件が全部
  終わったので…」). Otherwise it waits for the member's press with one
  app line each (`tf-<group>-confirm|partial|resume|expired`, fixed ids, `tomariFinishLineWords`): ［仕上げる］／［ある分で
  仕上げる］／［やめる］ (`tomari:finish`, main window, with the press's mark; `seen` = the finished members shown — changed →
  refused; a second press → `not-offered`); ［仕上げをやめる］ also on the group's row while it waits. Its first message is
  the app's template (`tomariFinishMessage`: the member's whole text quoted, where it may write, each material's title
  and last answer as outside text). One handed on without a press is **held** (`enforced`, D-N5, I16b): its turn gets
  `TOMARI_FINISHING_TOOLS` (`ownTools: 'files'` — read and Write/Edit/MultiEdit only, no shell, subagent or Skill; no
  ブラウザ操作, Drive or 「もう一方の AI に聞く」; an agent that cannot drop its own tools refuses the turn) and its writes the
  write area `{ within: folder }` (`write-guard.ts`, as written and where it resolves, never inside `.git` / `.claude` /
  `.agents`; `{ nowhere }` when it writes no files), its file reads held to the company folder (`reads: ['']`), through
  `stepWriteArea`. Handed but not knowable whether it is one → its tools as one, no area; とまり's file not readable at all →
  handed as before (a broken file never takes the shell from every consultation). **Until the member speaks there**
  (owner 2026-12-04 夜): the first turn with their own words in it (redeemed marks — never a relay, an app-sent line or a
  step; the chat's `ownWordsTurn`, asked before the turn's tools and area) lets it go from that turn on: the queue's
  `memberSpoke` writes `enforced: false` with `releasedAt` (the moment kept; an older app reads an ordinary handed one),
  so its tools are `TOMARI_HANDED_TOOLS` and no write area; the carried private-read mark stays. A handed finishing that holds its
  consultation (enforced or carrying a private read) keeps its group and its request past the file's caps
  (`tomariFinishHolds`). One
  started by a press is an ordinary handed consultation. A material that read a private folder (private-read-guard's mark,
  noted when it moves and again at the start) passes it on: the finishing's conversation carries `CARRIED_PRIVATE_READ`
  every turn (`ChatServerConfig.carriesPrivateReads`), so its public writes ask (I16c). A group with a finishing (not
  cancelled) gets no ［まとめを聞く］. Tests: `client/tests/tomari-finish.test.ts` (each guard mutation-checked; the loosening:
  「the app closed meanwhile…」, 「…a member stopped…」, 「a day passed…」, 「conditional words…after a restart…」, 「the member's
  own words in a held finishing…」, 「the chat asks to let go only…」, the agent's line),
  `tomari-tools.test.ts` 「a files-only turn…」.

## After a review: 「AI に直してもらう」 (とまり design §2-4 場面2, §5-5, §6-1 #20, N15, piece T13)

`client/shared/tomari-review.ts` (pure: what is handed on, the words), main's `features/tomari/review.ts` +
`review-ipc.ts` (`tomari:reviewTarget`, `tomari:reviewHandOff`, main window only), the general
`features/chat/made-files.ts`, the renderer's `features/tomari/reviewEnd.ts` (a small store fed by the editor's
「完了した」, `files-and-editor.md` "Document review") and `components/TomariReviewChoice.tsx`.

- **Only where とまり is shown**: after ［レビュー完了］ the renderer asks `tomari:reviewTarget` (T10's gate; null → no
  box, the review ends as before). The box: 「AI に直してもらう」／「このまま（あとで）」; stage 1 asks every time (D23).
  「人に見てもらう…」 (U5) is the third button. **Nothing starts until a press.**
- **「人に見てもらう…」** (とまり design N19, piece U5; `components/ShowToPerson.tsx`, `api/showToPerson.ts`
  `readDocumentOpeners`, `client/shared/show-to-person.ts`): its press asks, with the member's session, the member list
  (`absences:get`) and the server which of the others could open the document (`viewers:canOpen`, `records.md` "Who can
  see it": answered only for a file the member reads, ids only, never a place; ≤ 200 ids a call, so a larger company is
  asked in batches and combined — any batch failing offers nobody). **Only those are offered** — never the
  member, never anyone the server did not name, nobody when either read fails, and nobody when a やること may not link the
  document (a private folder's: 「…資料を開ける人に、直接知らせてください」). Choosing one draws T8's 「頼む案」 card
  (`AskProposalCard`, heading 「見てもらう案」; `material` = the document, title 「『<name>』を見る」, seen by the document's
  department — `showPlaceOf` — or the whole company for a file at the top). Its ［頼む］ (`pressAskProposal`,
  `src/features/chat/api/askProposal.ts`) asks the server again for that person and `linkable` before `tasks:create` with
  `files: [document]`: someone who lost access meanwhile → 「この人はいま、この資料を開けません。何も作っていません。」, nothing
  created. Not remembered: each review end asks again (D23). The whole box (`TomariReviewChoice`) loads lazily from
  `app/editorReviewFrame.ts` (the startup bundle). Tests: `tests/ui/doc-review.spec.ts` 「「人に見てもらう…」…」 (only who can
  open it, the member and a non-opener never; ［頼む］ asks again and links it; lost access meanwhile and a document that
  cannot be linked create nothing), `src/features/tomari/api/showToPerson.test.ts`, `tests/tomari-ask-proposals.test.ts`
  「「人に見てもらう」…」, `tests/tasks-list.test.ts` 「「人に見てもらう」 (U5)…」 — mutation-checked.
- **What goes**: the member's own comments of the review just completed (not resolved, written under the reviewer's own
  name), each body verbatim and the words it is about quoted as an outside title — listed in the box before any press.
  Other people's completed reviews' comments, a comment someone else put into the member's file, and every reply
  (`others`) are never the member's words: when there are any, 「AI に直してもらう」 first shows them and only ［ほかの人のコメントも伝える］ adds them, in one
  outside-text block (`wrapOutsideText`); ［あなたのコメントだけ渡す］ sends none of their words. At most
  `RELAY_MAX_CHARS` (2,000): longer is refused with a sentence, nothing sent.
- **The press**: the renderer asks `chat:markOwnWords` in とまり's conversation for exactly the words, then
  `tomari:reviewHandOff`; main redeems that mark for exactly those words (none → `not-pressed`, a press refused earlier
  still uses its mark up), after the gate, for the member signed in (`forSignedIn`).
- **Where**: the consultation that made the document in this app run (the chat server's `fileCreated` from the agents'
  `onFileCreated`: a new file a consultation's turn wrote, never an unattended step's; `madeFiles`, memory only), if the
  relay mouth's own rule (`relayTargetRefusal` on its `RelayTargets`) takes it — through the mouth with `pressed` authority:
  its next turn, waiting while it works, the app's message (no power there), written first. Only once the words went
  (`waiting` / `delivered`) is it tracked in 「頼んだこと」: on the request already handed to that consultation, else a new one
  whose handoff is that consultation; its status changes only by `tomariHandoffPressedAgain` (`tomari-handoff.ts`: under way
  unchanged, otherwise 「見た」 finished, so its tab's next status moves it through T12's observe — a press, never by itself). Otherwise (unknown, gone, an automatic run's, after a
  restart) とまり starts a new consultation through T7's queue with the words as its first message. Either way one app line
  `TOMARI_REVIEW_LINE` in とまり's conversation (never starts its AI).
- Known limits: the maker is known only for a file it **created** in this run (not one it only edited, not after a restart);
  a consultation that only ever got ③'s words shows 「とまりから」 (⑥) as a handed one.
- Tests: `client/tests/tomari-review.test.ts` (the words and parts; to the maker through the mouth, waiting while it works,
  tracked, one request reused; no mark / gate off: nothing written or sent; unknown / automatic / gone → new consultation;
  the IPC's main window and the mark used up; the made-files map; the chat server's `fileCreated`),
  `tests/ui/doc-review.spec.ts` (hidden: no box; nothing before the choice; 「このまま」 sends nothing; the files byte for
  byte; the others wait for the press and stay out of 「あなたのコメントだけ」; with the press, inside the outside block) —
  mutation-checked.

## Instructions while the AI works (steering)

`client/shared/steer.ts`, `agents/steering.ts`, `chat-turns.ts`; renderer side `useSteering` /
`useQueuedSendFlush` (`chat-ui-and-history.md`).

- During a turn the input stays enabled; sending does not stop the AI. The renderer posts
  `POST /api/steer { appSessionId, text }`; the turn's `TurnSteering` hands it to the agent; it is
  shown as the member's bubble 「作業中に追加した指示」 (`data-steer`, history `steerInstructions`
  with `at`).
- Claude Code runs with `streamingInput: 'always'`; each instruction is a streamed user message
  with its own uuid (`query.streamInput`, started lazily; ending that iterable closes the CLI's
  stdin, so it ends only with the query). Delivery is read from `command_lifecycle` (`started`)
  and `result.user_message_uuids` (when the CLI advertises `msg_lifecycle_v1`; otherwise it counts
  as delivered). The provider stops at the first `result`, so a late instruction is
  `not-delivered`: `cancelAsyncMessage`, and if the CLI already started it as its own turn, that
  turn is `interrupt`ed before it runs tools; the renderer then sends the text as the next message.
- Codex: `turn/steer { threadId, expectedTurnId, input }` while the turn is active; an error =
  `not-delivered`.
- Fallback (an agent without `capabilities.steering` — the api-key mode —, attachments, slash commands, no attached turn yet, `unavailable` /
  `not-delivered`) — and every message sent with the button or ⇧⌘Enter (only ⌘Enter steers: chat UI memo item 4,
  `chat-ui-and-history.md`) —: the message waits as a chip above the input (`QueuedSendChips`, 消す puts it back) and
  all waiting messages go out as one when the turn ends; after a stop or error they return to the
  input. Choice prompts, approvals and both write guards work unchanged under streaming input.

## Next-prompt suggestions (Claude Code only)

`client/shared/prompt-suggestion.ts`; rules `src/features/chat/promptSuggestion.ts`; ghost text
`ghostSuggestion.ts` (CodeMirror).

- `promptSuggestions: true` + the provider's `onPromptSuggestion`. The CLI sends
  `prompt_suggestion` ~1 s after the result, after the UI stream closed, so the renderer asks
  `GET /api/prompt-suggestion/:appSessionId` after a finished turn (waits ≤ 15 s). The CLI stays
  silent on a first reply without tool use, when nothing is obvious, after errors, or with the
  member's `promptSuggestionEnabled: false`. The app spawns it with
  `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true`, otherwise it also stops near the plan's usage limit.
  The chat server logs only whether a suggestion came, never its text.
- `agents/recovery.ts` lets the native model finish when its stream ends normally: the provider
  keeps reading after closing the stream, and aborting there killed the CLI before the suggestion.
- Settings → 入力候補 「次の質問の候補を表示する」 (`src/shared/lib/promptSuggestionSetting.ts`, on by
  default): off → requests send `promptSuggestions: false` and the CLI is not asked.
- Shown as ghost text in the empty, idle input with no card/approval waiting. → or Tab (caret at
  the end) accepts; Enter stays a newline, ⌘+Enter sends; typing along keeps the rest; anything
  else or Esc dismisses. One per turn. Screen readers: `aria-describedby` + a polite live region.
- Preview `client/tests/chat-composer-ui.html` (`?theme=dark`, `?suggestion=…`); tests
  `client/tests/prompt-suggestion.test.ts`, `client/tests/steering.test.ts`.

## AI action log (monitoring M1) and turn abort handles (M2)

Tracker and target rules `client/shared/agent-events.ts` (pure); the event shape itself is the
wire contract in `shared/types/agent-events.ts`, re-exported (the server's side:
`agent-events.md`); tests `client/tests/agent-events.test.ts` (every tracker event passes the
server's `parseAgentToolEvent` unchanged), `client/tests/agent-tool-events.test.ts`. Sending to
the server: `agent-events.md` ("Sending from the app").

- **One event per tool call** (`AgentToolEvent`, `version: 1`): id, callId (tool_use_id / Codex
  item id), at, durationMs, conversationId (appSessionId), turnId, companyId, department (the
  chat's active department folder), agent, model,
  subagentType, tool, category (read / write / command / web / mcp-external / app-tool /
  subagent / question / other), target, decision (auto-allowed / member-allowed / member-denied /
  guard-denied / policy-default / policy-denied / stopped), guardReason (a code such as
  `read-only-folder`, `not-downloaded`, `reserved-path`, `private-read`, `dangerous-command` —
  never the message), outcome (ok / error / unfinished). Emitted once the call is over: a refusal
  at once (no outcome), an allowed call with its result, anything still open when the turn ends
  as `unfinished`.
- **Metadata only.** `describeTarget` is the only reader of a tool input: company-relative NFC
  paths (outside the company only `{ kind: 'outside' }`, plus `sensitive`: ssh / env-file /
  keychain / credentials / app-data — never the path; below a folder the turn's context names in
  `unnamedBelow` — a set watch's proposals folder, whose run folders carry customers' names,
  `jobs.md` "The set watch" — only that folder), program name + subcommand for a short
  allowlist (git, npm, pnpm, yarn, bun, pip, uv, brew, docker, gh, cargo, go; `python -m <module>`;
  `npx <package>`; `sh -c '…'` is read inside), `redirect: true` for `>` / `>>` / `&>` / `tee`,
  the hosts of URLs a command names (`hosts`, never the path or query),
  ≤ 5 programs per compound command, the web host, the MCP server + tool, the subagent type.
  No prompt, content, argument, URL path/query or message — a test feeds secrets and checks the
  serialized events. Categories need no agent id (tool names do not collide); app MCP servers
  (`APP_MCP_SERVERS`) are `app-tool`, `ask_user` / `AskUserQuestion` are `question`, the app's
  `mcp__acb_web__web_research` is `web` (target: the first given URL's host, never the question).
- **Where it is reported.** The host's `onToolEvent` (`AgentHostConfig`, plus `toolEventPaths`
  for home / userData); the chat server only adds `toolEventContext` (company, root, turn id, department) to
  the request. Each turn builds a tracker with `agents/tool-events.ts` `turnToolEvents`; every
  emission is wrapped (a failing recorder never reaches the agent). With `toolEventContext.onFileCreated` (also told to `ChatServerConfig.fileCreated`, which consultation made a file: "After a review")
  (a consultation about a task, `tasks-ui.md` "Consultations centre on the task") the tracker is
  wrapped by `watchNewFiles`: what a write is about to create is read when the call is decided or
  starts (`newFilesOfCall`, `client/shared/consultation-task.ts`: a `Write` / `writeFile` where
  nothing is, a shell command's literal redirect / `tee` target where nothing is — the write guard's
  `bashWriteTargets`, after a leading `cd <literal> &&` — Codex's `add` change), and told once the
  call finished ok with the file there. Test: `client/tests/consultation-task.test.ts`. Translation per agent:
  - Claude (`agents/claude-tool-events.ts`): the PreToolUse hook and canUseTool return a
    `ToolVerdict` (the unchanged CLI answer + its decision) and are recorded at one point each;
    PostToolUse / PostToolUseFailure (outcome, the CLI's `duration_ms`, the sandbox's violations)
    and PermissionDenied (`policy-denied`) are installed when a recorder is set; calls the CLI's
    permission rules refuse run no hook and are read from the message stream
    (`createDeniedCallWatcher` → `denied-read`, `agent-sandbox.md`); the query's end closes the turn.
  - Codex (`agents/codex-tool-events.ts`): command / file-change approvals (member's answer,
    paired by `itemId`), `item/started` / `item/completed` (Codex's own policy otherwise;
    `declined` = `policy-denied`; an MCP call's arguments reach only `describeTarget`);
    `finish()` closes the turn.
  - API key (`chat-tools.ts` `logCall`): inside the five tools.
- Limits: a call Claude's auto-mode classifier refuses without the PermissionDenied hook ends as
  `unfinished` (decision `policy-default`); Codex's sandbox decisions are not visible beyond the
  item status; titles, one-shots and hand-off are not logged.
- Recorder `electron/services/agent-events.ts` (created in `features/agent-control/wire.ts`, injected into
  `features/chat/server-config.ts`): a bounded ring (500) and one `[agent-events]` console line
  per event; its sink `services/agent-event-sender.ts` sends to the server (`agent-events.md`).
- **Turn abort handles** (`chat-turns.ts` `track` / `abort(filter, reason)` / `abortAll`, returned
  by `startChatServer` as `turns`): every response runs under an AbortController that follows the
  request's signal (the renderer's stop) and goes into streamText, so each agent stops its usual
  way. A main-process stop first pushes a transient `data-turn-stopped` part `{ reason }`
  (`stopped-by-admin` / `app-quit` / `job-ended` / `handoff-given-up`), cancels the conversation's tool approvals
  (`ToolApprovals.cancel`) and choice cards (`AgentInteractions.cancelConversation`), then aborts
  with the reason; the stream ends with an `abort` chunk carrying it (no error shown). For
  `stopped-by-admin` the reply first gets the text 「※ 管理者が停止しました。」 (`job-ended` and `handoff-given-up` say
  their own fixed sentence: a scheduled job's end, a hand-off とまり gave up on whose AI began late). The emergency stop
  calls it (`agent-stop.md`); agents also get the request's `toolStop` (a live check per tool
  call, decision `stopped`).
- **Which Skill** (`records.md` "Which Skill"): `withSkillSightings` wraps a consultation turn's
  host; a `Skill` call that ran (`skillLoadedBy`) also goes to `onSkillUsed` → main's
  `services/skill-use-reporter.ts` (folder name + git tree id + dirty, never a path; in a working
  folder the Skill shelf's version instead). Codex has no Skill tool: nothing is recorded for it.
  The same sighting also reaches the turn's repeat count when that turn offers the job proposal tools (`withSkillSightings`'
  third argument, connected by `repeatAskForTurn`; `jobs.md` "Asking after repeats (PR D)").
- **A working folder's company Skills** (`plugins.md` "The Skill shelf in the app"): the instruction
  texts join the system prompt, Codex gets `project_root_markers`, the rule files are named to an
  agent without `capabilities.ruleFiles`.
