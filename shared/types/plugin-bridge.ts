/**
 * The contract of a plugin screen's bridge (plan 4b B6 server, A5 client;
 * `.claude/rules/plugin-frame.md`). The app's main process sends one call per
 * request with the member's session:
 *
 *   POST /api/companies/:companyId/plugin-bridge   PluginBridgeRequest
 *     → 200 { success: true, data: <the op's answer> } (approvals.request: 202)
 *     → 403 PLUGIN_BRIDGE_REFUSED (one answer for every reason the bridge refuses)
 *     → 400 UNKNOWN_OP (no such op) · BAD_REQUEST (`error`: the argument, plugin-bridge-args.ts) · 413 (too large):
 *       what the call alone shows, before the plugin's grant or a record is looked at
 *     → 400 { error: 'Invalid request body' } (not this shape)
 *     → 403 NOT_PRESSED: a call that changes something, from a screen of `ui.app` ≥ PRESS_NEEDS_UI_APP, without `pressed`
 *     → the op's own refusal once the bridge let it through (VERSION_CONFLICT, NOT_ALLOWED…)
 *
 * The frame never calls this itself: it has no network. `pluginId` / `version`
 * are the package the app opened the frame from (one the agent policy listed).
 */

/**
 * The newest bridge version (`ui.bridge` in the declaration). Version 2 (design 「業務の操作の口をひとつに」 PR ③/④)
 * adds the ops of `PLUGIN_BRIDGE_V2_OPS`; the app relays a call without looking at this number (an app from before that shows no screen of a
 * version it does not know). A server answers
 * every version up to this one; an op only to a screen of its version or later. Version 3 adds `compute.run` (a
 * business plugin's 業務の関数, shared/core/plugin-compute-declaration.ts). Version 4 adds what a screen reads around a
 * record and correct it in place (`PLUGIN_BRIDGE_V4_OPS`), server ops that need no app release.
 *
 * One bridge version per app release: the ops an app release learns together share one number, taken here. The run's
 * ops (`runs.*`, `ui.confirm`, design 「業務プラグインの実行の形」) take the next number (4) in the release that brings
 * them, with `records.made_files` (係 C3), what a screen reads around a record and `records.history`; their run events
 * carry their own `RUN_EVENTS_VERSION`, not this one.
 */
export const PLUGIN_BRIDGE_VERSION = 4

/** Bridge 1's ops. */
export const PLUGIN_BRIDGE_V1_OPS = ['records.query', 'records.get', 'records.act', 'approvals.request'] as const
/** Bridge 2's new ops: counts and sums, the names of people in what the screen reads, my roles, a declared create. */
export const PLUGIN_BRIDGE_V2_OPS = ['records.count', 'records.sum', 'people.names', 'me.roles', 'records.create'] as const
/** Bridge 3's new op: run one of the plugin's 業務の関数. */
export const PLUGIN_BRIDGE_V3_OPS = ['compute.run'] as const
/**
 * Bridge 4's new ops (app 0.9.0 brings them together; another op of that release is one more name here): a person's
 * step as a run the screen starts and follows (shared/core/run-events.ts `RUN_OPS`; the app answers the rest of `runs.*`);
 * what is linked to a record (headings), who is looking, how a record's approval requests stand (server ops the app
 * relays unread); the plugin's writes on a record (`records.history`, server-answered); and the member's own mails
 * about a record (`records.mails`, v3 段15; ACB's window opens one: the app's `ui.open_mail`); the outside service's own
 * page of a record (`outside.page`: the server builds the URL, an app of `ui.app` 3 opens it itself — `OUTSIDE_PAGE_NEEDS_UI_APP`).
 */
/** Bridge 4: what a screen reads around a record — linked headings, who is looking, how its approvals stand. */
const BRIDGE_4_AROUND = ['records.linked', 'me.person', 'approvals.status'] as const
/** Bridge 4: 「その場で直す」 and ［元に戻す］ (an update operation's own body; the server checks each field). */
const BRIDGE_4_CORRECT = ['records.correct', 'records.undo'] as const
/**
 * Bridge 4: where the plugin's writes on a record went (`records.history`), and the record's own 経緯 of its handed
 * fields (`records.trail`: 「前 → 後」, putting a value back, what the AI did, for a plugin in ACB alone). An app that
 * does not list `records.trail` answers it UNKNOWN_OP: a screen then shows no 「前 → 後」.
 */
const BRIDGE_4_HISTORY = ['records.history', 'records.trail'] as const
const BRIDGE_4_RUNS = ['runs.start', 'runs.list'] as const
/** Bridge 4: which records changed since a screen last looked (`changes.since`). */
const BRIDGE_4_CHANGES = ['changes.since'] as const
/** Bridge 4: what the plugin's own step made for a record (係 C3; the app reads the files on the member's PC). */
const BRIDGE_4_MADE = ['records.made_files'] as const
/** Bridge 4: an OK for an action (上の人の OK), what it needs, and the request's state. */
const BRIDGE_4_OK = ['records.ok_needed', 'records.request_ok', 'records.ok_status'] as const
/** Bridge 4: the member's own mails about a record (v3 段15; sending is ACB's window, never the screen). */
const BRIDGE_4_MAILS = ['records.mails'] as const
/** Bridge 4: the outside service's own page of a record (the server builds the URL, the app opens it). */
const BRIDGE_4_OUTSIDE = ['outside.page'] as const
/** Bridge 4: one of the plugin's `documents` filled from a record. A screen asks the app's `documents.make`, which keeps it on the PC. */
const BRIDGE_4_DOCUMENT = ['compute.document'] as const
/** Each topic of the release is its own list above and one line here, in the order the registry lists them (operations-contract.test.ts). */
export const PLUGIN_BRIDGE_V4_OPS = [
  ...BRIDGE_4_AROUND,
  ...BRIDGE_4_CORRECT,
  ...BRIDGE_4_HISTORY,
  ...BRIDGE_4_CHANGES,
  ...BRIDGE_4_RUNS,
  ...BRIDGE_4_MADE,
  ...BRIDGE_4_OK,
  ...BRIDGE_4_MAILS,
  ...BRIDGE_4_OUTSIDE,
  ...BRIDGE_4_DOCUMENT,
] as const
/**
 * The app's own part (`ui.app`) a screen needs to call `runs.*`: an app of that part holds the run and answers the screen
 * itself; an older one would pass the server's answer to the screen as it is (the door refuses runs to such a screen).
 */
export const RUNS_NEED_UI_APP = 2
/**
 * The app's own part a screen needs for `outside.page`: the app of that part takes the screen's ［外で開く］
 * (`ui.open { target: 'outside' }`), asks the server itself and opens the page, and never relays `outside.page` from a
 * screen — the URL holds the outside id and account, which no screen is handed. An older app would pass the server's
 * answer to the screen as it is, so the door refuses the op to a screen written for one. Part 3, the one after runs
 * (`RUNS_NEED_UI_APP` = 2): app 0.9.0 is part 2 and relays a server op it does not know unread, so it must never be
 * answered a URL; the app release that brings ［外で開く］ says 3. The op is listed in bridge 4 (a server op, like
 * runs.*); this part is the check that keeps it from an app that would hand the URL over.
 */
export const OUTSIDE_PAGE_NEEDS_UI_APP = 3
/**
 * The bridge ops that change something, so need the person's press from `PRESS_NEEDS_UI_APP` on: a copy for the app
 * (it sends the mark only with these) and the plugin kit's practice company (it answers as the door does). The server's kinds decide (operation.ts `needsPress`), and
 * operations-contract.test.ts holds this list equal to them.
 */
export const BRIDGE_OPS_NEEDING_PRESS = ['records.act', 'records.create', 'approvals.request', 'records.correct', 'records.undo', 'runs.start', 'records.request_ok'] as const
export const PLUGIN_BRIDGE_OPS = [...PLUGIN_BRIDGE_V1_OPS, ...PLUGIN_BRIDGE_V2_OPS, ...PLUGIN_BRIDGE_V3_OPS, ...PLUGIN_BRIDGE_V4_OPS] as const
export type PluginBridgeOp = typeof PLUGIN_BRIDGE_OPS[number]
const OPS_BY_VERSION: readonly (readonly string[])[] = [PLUGIN_BRIDGE_V1_OPS, PLUGIN_BRIDGE_V2_OPS, PLUGIN_BRIDGE_V3_OPS, PLUGIN_BRIDGE_V4_OPS]
/** The first bridge version that has the op; null: listed in none. */
export const bridgeVersionOf = (op: string): number | null => {
  const at = OPS_BY_VERSION.findIndex(ops => ops.includes(op))
  return at < 0 ? null : at + 1
}
/** Whether a screen of this bridge version may call the op: one listed for its version or an earlier one, never one listed nowhere. */
export const bridgeSpeaks = (bridge: number, op: string): boolean => {
  const since = bridgeVersionOf(op)
  return since !== null && since <= bridge
}

export interface PluginBridgeRequest {
  pluginId: string
  version: string
  op: PluginBridgeOp
  /**
   * Per op (each argument's shape: plugin-bridge-args.ts `BRIDGE_ARGS`):
   * - `records.query`: `{ type, state?, fields?, linkedTo?, link?, sort?, text?, limit?, offset?, countOnly? }`
   *   (`type` one of the plugin's types; answer RecordQueryResult)
   * - `records.get`: `{ recordId }` (a record of the plugin's types; answer RecordDetail with only
   *   links to records of the plugin's types — no file links)
   * - `records.act`: `{ recordId, action, expectedVersion, note?, args?, links?, decision? }`
   *   (an action whose type says `via: [… plugin …]`; answer `{ record, entry }`)
   * - `approvals.request`: `{ recordId: string | null, operation, input }` — `input` is the operation's
   *   body (`{ expectedVersion, fields, note?, basis? }`, or a create's); only an operation whose
   *   `via` lists `plugin`; answer (202) `{ outcome: 'approval-requested', approval, existing }`.
   *   Never runs the operation: approving and sending are the core's cards.
   *
   * Bridge 2 (a screen declaring `ui.bridge: 2`; only the types and fields the plugin hands its screen, `hands`). The
   * app reads these from 0.8.11; a server answers them once it lists them (shared/types/operations-contract.json).
   * The hello still says `bridge: 1` (the message's shape, unchanged):
   * - `records.count`: `{ type, by?, state?, fields? }` — how many records the person reads now, grouped by the
   *   handed field `by` when given; answer `{ total, groups? }` with `groups: [{ value, count }]`, or
   *   `{ tooMany: true }` when there are more than the server reads in one answer (never a partial count)
   * - `records.sum`: `{ type, field, by?, state?, fields? }` — the total of the handed number field `field` (a money
   *   field in whole yen); answer `{ total, count, groups? }` with `groups: [{ value, total, count }]`, or
   *   `{ tooMany: true }` as above; records whose field is empty are not counted
   * - `people.names`: `{ ids }` (1–200 member ids) — the display names of those ids that are in a handed person
   *   field of a record the person reads now; answer `{ people: { [id]: name } }` (an id of no such record: absent)
   * - `me.roles`: `{}` — the plugin's roles the person holds (the company's assignment); answer `{ roles: [name] }`.
   *   For what to show only: the server still decides every operation
   * - `records.create`: `{ type, title, requestId, fields?, links?, folder? }` — make a record the way the plugin's
   *   `hands.bridge.<type>.create` declares (its fields, links, place and first state only), as the person;
   *   `requestId` (8–64 of A–Z a–z 0–9 _ -) makes a second call with the same id answer the first record
   *   (`reused: true`) instead of making another; answer `{ record, reused? }`
   *
   * Bridge 3 (a screen declaring `ui.bridge: 3`):
   * - `compute.run`: `{ name, input? }` — run the plugin's 業務の関数 `name` (`compute` in plugin.yaml) on the values
   *   `input` (each a declared input of its kind; absent = empty) and, for a function, the records of its `reads` the
   *   person reads now with the handed fields only; answer `{ answer }` (exactly the declared output). Nothing is
   *   written. A value of the wrong kind: 400 `COMPUTE_INPUT`; more records than a function may be given:
   *   409 `COMPUTE_TOO_MANY`; a function that stops or answers outside its output: 409 `COMPUTE_FAILED`; the server busy
   *   (nothing read or run; the same call a little later may go): 409 `COMPUTE_BUSY`.
   * - `records.act`, `records.create`, `approvals.request` also take `computed: { name, input?, answer }` (bridge 3):
   *   the 業務の関数 answer the screen showed and the person acts on. The server computes it again; a different answer
   *   stops the call (409 `COMPUTE_CHANGED`: the screen asks `compute.run` again to show the answer now) and nothing is
   *   done, as when what a function read changed since; the same is kept with what was changed, made or asked.
   *
   * Bridge 4 (a screen declaring `ui.bridge: 4`):
   * - `records.made_files`: `{ recordId }` (a record of the plugin's types) — the files the newest やること (open or done) of the person's run
   *   of **this plugin's** step on that record links in the person's own `.personal/`; answer `{ files: [{ path }] }`
   *   (none when the person's run of the step has made nothing). Paths only: the app reads the files on the PC.
   */
  args: Record<string, unknown>
  /**
   * The app saw a person press inside the screen just before this call (the app's host page judges it when the call
   * arrives from the frame; never the screen's word). Sent only `true`, only for a screen of `ui.app` ≥ PRESS_NEEDS_UI_APP.
   */
  pressed?: true
}
/**
 * The app's own part (`ui.app`) from which a screen's call that changes something (an operation whose kind is not a
 * read or a computation: server/src/services/operations/operation.ts `needsPress`) must come with `pressed`: the door
 * refuses it NOT_PRESSED otherwise. Packages written for an older app keep their behaviour. The app release that first
 * speaks 3 must also send the mark (else this moves to the next part).
 */
export const PRESS_NEEDS_UI_APP = 3
/** The door's refusal of a changing call with nobody pressing: fixed words the screen may show as they are. */
export const NOT_PRESSED = { code: 'NOT_PRESSED', error: 'ボタンを押したときだけできます。もう一度押してください。' } as const

/** The bridge's one refusal: it does not tell a plugin that is off, stopped, changed or not here from a type, record or action it may not reach. */
export const PLUGIN_BRIDGE_REFUSED = { error: 'この画面からはできない操作です', code: 'PLUGIN_BRIDGE_REFUSED' } as const
