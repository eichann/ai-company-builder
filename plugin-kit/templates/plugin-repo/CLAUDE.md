# A business plugin for AI Company Builder

This repository holds one business plugin: its record types, steps, roles, settings and screens.
The core app is not changed here. The kit (`plugin-kit/` of the public core, version pinned in
`.acb-core-ref`) checks and previews it.

## Layout

```
<id>@<version>/            one folder per version; a released version (tagged) is never edited
  plugin.yaml              id, version, contract: 2, types, uses (connector, operations), roles, settings, steps, ui
  types/<name>.md          a record type: fields, links, states, actions (who, via, note, args)
  steps/<name>.md          a step's procedure (what the AI does in that state)
  ui/                      screens: html + js + css only; acb-bridge.js, acb-parts.css, acb-tokens.css come from the kit
<id>.sample.json           the sample company: people, roles, settings, records (fictional names only);
                           its "real" section makes it a test company on the real server (below)
connectors/<id>@<version>/ the connector's package the test company installs (a copy; never released from here)
<id>@<version>.sample.json optional: a released version's own sample, kept when the current one moves on
tests/ui/*.spec.ts         screen tests (Playwright, on the kit's fixtures, imported as ../../../core/plugin-kit/ui-test/fixtures)
package.json               only `"type": "module"`, so tests/ui load as ES modules like the fixtures (keep it)
acceptance/*.yaml          acceptance cases: examples and counter-examples a person approved (acb-kit test)
acb-kit.waivers.json       optional: warnings let through, each with its rule, location and reason
.acb-core-ref              the core commit (40-character id) the kit is taken from
```

Locally, use CI's layout: the core and this repository side by side as `core/` and `plugin/` in one folder (`core`
may be a link to a checkout of `.acb-core-ref`), and run the kit as `node ../core/plugin-kit/bin/acb-kit.mjs …` from
`plugin/`. A plugin starts from `acb-kit create <id> --kind acb-only` (records kept in ACB, no connector) or
`--kind connector` (a connector's records; the only kind `preview --real` and `test` run today).

## Commands (from the core checkout)

```bash
node plugin-kit/bin/acb-kit.mjs check   <path>/<id>@<version> --strict   # CI: 0 errors and 0 warnings
node plugin-kit/bin/acb-kit.mjs preview <path>/<id>@<version>        # who acts next, what starts by itself
node plugin-kit/bin/acb-kit.mjs preview <path>/<id>@<version> --serve   # the screens in the app's frame
node plugin-kit/bin/acb-kit.mjs test-ui <path>/<id>@<version> [--specs tests/ui]
node plugin-kit/bin/acb-kit.mjs preview <path>/<id>@<version> --real   # a test company on the core's real server
node plugin-kit/bin/acb-kit.mjs real call <person> <METHOD> <path> [json]  # as that person: {company}, {record:<sample id>}
node plugin-kit/bin/acb-kit.mjs real sink POST /__fake/faults '{"dropAnswerAfterWrite":1}'  # the practice outside service
node plugin-kit/bin/acb-kit.mjs real reset                        # back to the start (seconds)
node plugin-kit/bin/acb-kit.mjs inspect --as <person>             # what the test company runs, as that person sees it
ACB_KIT_COOKIE=… node plugin-kit/bin/acb-kit.mjs inspect --server <url> --company <id>   # the same on a real server
node plugin-kit/bin/acb-kit.mjs test <path>/<id>@<version>        # the acceptance cases on a fresh test company
node plugin-kit/bin/acb-kit.mjs cases --cases <path>/acceptance   # only their form and approvals
```

Before changing a plugin a company uses, run `inspect` as the person whose work changes: the versions it runs, its
types and operations, what their AI may write with or without approval, and (as an owner / admin) every install and the
field policies in force. It shows only what the server shows that person.

The fake bridge (`preview --serve`, `test-ui`) is for how screens look. Whether people may see, act and approve,
and what reaches the outside service, is decided by the core: check it with `preview --real` before calling a change
done. The test company is made from the sample (`"real": { "connector", "audience", "outsidePeople" }`); its records
come in through the server's own import of the practice copy, and nothing leaves the machine.

## Rules

- A screen talks only through `acb.call(op, args)`: `records.query`, `records.get`, `records.act`,
  `approvals.request`, `ui.open`. No fetch, no outside URL, no inline script, no storage — the app's
  frame refuses them and the checker fails on them.
- Talking with the AI is ACB's own (とまり, the 「AIへの相談」 panel): never build a chat in a screen (check warns,
  `ui-chat`). A screen tells ACB what it shows (`acb.screen.context`) and draws what the consult AI's tools hand it
  (`acb.consult.watch`); sending and approving are the core's sheet (`acb.runs.confirm`).
- A screen may run an action only if its type lists `plugin` in `via`; an operation only as an
  approval request, and only if its use lists `plugin` in `via`.
- Every state that is not final needs a way out; a state where the AI holds the turn needs an action a
  person can take there that moves the record on (who: a person, via: screen or plugin, to: another state).
- Every role the flow uses must have a holder in the sample company.
- A screen never shows 「null」 or 「undefined」 (a field with no value arrives as null): the kit's screen test fails on it.
- A screen that picks the op from a table declares the ops it may pick: `// acb-kit ops: records.query, records.act`.
- Settings are declared but the core does not read them yet: do not rely on a setting's value.
- CI fails on warnings (「! 確かめる」) too. Fix a warning; only when it is accepted on purpose, add an entry to
  `acb-kit.waivers.json` (`{ "<id>@<version>": [ { "rule": "…", "where": "…", "reason": "…" } ] }`, rule and where
  exactly as the check prints `[rule] where`). The reason is required and printed on every run. An entry with no
  reason, one that matches no warning any more, or one for an error fails the check. Never waive to get a PR green
  without a reason the reviewer would accept.
- To change a released version, copy the folder to a new version and change that.
- **Acceptance cases are written and approved before the work** (`acceptance/*.yaml`, `src/real/cases.ts` in the
  kit for the form). You may add cases: one without `approved` runs and is reported as a proposal. Never change the
  steps or the expected results of an approved case to make it pass: that is a different requirement, and CI fails
  until a person appends `{ by, on, fingerprint }` under `approved` (the fingerprint `acb-kit cases` prints). Do not
  write that entry yourself; ask, with the reason and the diff. Never rewrite or remove an approval or an approved case.
- Names in the sample company and the screens are fictional. Never put a real customer's or
  member's name, an address or a key in this repository.
