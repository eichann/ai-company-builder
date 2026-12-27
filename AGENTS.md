# AGENTS.md

The project instructions live in [`CLAUDE.md`](CLAUDE.md). They apply to every coding agent,
Codex included: read `CLAUDE.md` first. If this file and `CLAUDE.md` disagree, `CLAUDE.md` wins.

The code is the source of truth, and a rule is a test whose name states the decision it guards.
There are no area rule files; the old ones (removed 2026-12-17) are kept at the git tag
`rules-archive-2026-12-17-final` — read one with
`git show rules-archive-2026-12-17-final:.claude/rules/<name>.md` only when stuck, and trust the code
where they disagree. The "why" behind decisions lives in the company's ACB開発 folder, not in
this repository.

The hard rules, in one line each:

- **Sync must never lose a member's work**: anything sync cannot resolve stops with local work intact.
- **The server is the authority**: client checks are for experience; the push checker and API decide.
- **Private folder names never leak** to someone who cannot read the folder (answers, errors, commits, `.gitignore`).
- **`shared/core` depends on nothing** (no Node built-ins, packages, Electron, React, database or git).
- **Browser automation has three layers** (top: the company's procedure says what may change; middle: reading and operating is the AI's judgment, no form or site rules in code; bottom: the app compares what is sent with what was approved): say which one a change is in (CLAUDE.md).
- **A test must guard something**, and each new guard is mutation-checked: remove or invert it and a test fails.
- **`docs/` is never committed**: this is a public (AGPL) repository; durable knowledge goes into tests and code.
- **Screen words are plain Japanese for non-engineers**: no Git, machine or jargon words; buttons say what happens, errors say what to do next (CLAUDE.md "Writing for members").
- **The owner merges**: open a PR, wait for all CI checks; never merge, use admin overrides or enable auto-merge.
