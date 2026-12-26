# A business plugin for AI Company Builder

This repository holds one business plugin: its record types, steps, roles, settings and screens.
The core app is not changed here. The kit (`plugin-kit/` of the public core, version pinned in
`.acb-core-ref`) checks and previews it.

## Layout

```
<id>@<version>/            one folder per version; a released one (tagged) is never edited: copy it to a new version
  plugin.yaml              id, version, contract: 2, types, uses, roles, steps, hands, compute, ui
  types/<name>.md          a record type: fields, links, states, actions (who, via, note, args)
  steps/<name>.md          a step's procedure (what the AI does in that state)
  functions/<name>.js      a 業務の関数 a table cannot express
  ui/                      screens: html + js + css only; acb-bridge.js, acb-parts.css, acb-tokens.css come from the kit; ui/acb/ = its optional parts
                           (a table…, yours to change), ui/acb-look.css = their sizes and colours (kit README 画面の部品)
ui-src/<id>@<version>/<entry>/page.tsx  optional: a screen in React with the kit's parts and blocks; `acb-kit build-ui` writes ui/<entry>.js·.css
                           blocks (@acb/blocks) are a reference for meaning, not a frame: use one when it fits, otherwise write your own
                           component in ui-src/<id>@<version>/<folder>/*.tsx from @acb/ui parts + token classes (never bend the screen to a block)
<id>.sample.json           the sample company: people, roles, settings, records (fictional names only);
                           its "real" section says who is in the audience and, with a connector, which one
connectors/<id>@<version>/ with a connector only: its package the test company installs (a copy; never released from here)
<id>@<version>.sample.json optional: a released version's own sample, kept when the current one moves on
demo/script.yaml           optional: the one-file demo's script; test-ui plays it too
tests/ui/*.spec.ts         screen tests (Playwright, on the kit's fixtures, imported as ../../../core/plugin-kit/ui-test/fixtures)
package.json               only `"type": "module"`, so tests/ui load as ES modules like the fixtures (keep it)
acceptance/*.yaml          acceptance cases: examples and counter-examples a person approved (acb-kit test)
look-rules.json            optional: what people's corrections of the screens taught (acb-kit decided writes it, rules lists it); never edited by hand
acb-kit.waivers.json       optional: warnings let through, each with its rule, location and reason
.acb-core-ref              the core commit (40-character id) the kit is taken from
```

Locally, use CI's layout: the core and this repository side by side as `core/` and `plugin/` in one folder (`core`
may be a link to a checkout of `.acb-core-ref`), and run the kit as `node ../core/plugin-kit/bin/acb-kit.mjs …` from
`plugin/`.

**How to use the kit is in one place: `../core/plugin-kit/README.md`** — the commands and what each one proves, the
bridge's operations per version, 業務の関数 (`compute`), `hands`, waivers, the demo. Read it before writing; this file
holds only what this repository adds.

**To build or change a plugin, follow the skill `build-business-plugin` (`.claude/skills/`), whatever the request looks
like** (a talk, a file, "make me a board"). Its order is the rule: show the flow on one sheet (trigger → the AI finishes
→ a person checks) before `create` or any type; run each step the AI starts by itself for real (`run-step`) before any screen.

The fake bridge (`preview --serve`, `test-ui`) is for how screens look. Whether people may see, act and approve is
decided by the core: check it with `test` and `preview --real` before calling a change done. Both work for a plugin with
a connector and for one in ACB only.

## Rules

- A screen talks only through `acb.call(op, args)`, with the operations its `ui.bridge` version has (the kit's README).
  No fetch, no outside URL, no inline script, no storage — the app's
  frame refuses them and the checker fails on them.
- Talking with the AI is ACB's own (とまり, the 「AIへの相談」 panel): never build a chat in a screen (check warns,
  `ui-chat`). A screen tells ACB what it shows (`acb.screen.context`) and draws what the consult AI's tools hand it
  (`acb.consult.watch`); sending and approving are the core's sheet (`acb.runs.confirm`).
- An action a person presses gets `ai_on_request` (their AI may do it when asked) unless it is a decision kept as theirs,
  sending or deleting outside, money or an approval. Leaving it out elsewhere is the FDE's call, not yours.
- A screen may run an action only if its type lists `plugin` in `via`; an operation only as an
  approval request, and only if its use lists `plugin` in `via`.
- A screen that picks the op from a table declares the ops it may pick: `// acb-kit ops: records.query, records.act`.
- Settings are declared but the core does not read them yet: keep a company's own numbers in a record.
- CI fails on warnings (「! 確かめる」) too. Fix a warning; waive one (`acb-kit.waivers.json`) only when it is accepted on
  purpose, with a reason the reviewer would accept — never to get a PR green.
- **Acceptance cases are written and approved before the work** (`acceptance/*.yaml`, `src/real/cases.ts` in the
  kit for the form). You may add cases: one without `approved` runs and is reported as a proposal. Never change the
  steps or the expected results of an approved case to make it pass: that is a different requirement, and CI fails
  until a person appends `{ by, on, fingerprint }` under `approved` (the fingerprint `acb-kit cases` prints). Do not
  write that entry yourself; ask, with the reason and the diff. Never rewrite or remove an approval or an approved case.
- Names in the sample company and the screens are fictional. Never put a real customer's or
  member's name, an address or a key in this repository.
