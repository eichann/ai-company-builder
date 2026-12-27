/**
 * The fake bridge: what a plugin screen meets in the app, without a server.
 *
 * Three layers, each matched to the real one:
 * 1. the frame's message — read with the app's own `parseBridgeMessage` (client/shared/plugin-bridge.ts), so a
 *    message the app would refuse is refused here with the same code (`BAD_REQUEST`, `UNKNOWN_OP`);
 * 2. the server's gate — the same scope as server/src/services/operations/door.ts (only the types and fields the
 *    plugin hands its screen — `hands`, read by the same `handedTypes` —, the same keys, an action only
 *    `via: plugin`, an operation only as an approval request, one refusal for all of it), checked against the real
 *    gate by tests/server-contract.test.ts on a table of calls;
 * 3. the answer — turned into what the frame receives the way the app's main process does
 *    (client/electron/features/plugins/bridge-ipc.ts): `{ ok, data }` or `{ ok: false, error: { code, message } }`.
 *
 * What a screen may call is three lists, each from its contract, never written here by hand (design 「FDE の流れ全体」
 * 2-2; `opListOf`):
 * - the server's: the operation contract's ops a screen reaches (shared/types/operations-contract.json, surface
 *   `bridge`). `GATE` is keyed by every one of them (`PLUGIN_BRIDGE_OPS`): a new op fails the kit's typecheck until the
 *   fake answers it, and tests/op-lists.test.ts holds the two lists equal;
 * - the app's: `BRIDGE_LOCAL_OPS` (client/shared/plugin-bridge-ops.ts), read by the app's own `parseBridgeMessage`;
 * - the run's: `RUN_OPS` (shared/core/run-events.ts) — `runs.*` (the server's) answered by an attached run player
 *   (run-player.ts) the way the run engine does (only on a record the screen reads, only a declared step of the
 *   record's type and state, one refusal for all of that); the core's own (`ui.confirm`, `consult.events`,
 *   `screen.context`) by the player or the consult channel.
 * Any other name is refused `UNKNOWN_OP`, as the app and the server refuse it, and the demo's trial refuses to write
 * a demo whose screens called one (demo/play.ts).
 */
import {
  offeringOnly, okByLabel,
  shownRulesOnly,
  shownUniqueOnly,
  BRIDGE_ERROR, BRIDGE_LOCAL_OPS, BRIDGE_OPS_NEEDING_PRESS, NOT_PRESSED, PRESS_NEEDS_UI_APP, appOpNeedsPress, bridgeArgsProblem, bridgeArgsRefusal, PLUGIN_BRIDGE_OPS, PLUGIN_BRIDGE_REFUSED, PLUGIN_BRIDGE_VERSION, bridgeSpeaks, canonicalJson, computeInputOf, computeInputProblem, countRows, handedTypes, runTable, isMoneyField, parseBridgeMessage, sumRows, reaches,
  documentEmptyText, documentInput, fillDocument,
  COMPUTE_TOO_MANY_TEXT, rowsWithinLimits, type ComputeRows, type ComputeRun, type HandedCreate, type PluginBridgeAnswer, type PluginCompute, type PluginBridgeOp, type RecordSummary,
} from './contract'
import type { Actor, ActPlan, Member, Outcome, Refusal, World } from './world'
import { RUN_OPS, ledgerCause, parseRunOpArgs, type RunEvent, type RunOp } from './contract'
import { DOCUMENT_MAX_BYTES, DOCUMENT_NOT_READ_TEXT, DOCUMENT_TEXT_KINDS, consultOpenWith, documentVersionWith, isPersonalPath, paragraphsWith, type DocumentAnswer, type Sha256Hex } from './contract'
import { OUTSIDE_FALLBACK, type ApprovalStatusLine, type ChangesAnswer, type LinkedHeading, type OutsideWriteAnswer, type RecordHistoryAnswer, type RecordHistoryEntry, type RecordTrailEntry } from './contract'
import type { RunPlayer } from './run-player'
import type { ConsultChannel } from './demo-consult'

/** A refusal passed on to a screen as the server passes it (records-tools.ts): rules and duplicates told only of the fields handed. */
const shownOnly = <B extends { error: string; code?: string } & Record<string, unknown>>(ctx: { world: World }, body: B, type: string | null, shows: ((field: string) => boolean) | null) =>
  shownUniqueOnly(shownRulesOnly(body, type !== null ? ctx.world.types.get(type)?.rules : undefined, shows), shows)

const QUERY_KEYS = new Set(['type', 'state', 'fields', 'linkedTo', 'link', 'sort', 'text', 'limit', 'offset', 'countOnly'])
const ACT_KEYS = new Set(['expectedVersion', 'note', 'args', 'links', 'decision'])
const COUNT_KEYS = new Set(['type', 'by', 'state', 'fields'])
const SUM_KEYS = new Set(['type', 'field', 'by', 'state', 'fields'])
const CREATE_KEYS = new Set(['type', 'title', 'requestId', 'fields', 'links', 'folder'])
const COMPUTE_KEYS = new Set(['name', 'input'])

const refused = (): Refusal => ({ ok: false, kind: 'forbidden', body: { error: PLUGIN_BRIDGE_REFUSED.error, code: PLUGIN_BRIDGE_REFUSED.code } })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** A refusal's `shows` (shared/core/type-create.ts `shownUniqueOnly`): the fields handed, or null for every field. */
const showsOf = (fields: Fields): ((field: string) => boolean) | null => (fields === null ? null : f => fields.has(f))

type Answer = Outcome<{ status: 200 | 202; value: unknown }>
/** The fields a type hands the screen (null: every field). */
type Fields = ReadonlySet<string> | null
interface GateContext {
  world: World; member: Member; actor: Actor; pluginTypes: Set<string>; fieldsOf: (type: string) => Fields; narrowed: boolean; pluginId: string
  /** The outside service's display name (the practice connector's `label`), as the server names it in `records.history`. */
  outsideLabel: string
  creates: ReadonlyMap<string, HandedCreate>
  runFunction: RunFunction | null
  /** The text of the package's `ui/` pages (`documents` fills the ones it names). */
  pages: Readonly<Record<string, string>>
  /** The files this member's run of the plugin's step made for a record (paths in their `.personal/`), oldest first. */
  madeFiles: (userId: string, recordId: string) => string[]
}
/** Runs a 業務の関数's file on its values and rows (the kit's QuickJS in Node, the page's own script in the demo). */
export type RunFunction = (c: PluginCompute, input: Record<string, unknown> | undefined, rows: ComputeRows) => Promise<ComputeRun>

/** A record as the screen gets it: its own facts, and only the handed fields (server: operations/handed.ts). */
const handed = (r: RecordSummary, fields: Fields): RecordSummary =>
  ({ ...r, fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => fields === null || fields.has(k))) })
/** A query names only handed fields to filter or sort by. */
const asksHandedOnly = (fields: Fields, a: Record<string, unknown>): boolean => fields === null || [
  ...(isObj(a.fields) ? Object.keys(a.fields) : []), ...(isObj(a.sort) && typeof a.sort.field === 'string' ? [a.sort.field] : []),
].every(n => fields.has(n))
type Handler = (ctx: GateContext, a: Record<string, unknown>) => Answer | Promise<Answer>

const recordOf = (ctx: GateContext, recordId: unknown) => {
  if (typeof recordId !== 'string') return null
  const got = ctx.world.get(ctx.member, recordId)
  return got.ok && ctx.pluginTypes.has(got.value.record.type) ? got.value : null
}

/** The records of one handed type the person reads, as handed; filters and `also` on handed fields only (door.ts `handedRows`). */
function handedRows(ctx: GateContext, a: Record<string, unknown>, also: readonly string[]): Outcome<{ rows: RecordSummary[]; complete: boolean }> {
  if (typeof a.type !== 'string' || !ctx.pluginTypes.has(a.type)) return refused()
  // The query service's own refusal of a state that is not a list (records.ts `parseQuery`).
  if (a.state !== undefined && (!Array.isArray(a.state) || a.state.length === 0)) return { ok: false, kind: 'bad-request', body: { error: 'state must be a list of state names' } }
  const fields = ctx.fieldsOf(a.type)
  if (!asksHandedOnly(fields, a) || !also.every(n => fields === null || fields.has(n))) return refused()
  const r = ctx.world.all(ctx.member, { type: a.type, ...(a.state !== undefined ? { state: a.state } : {}), ...(a.fields !== undefined ? { fields: a.fields } : {}) })
  return r.ok ? { ok: true, value: { rows: r.value.records.map(x => handed(x, fields)), complete: r.value.complete } } : r
}

/**
 * The plugin's 業務の関数 `name` on the person's values and, for a function, the records of its `reads` they read
 * now, as handed (door.ts `computeNow`).
 */
async function computeAt(ctx: GateContext, name: unknown, input: unknown): Promise<Outcome<{ c: PluginCompute; answer: Record<string, unknown> }>> {
  const c = typeof name === 'string' && ctx.world.manifest.compute ? own(ctx.world.manifest.compute, name) : undefined
  if (!c) return refused()
  const problem = computeInputProblem(c, input)
  if (problem !== null) return { ok: false, kind: 'bad-request', body: { error: problem, code: 'COMPUTE_INPUT' } }
  const values = input as Record<string, unknown> | undefined
  if (c.rule.kind === 'table') return { ok: true, value: { c, answer: runTable(c.rule, computeInputOf(c, values)) } }
  if (ctx.runFunction === null) return refused()
  const rows: ComputeRows = {}
  const read: Array<{ rows: number; complete: boolean }> = []
  for (const type of c.reads) {
    const r = handedRows(ctx, { type }, [])
    if (!r.ok) return refused()
    read.push({ rows: r.value.rows.length, complete: r.value.complete })
    if (!rowsWithinLimits(read)) return { ok: false, kind: 'conflict', body: { error: COMPUTE_TOO_MANY_TEXT, code: 'COMPUTE_TOO_MANY' } }
    rows[type] = r.value.rows.map(x => ({ id: x.id, title: x.title, state: x.state, fields: { ...x.fields } }))
  }
  const ran = await ctx.runFunction(c, values, rows)
  return ran.ok ? { ok: true, value: { c, answer: ran.answer } } : { ok: false, kind: 'conflict', body: { error: ran.message, code: 'COMPUTE_FAILED' } }
}
/** A confirmation riding on an action, a create or a request (door.ts `confirm`): computed again, the same, or stop. */
async function confirmAt(ctx: GateContext, computed: unknown): Promise<Refusal | null> {
  if (computed === undefined) return null
  if (!isObj(computed)) return refused()
  const { name, input, answer, ...rest } = computed
  if (Object.keys(rest).length > 0 || answer === undefined) return refused()
  const now = await computeAt(ctx, name, input)
  if (!now.ok) return now
  let same = false
  try { same = canonicalJson(answer) === canonicalJson(now.value.answer) } catch { same = false }
  return same ? null : {
    ok: false, kind: 'conflict',
    body: { error: `「${now.value.c.label}」の答えが、確かめた時と変わりました。画面でもう一度確かめてから押してください`, code: 'COMPUTE_CHANGED' },
  }
}

/** How many changes of a record's 経緯 a screen is told of (server: records-tools.ts `TRAIL_SHOWN`). */
const TRAIL_SHOWN = 50
/** The most writes `records.history` tells (records-tools.ts HISTORY_SHOWN). */
const HISTORY_SHOWN = 50
/** A made document of a kind the app reads as text. */
const isDocumentKind = (path: string) => DOCUMENT_TEXT_KINDS.some(k => path.toLowerCase().endsWith(k))

/** One `changes.since` answer's most (server: records-tools.ts `CHANGES_PAGE`). */
const CHANGES_PAGE = 200

/** A write's answer to a screen: the one refusal for what is not its; else only the id, the state and the version. */
function outsideWriteAnswer(_ctx: unknown, r: Outcome<unknown>): Answer {
  if (!r.ok) return ['NOT_VIA', 'OPERATION_NOT_FOUND', 'OPERATION_RECORD_NOT_FOUND', 'RECORD_NOT_FOUND'].includes(String(r.body.code)) ? refused() : r
  const v = r.value as { operation: { id: string; state: string; undoable: boolean } | null; record: { id: string; version: number } | null }
  const answer: OutsideWriteAnswer = { operation: v.operation && { id: v.operation.id, state: v.operation.state, undoable: v.operation.undoable }, record: v.record && { id: v.record.id, version: v.record.version } }
  return { ok: true, value: { status: 200, value: answer } }
}

const GATE: Record<PluginBridgeOp, Handler> = {
  'records.query': (ctx, a) => {
    if (typeof a.type !== 'string' || !ctx.pluginTypes.has(a.type) || Object.keys(a).some(k => !QUERY_KEYS.has(k))) return refused()
    const fields = ctx.fieldsOf(a.type)
    if (!asksHandedOnly(fields, a)) return refused()
    // `hands.bridge` written: only from a record the screen reads, one step away (door.ts `asksHandedOnly`).
    if (ctx.narrowed) {
      const from = (v: unknown) => (isObj(v) ? v.id : undefined)
      if (a.linkedTo !== undefined && (!recordOf(ctx, from(a.linkedTo)) || ![undefined, 1].includes((a.linkedTo as { hops?: unknown }).hops as number))) return refused()
      if (a.link !== undefined && !recordOf(ctx, from(a.link))) return refused()
    }
    const r = ctx.world.query(ctx.member, a)
    return r.ok ? { ok: true, value: { status: 200, value: { ...r.value, records: r.value.records.map(x => handed(x, fields)) } } } : r
  },
  'records.get': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const links = detail.links.flatMap(l => (l.record !== undefined && ctx.pluginTypes.has(l.record.type)
      ? [{ name: l.name, direction: l.direction, record: handed(l.record, ctx.fieldsOf(l.record.type)), ...(l.fixed ? { fixed: true } : {}), ...(l.origin ? { origin: true } : {}) }] : []))
    return { ok: true, value: { status: 200, value: { record: handed(detail.record, ctx.fieldsOf(detail.record.type)), links } } }
  },
  // No step runs in the kit: a record the screen reads has nothing made yet (the server's answer then).
  'records.made_files': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    // A record the screen reads; the files the caller's own run of this plugin's step made for it (paths only:
    // operations/records-made_files.ts — the content stays on the person's PC, read with `documents.read`).
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    return { ok: true, value: { status: 200, value: { files: ctx.madeFiles(ctx.member.userId, detail.record.id).map(path => ({ path })) } } }
  },
  'records.act': async (ctx, a) => {
    const { recordId, action, computed, ...body } = a
    if (typeof action !== 'string' || Object.keys(body).some(k => !ACT_KEYS.has(k))) return refused()
    const stop = await confirmAt(ctx, computed)
    if (stop) return stop
    const detail = recordOf(ctx, recordId)
    if (!detail) return refused()
    const r = await ctx.world.act(ctx.member, ctx.actor, detail.record.id, action, body)
    if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
    const fresh = recordOf(ctx, detail.record.id)
    if (!fresh) return refused()
    // A duplicate is told only of the fields the screen is handed, never naming the record already there.
    if (!r.ok) return { ...r, body: shownOnly(ctx, r.body, fresh.record.type, showsOf(ctx.fieldsOf(fresh.record.type))) }
    const fields = ctx.fieldsOf(fresh.record.type)
    const v = r.value as { entry?: { changes?: Array<{ field: string }> } }
    const entry = v.entry && Array.isArray(v.entry.changes)
      ? { ...v.entry, changes: v.entry.changes.filter(c => fields === null || c.field.startsWith('links.') || c.field === 'state' || c.field === 'title' || fields.has(c.field)) }
      : v.entry
    return { ok: true, value: { status: 200, value: { ...(r.value as object), record: handed(fresh.record, fields), ...(entry !== undefined ? { entry } : {}) } } }
  },
  'approvals.request': async (ctx, a) => {
    const { recordId, operation, input } = a
    if (typeof operation !== 'string' || Object.keys(a).some(k => !['recordId', 'operation', 'input', 'computed'].includes(k))) return refused()
    const stop = await confirmAt(ctx, a.computed)
    if (stop) return stop
    if (input !== undefined && !isObj(input)) return refused()
    const use = ctx.world.manifest.uses ? own(ctx.world.manifest.uses.operations, operation) : undefined
    if (!use || !reaches(use, { from: 'plugin', by: 'person' })) return refused()
    let target: string | null = null
    let shows: ((field: string) => boolean) | null = ctx.narrowed ? () => false : null
    let about: string | null = null
    if (recordId !== null && recordId !== undefined) {
      const detail = recordOf(ctx, recordId)
      if (!detail) return refused()
      target = detail.record.id
      about = detail.record.type
      shows = showsOf(ctx.fieldsOf(detail.record.type))
      // A change of a field the screen is not handed is refused before anything (door.ts: its answers would tell the value).
      const asked = isObj(input) ? input.fields : undefined
      const fields = ctx.fieldsOf(detail.record.type)
      if (isObj(asked) && fields !== null && !Object.keys(asked).every(f => fields.has(f))) return refused()
    }
    const r = await ctx.world.requestApproval(ctx.member, ctx.actor, ctx.pluginId, target, operation, input ?? {})
    if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'OPERATION_NOT_FOUND')) return refused()
    if (!r.ok) return { ...r, body: shownOnly(ctx, r.body, about, shows) }
    const made = r.value as { approval?: { id?: unknown } }
    if (!made.approval || typeof made.approval.id !== 'string') return refused()
    const card = await ctx.world.approvalCard(ctx.member, made.approval.id)
    if (!card.ok) return refused()
    // `hands.bridge` written: the card is the core's to show; the screen gets its id only.
    if (ctx.narrowed) return { ok: true, value: { status: 202, value: { ...made, approval: { id: made.approval.id } } } }
    return { ok: true, value: { status: 202, value: { ...made, approval: card.value.approval } } }
  },
  // Bridge 4's 「その場で直す」 and ［元に戻す］: as door.ts answers them (records-tools.ts `outside-write`).
  'records.correct': async (ctx, a) => {
    const { recordId, operation, expectedVersion, fields } = a
    if (typeof operation !== 'string' || !Number.isInteger(expectedVersion) || !isObj(fields) || Object.keys(a).some(k => !['recordId', 'operation', 'expectedVersion', 'fields'].includes(k))) return refused()
    // The operation's `via` is the core's run to check (NOT_VIA: the one refusal), as door.ts leaves it.
    const detail = recordOf(ctx, recordId)
    if (!detail) return refused()
    const handed = ctx.fieldsOf(detail.record.type)
    if (handed !== null && !Object.keys(fields).every(f => handed.has(f))) return refused()
    return outsideWriteAnswer(ctx, await ctx.world.runUpdate(ctx.member, ctx.actor, ctx.pluginId, detail.record.id, operation, { expectedVersion, fields }))
  },
  'records.undo': async (ctx, a) => {
    if (typeof a.operationId !== 'string' || Object.keys(a).some(k => !['recordId', 'operationId', 'fields'].includes(k))) return refused()
    const fields = a.fields
    if (fields !== undefined && (!Array.isArray(fields) || fields.length === 0 || fields.length > 50 || fields.some(f => typeof f !== 'string') || new Set(fields).size !== fields.length)) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const handed = ctx.fieldsOf(detail.record.type)
    return outsideWriteAnswer(ctx, await ctx.world.undoLast(ctx.member, ctx.pluginId, a.operationId, { recordId: detail.record.id, call: { from: 'plugin', by: 'person' }, handed: f => handed === null || handed.has(f), ...(fields ? { fields: fields as string[] } : {}) }))
  },
  // Bridge 2's ops: as door.ts answers them, over the sample.
  'records.count': (ctx, a) => {
    const by = typeof a.by === 'string' ? a.by : undefined
    if (Object.keys(a).some(k => !COUNT_KEYS.has(k)) || (a.by !== undefined && by === undefined)) return refused()
    const rows = handedRows(ctx, a, by !== undefined ? [by] : [])
    return rows.ok ? { ok: true, value: { status: 200, value: countRows(rows.value.rows, rows.value.complete, by) } } : rows
  },
  'records.sum': (ctx, a) => {
    const by = typeof a.by === 'string' ? a.by : undefined
    if (typeof a.field !== 'string' || Object.keys(a).some(k => !SUM_KEYS.has(k)) || (a.by !== undefined && by === undefined)) return refused()
    const rows = handedRows(ctx, a, [a.field, ...(by !== undefined ? [by] : [])])
    if (!rows.ok) return rows
    const def = ctx.world.typeOf(ctx.member, String(a.type))
    const f = def && Object.prototype.hasOwnProperty.call(def.fields, a.field) ? def.fields[a.field] : undefined
    if (!def || !f || f.kind !== 'number' || f.source !== 'server') return refused()
    return { ok: true, value: { status: 200, value: sumRows(rows.value.rows, rows.value.complete, a.field, isMoneyField(def, a.field), by) } }
  },
  'people.names': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'ids') || !Array.isArray(a.ids) || a.ids.length === 0 || a.ids.length > 200 || !a.ids.every(x => typeof x === 'string')) return refused()
    const wanted = [...new Set(a.ids as string[])]
    const found = new Set<string>()
    for (const type of ctx.pluginTypes) {
      const def = ctx.world.typeOf(ctx.member, type)
      const handedHere = ctx.fieldsOf(type)
      const persons = def ? Object.entries(def.fields).filter(([n, f]) => f.kind === 'person' && f.source === 'server' && (handedHere === null || handedHere.has(n))).map(([n]) => n) : []
      for (const field of persons) {
        const rows = handedRows(ctx, { type, fields: { [field]: { in: wanted } } }, [field])
        if (rows.ok) for (const r of rows.value.rows) { const v = r.fields[field]; if (typeof v === 'string') found.add(v) }
      }
    }
    return { ok: true, value: { status: 200, value: { people: ctx.world.names(ctx.member, [...found].sort()) } } }
  },
  'me.roles': (ctx, a) => {
    if (Object.keys(a).length > 0) return refused()
    const roles = Object.keys(ctx.world.manifest.roles).filter(r => ctx.world.holdsRole(ctx.member.companyId, ctx.pluginId, r, ctx.member.userId))
    return { ok: true, value: { status: 200, value: { roles } } }
  },
  // Bridge 4's ops: as records-tools.ts answers them, over the sample.
  'records.linked': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const seen = new Set<string>()
    const items: LinkedHeading[] = []
    for (const l of detail.links) {
      const r = l.record
      if (!r || seen.has(r.id) || !ctx.pluginTypes.has(r.type)) continue
      seen.add(r.id)
      const def = ctx.world.typeOf(ctx.member, r.type)
      if (!def) continue
      items.push({ id: r.id, kind: r.type, kindLabel: def.label, title: r.title, at: r.updatedAt, state: r.state, stateLabel: r.state !== null ? own(def.stateLabels ?? {}, r.state) ?? null : null })
    }
    items.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
    return { ok: true, value: { status: 200, value: { items, more: (detail as { linksMore?: true }).linksMore === true } } }
  },
  'me.person': (ctx, a) => {
    if (Object.keys(a).length > 0) return refused()
    const { userId } = ctx.member
    return { ok: true, value: { status: 200, value: { id: userId, name: own(ctx.world.names(ctx.member, [userId]), userId) ?? '' } } }
  },
  'approvals.status': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const lines = ctx.world.approvalsOn(ctx.member, ctx.pluginId, Object.keys(ctx.world.manifest.uses?.operations ?? {}), detail.record.id)
    // Each declared role's holders who read the record now (records-tools.ts `approvals`).
    const holders = Object.fromEntries(Object.keys(ctx.world.manifest.roles).map(role => [role, [...new Set(ctx.world.data.roles?.[role] ?? [])].sort().filter(userId => {
      const as = ctx.world.memberOf(userId)
      return !!as && recordOf({ ...ctx, member: as }, detail.record.id) !== null
    })]))
    const names = ctx.world.names(ctx.member, [...new Set([...lines.flatMap(l => [...l.waitingFor, ...(l.outcome ? [l.outcome.by] : [])]), ...Object.values(holders).flat()])])
    const named = (ids: readonly string[]) => ids.flatMap(id => (own(names, id) !== undefined ? [names[id]] : []))
    const approvals = lines.map((l): ApprovalStatusLine => ({
      id: l.id, operation: l.operation, state: l.state, askedAt: l.askedAt,
      input: ctx.narrowed ? null : { fields: Object.fromEntries(l.asked.map(c => [c.field, c.after])) },
      waitingFor: named(l.waitingFor),
      ...(l.outdated ? { outdated: true as const } : {}),
      ...(l.outcome ? { byName: own(names, l.outcome.by) ?? '', at: l.outcome.at, ...(!ctx.narrowed && l.outcome.note !== null ? { note: l.outcome.note } : {}) } : {}),
    }))
    return { ok: true, value: { status: 200, value: { approvers: Object.fromEntries(Object.entries(holders).map(([role, ids]) => [role, named(ids)])), approvals } } }
  },
  // A 業務の関数 on the caller's values (door.ts `compute`): a table answers; a function is not the server's to run yet.
  'compute.run': async (ctx, a) => {
    if (Object.keys(a).some(k => !COMPUTE_KEYS.has(k)) || typeof a.name !== 'string' || (a.input !== undefined && !isObj(a.input))) return refused()
    const r = await computeAt(ctx, a.name, a.input)
    return r.ok ? { ok: true, value: { status: 200, value: { answer: r.value.answer } } } : r
  },
  // One of the plugin's `documents` from a record (records-tools.ts `document`), asked by the app for `documents.make`.
  'compute.document': async (ctx, a) => {
    const { manifest } = ctx.world
    const d = typeof a.document === 'string' ? own(manifest.documents ?? {}, a.document) : undefined
    const record = recordOf(ctx, a.recordId)?.record
    const page = d && own(ctx.pages, d.template)
    const c = d && own(manifest.compute ?? {}, d.compute)
    const def = record && ctx.world.typeOf(ctx.member, record.type)
    if (Object.keys(a).some(k => k !== 'recordId' && k !== 'document') || !d || page === undefined || !c || !def || record?.type !== d.type) return refused()
    const emptyIn = (names: string[]): Refusal => ({ ok: false, kind: 'conflict', body: { error: documentEmptyText(d.label, names), code: 'DOCUMENT_EMPTY' } })
    const { fields } = handed(record, ctx.fieldsOf(d.type))
    const given = documentInput(d, def, fields)
    if ('empty' in given) return emptyIn(given.empty)
    const ran = await computeAt(ctx, d.compute, given.input)
    if (!ran.ok) return ran
    const filled = fillDocument(page, def, c, fields, ran.value.answer)
    if ('empty' in filled) return emptyIn(filled.empty)
    return { ok: true, value: { status: 200, value: { html: filled.html, name: `${d.label}_${record.title}`, from: { recordId: record.id, version: record.version, pluginVersion: manifest.version, compute: d.compute } } } }
  },
  // A run of a person's step is the person's consultation in the app (the door only lets it start); the kit has none to
  // start or list, so the fake bridge refuses, as the door does for a step it cannot reach.
  // The plugin's writes on a record as records-tools.ts `history` answers them (the shared answer type, one copy): each
  // write the screen made here (records.correct, records.undo), newest first, with ACB's 経緯 of it. The practice outside
  // service takes every write at once (both places done); no write here names a source, and no spreadsheet is kept.
  'records.history': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const handed = ctx.fieldsOf(detail.record.type)
    const isHanded = (f: string) => handed === null || handed.has(f)
    const valueShown = (f: string) => /^[a-z][a-z0-9_]*$/.test(f) && isHanded(f)
    const ledger = ctx.world.ledgerOf(detail.record.id)
    const kept = ctx.world.operationsOn(detail.record.id).flatMap(o => {
      const fields = o.fields.filter(isHanded)
      return o.fields.length > 0 && fields.length === 0 ? [] : [{ o, fields }]
    }).slice(0, HISTORY_SHOWN)
    const names = ctx.world.names(ctx.member, [...new Set(kept.map(k => k.o.actorId))])
    const entries = kept.map(({ o, fields }): RecordHistoryEntry => {
      const entry = ledger.find(e => e.version === o.recordVersion) ?? null
      return {
        id: o.id, at: o.at, operation: o.operation, by: o.actorKind, byName: own(names, o.actorId) ?? null, fields,
        changes: entry ? entry.changes.filter(c => valueShown(c.field)).map(c => ({ field: c.field, before: c.before, after: c.after })) : [],
        note: entry && entry.changes.every(c => valueShown(c.field)) && fields.length === o.fields.length ? entry.note : null,
        from: [],
        targets: [{ place: 'outside', label: ctx.outsideLabel, result: 'done' }, { place: 'acb', result: 'done' }],
        // The undo's own rule (world.ts `undoableOf`), as the server's history asks plugin-operation-undo.ts `undoableOn`.
        ...((g) => ({ undoable: g.undoable, undoableFields: g.fields.filter(f => fields.includes(f)) }))(ctx.world.undoableOf(o.id, { recordId: detail.record.id, call: { from: 'plugin', by: 'person' }, handed: isHanded })),
      }
    })
    const answer: RecordHistoryAnswer = { entries, sheets: [] }
    return { ok: true, value: { status: 200, value: answer } }
  },
  // The record's own 経緯 as records-tools.ts `trail` tells it: the changes written here (the sample's past is not), the
  // handed fields' and the state's only, newest first; everyone in the sample reads every record, so a person is named.
  // `from` is always empty here: the practice company keeps no change's sources (the server gives those the screen may open).
  'records.trail': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const fields = ctx.fieldsOf(detail.record.type)
    const shown = (field: string) => field === 'state' || (/^[a-z][a-z0-9_]*$/.test(field) && (fields === null || fields.has(field)))
    const told = [...ctx.world.ledgerOf(detail.record.id)].reverse().flatMap(e => {
      const changes = e.changes.filter(c => shown(c.field))
      return changes.length > 0 ? [{ e, changes }] : []
    })
    const kept = told.slice(0, TRAIL_SHOWN)
    const names = ctx.world.names(ctx.member, [...new Set(kept.map(k => k.e.actorId))])
    const entries = kept.map(({ e, changes }): RecordTrailEntry => {
      const by = ledgerCause(e)
      return {
        version: e.version, at: e.at, action: e.action, by,
        byName: by === 'system' || by === 'outside' ? null : own(names, e.actorId) ?? null,
        changes: changes.map(c => ({ field: c.field, before: c.before, after: c.after })),
        note: changes.length === e.changes.length ? e.note : null,
        from: [] as string[],
      }
    })
    return { ok: true, value: { status: 200, value: { entries, more: told.length > kept.length } } }
  },
  // The cursor holds the write's number in the order writes were made (the server's ledger delivery numbers). The
  // server seals it (a screen sees no number and cannot make one up, and one given for another type does not open);
  // the kit marks it with the type only, so a screen that builds or reuses one is refused here too.
  'changes.since': (ctx, a) => {
    if (typeof a.type !== 'string' || !ctx.pluginTypes.has(a.type) || Object.keys(a).some(k => k !== 'type' && k !== 'cursor')) return refused()
    const marked = `kit-cursor:${a.type}:`
    const seq = a.cursor === undefined ? null : typeof a.cursor === 'string' && a.cursor.startsWith(marked) && /^(0|[1-9]\d{0,14})$/.test(a.cursor.slice(marked.length)) ? Number(a.cursor.slice(marked.length)) : undefined
    if (seq === undefined) return refused()
    const r = ctx.world.changesAfter(ctx.member, a.type, seq, CHANGES_PAGE)
    if (!r.ok) return r
    const answer: ChangesAnswer = { changed: r.value.records.map(x => ({ id: x.id, type: x.type, version: x.version })), cursor: `${marked}${r.value.cursor}`, more: r.value.more }
    return { ok: true, value: { status: 200, value: answer } }
  },
  'runs.start': () => refused(),
  'runs.list': () => refused(),
  // The kit's records come from no outside connection, so none has an outside page: refused, as the door refuses a
  // record the plugin did not bring in through its connection.
  'outside.page': () => refused(),
  // The preview has no approvals: an OK request and its state are refused (the test company and the app answer them).
  // A type rule's OK asked from the screen (#1511, operations/records-ok_needed|request_ok|ok_status): the type must be
  // one the screen is handed, the caller a person; the rule is named only when every field of its `when` is handed.
  'records.ok_needed': async (ctx, a) => {
    const r = await okPlan(ctx, a)
    if (!r.ok) return r.body.code === 'NOTHING_CHANGES' ? { ok: true, value: { status: 200, value: { oks: [], more: false } } } : refused()
    const def = ctx.world.typeOf(ctx.member, r.value.type)
    const fields = ctx.fieldsOf(r.value.type)
    const roleLabel = (role: string) => own(ctx.world.manifest.roles, role)?.label ?? null
    const rule = (name: string) => (def?.rules && own(def.rules, name)) || null
    const shown = r.value.oks.filter(o => { const x = rule(o.rule); return x !== null && (fields === null || [...x.when, ...x.need].every(c => fields.has(c.field))) })
    const oks = shown.map(o => ({ rule: o.rule, label: okByLabel(o.by, roleLabel), say: rule(o.rule)?.say ?? '' }))
    return { ok: true, value: { status: 200, value: { oks, more: shown.length < r.value.oks.length } } }
  },
  'records.request_ok': async (ctx, a) => {
    if (Object.keys(a).some(k => !['recordId', 'action', 'input'].includes(k)) || typeof a.action !== 'string' || !isObj(a.input)) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail || !ctx.pluginTypes.has(detail.record.type) || ctx.actor.kind !== 'human') return refused()
    const r = await ctx.world.requestOk(ctx.member, ctx.actor, detail.record.id, a.action, a.input)
    if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
    if (!r.ok) return { ...r, body: shownOnly(ctx, r.body, detail.record.type, showsOf(ctx.fieldsOf(detail.record.type))) }
    return { ok: true, value: { status: 202, value: r.value } }
  },
  'records.ok_status': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'approvalId') || typeof a.approvalId !== 'string') return refused()
    const r = ctx.world.okStatus(ctx.member, a.approvalId)
    return r.ok ? { ok: true, value: { status: 200, value: r.value } } : refused()
  },
  // The member's own mails about a record (door records-tools.ts `mails`): the practice company keeps no mail, so a plugin
  // whose steps draft mail reads an empty list of a record it may read; any other plugin, the door's one refusal.
  'records.mails': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    if (!Object.values(ctx.world.manifest.steps).some(s => s.tools.includes('outbound_draft')) || !recordOf(ctx, a.recordId)) return refused()
    return { ok: true, value: { status: 200, value: { mails: [] } } }
  },
  'records.create': async (ctx, withComputed) => {
    const { computed, ...a } = withComputed
    if (Object.keys(a).some(k => !CREATE_KEYS.has(k)) || typeof a.type !== 'string' || typeof a.title !== 'string' || typeof a.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(a.requestId)) return refused()
    const declared = ctx.creates.get(a.type)
    if (!declared) return refused()
    const fields = isObj(a.fields) ? a.fields : a.fields === undefined ? {} : null
    const links = isObj(a.links) ? a.links : a.links === undefined ? {} : null
    if (!fields || !links || (a.folder !== undefined && typeof a.folder !== 'string')) return refused()
    if (!Object.keys(fields).every(f => declared.fields.includes(f)) || !Object.keys(links).every(l => declared.links.includes(l))) return refused()
    const def = ctx.world.typeOf(ctx.member, a.type)
    if (!def) return refused()
    for (const [name, v] of Object.entries(links)) {
      const l = Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
      const ids = v === null ? [] : Array.isArray(v) ? v : [v]
      if (!l || (l.cardinality === 'one' && ids.length > 1) || !ids.every(t => recordOf(ctx, t)?.record.type === l.target)) return refused()
    }
    const followed = def.placeFollows
    let place: Record<string, unknown>
    switch (declared.place) {
      case 'company': if (a.folder !== undefined) return refused(); place = { place: 'company' }; break
      case 'folder': if (a.folder === undefined) return refused(); place = { folder: a.folder }; break
      case 'parent': {
        const parent = followed ? links[followed] : undefined
        const one = Array.isArray(parent) ? (parent.length === 1 ? parent[0] : null) : parent
        if (a.folder !== undefined || typeof one !== 'string' || recordOf(ctx, one) === null) return refused()
        place = {}
        break
      }
    }
    // One record per person, plugin, type and request id (the server derives the id from them; the world keeps the table).
    const id = ctx.world.madeFor([ctx.member.userId, ctx.pluginId, a.type, a.requestId].join('\n'), a.type)
    const before = recordOf(ctx, id)
    if (before) return { ok: true, value: { status: 200, value: { record: handed(before.record, ctx.fieldsOf(a.type)), reused: true } } }
    // As the door: a retry finds its record before anything is computed again.
    const stop = await confirmAt(ctx, computed)
    if (stop) return stop
    const made = ctx.world.create(ctx.member, ctx.actor, { type: a.type, title: a.title, fields, links, ...place, ...(declared.state !== null ? { state: declared.state } : {}) }, { id })
    if (!made.ok) return made.body.code === 'ID_TAKEN' ? refused() : { ...made, body: shownOnly(ctx, offeringOnly(made.body, declared.fields), a.type, showsOf(ctx.fieldsOf(a.type))) }
    const fresh = recordOf(ctx, id)
    return fresh ? { ok: true, value: { status: 200, value: { record: handed(fresh.record, ctx.fieldsOf(a.type)) } } } : refused()
  },
}

/**
 * What an action would need, for `records.ok_needed` (records-tools.ts `okNeeded`): planned on the record as it is now
 * (its version, not the caller's), with only fields the screen is handed; any refusal but NOTHING_CHANGES tells nothing.
 */
async function okPlan(ctx: GateContext, a: Record<string, unknown>): Promise<Outcome<ActPlan> | Refusal> {
  if (Object.keys(a).some(k => !['recordId', 'action', 'input'].includes(k)) || typeof a.action !== 'string' || !isObj(a.input)) return refused()
  const detail = recordOf(ctx, a.recordId)
  if (!detail || !ctx.pluginTypes.has(detail.record.type)) return refused()
  const args = a.input.args
  const fields = ctx.fieldsOf(detail.record.type)
  if (args !== undefined && (!isObj(args) || (fields !== null && !Object.keys(args).every(f => fields.has(f))))) return refused()
  const r = await ctx.world.act(ctx.member, ctx.actor, detail.record.id, a.action, { expectedVersion: detail.record.version, args: args ?? {} }, { plan: true })
  if (!r.ok) return r
  return { ok: true, value: r.value as ActPlan }
}

/** How often a screen reads a run's events again in the kit (the app's will say 2–3 s: design 2-6). */
export const RUN_POLL_MS = 300

export const STATUS: Record<Refusal['kind'], number> = { 'bad-request': 400, forbidden: 403, 'not-found': 404, conflict: 409, 'too-large': 413 }
const NOT_AVAILABLE_TEXT = 'いまはこの画面から使えません'

/** What the app hands the frame for the server's answer (bridge-ipc.ts). */
export function frameAnswer(r: Answer): PluginBridgeAnswer {
  if (r.ok) return { ok: true, data: r.value.value ?? null }
  const status = STATUS[r.kind]
  const code = typeof r.body.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(r.body.code) ? r.body.code : null
  const message = typeof r.body.error === 'string' ? r.body.error.slice(0, 500) : NOT_AVAILABLE_TEXT
  return { ok: false, error: { code: code ?? (status === 404 ? BRIDGE_ERROR.notAvailable : `HTTP_${status}`), message } }
}

export interface BridgeLogEntry {
  at: string
  op: string
  ok: boolean
  code?: string
  /** What a refusal said: a screen that shows this and nothing else shows only an error (ui-test/smoke.spec.ts). */
  message?: string
  /** `ui.open`'s target, as the core app would open it. */
  opened?: unknown
}

const isRunOp = (op: unknown): op is RunOp => typeof op === 'string' && Object.prototype.hasOwnProperty.call(RUN_OPS, op)

/** Which of the three lists an op is on (`null`: none — refused as unknown everywhere). */
export type OpList = 'server' | 'app' | 'run'
export function opListOf(op: string): OpList | null {
  if ((PLUGIN_BRIDGE_OPS as readonly string[]).includes(op)) return 'server'
  if ((BRIDGE_LOCAL_OPS as readonly string[]).includes(op)) return 'app'
  return isRunOp(op) ? 'run' : null
}

/** The consult's ops (ACB's chat beside the screen): answered only with a consult channel attached. */
const CONSULT_OPS: readonly string[] = ['screen.context', 'consult.events']

export function createFakeBridge(world: World, opts: { viewer?: string; runs?: RunPlayer; consult?: ConsultChannel; runFunction?: RunFunction; pages?: Readonly<Record<string, string>>; outsideLabel?: string | null; sha256?: Sha256Hex } = {}) {
  const manifest = world.manifest
  const handedToScreen = handedTypes(manifest, 'bridge')
  const pluginTypes = new Set(handedToScreen.keys())
  const fieldsOf = (type: string): Fields => {
    const h = handedToScreen.get(type)
    return h === undefined ? new Set() : h.fields === null ? null : new Set(h.fields)
  }
  const creates = new Map([...handedToScreen].flatMap(([t, h]) => (h.create ? [[t, h.create] as [string, HandedCreate]] : [])))
  // The grant: a business plugin's screen of a bridge version the server speaks (the app shows nothing else).
  const bridge = manifest.ui?.bridge ?? 0
  const granted = manifest.role === 'business' && manifest.ui !== null && Number.isInteger(bridge) && bridge >= 1 && bridge <= PLUGIN_BRIDGE_VERSION
  /**
   * A screen of `ui.app` 3 on: what changes something or takes the person somewhere comes only with their press, as the
   * server's door and the app answer it (a save on leaving a field, on a timer or on opening is refused here too).
   */
  const pressFirst = (manifest.ui?.app ?? 1) >= PRESS_NEEDS_UI_APP
  const notPressed = (needs: boolean, pressed: boolean) => pressFirst && needs && !pressed
  const NOT_PRESSED_ANSWER: PluginBridgeAnswer = { ok: false, error: { code: NOT_PRESSED.code, message: NOT_PRESSED.error } }
  const changes = (op: string) => (BRIDGE_OPS_NEEDING_PRESS as readonly string[]).includes(op)
  /**
   * What the app's own end of the frame refuses without a press, before anything is sent on. Its answer is not asked for again
   * past it: the app marks for the server only what the server decides (`changes`). `documents.make`: whatever the screen's `ui.app`.
   */
  const appRefuses = (op: string, pressed: boolean) => (op === 'documents.make' && !pressed) || notPressed(appOpNeedsPress(op), pressed)
  const log: BridgeLogEntry[] = []
  let viewer = opts.viewer ?? world.data.viewer
  /** What a step's run made on a person's PC: userId → recordId → path → text (`kit.madeFile`; the app reads the real file). */
  const made = new Map<string, Map<string, Map<string, string>>>()
  const madeFiles = (userId: string, recordId: string) => [...(made.get(userId)?.get(recordId)?.keys() ?? [])]

  /**
   * One server op as the gate answers it (the shape server/src/services/operations/door.ts `bridge` returns).
   * `pressed`: the app saw the person's press with the call (none unless said, as the door reads it).
   */
  async function call(name: string, given: Record<string, unknown>, pressed = false): Promise<Answer> {
    // What the call alone shows is told first (door.ts).
    const op = PLUGIN_BRIDGE_OPS.find(o => o === name)
    if (!op) return { ok: false, kind: 'bad-request', body: { error: 'unknown op', code: BRIDGE_ERROR.unknownOp } }
    // As the server reads it: what JSON carried.
    const args = JSON.parse(JSON.stringify(given)) as Record<string, unknown>
    const problem = bridgeArgsProblem(op, args)
    if (problem) return { ok: false, ...bridgeArgsRefusal(problem) }
    // An op newer than the screen's bridge version is not its to call (door.ts).
    if (!granted || !bridgeSpeaks(bridge, op)) return refused()
    const member = world.memberOf(viewer)
    if (!member) return refused()
    if (notPressed(changes(op), pressed)) return { ok: false, kind: 'forbidden', body: { error: NOT_PRESSED.error, code: NOT_PRESSED.code } }
    const actor: Actor = { kind: 'human', via: { plugin: manifest.id, version: manifest.version } }
    return GATE[op]({ world, member, actor, pluginTypes, fieldsOf, narrowed: manifest.hands?.bridge !== undefined, pluginId: manifest.id, outsideLabel: opts.outsideLabel ?? OUTSIDE_FALLBACK, creates, runFunction: opts.runFunction ?? null, pages: opts.pages ?? {}, madeFiles }, args)
  }

  /**
   * A call the app sends on to the server (main's `plugins:bridge`): a server op through the gate, a run op of the
   * server's (`runs.*`) through the attached run player; anything else is unknown, as the server answers it.
   */
  async function serverCall(op: string, args: Record<string, unknown>, pressed = false): Promise<PluginBridgeAnswer> {
    if (isRunOp(op) && RUN_OPS[op].where === 'server') return opts.runs ? runCall(opts.runs, op, args, pressed) : unknown()
    return frameAnswer(await call(op, args, pressed))
  }
  let madePage: string | null = null
  const unknown = (): PluginBridgeAnswer => ({ ok: false, error: { code: BRIDGE_ERROR.unknownOp, message: 'unknown op' } })

  /** A record of the plugin's handed types the viewer reads now, or null. */
  const readable = (recordId: unknown) => {
    const member = world.memberOf(viewer)
    if (!member || typeof recordId !== 'string') return null
    const got = world.get(member, recordId)
    return got.ok && pluginTypes.has(got.value.record.type) ? got.value.record : null
  }
  /** The viewer's own run, of a record they still read (else it is not there for them). */
  const runOf = (player: RunPlayer, runId: unknown) => {
    const run = player.all().find(r => r.runId === runId)
    return run && run.by === viewer && readable(run.recordId) ? run : null
  }

  /** A run op, answered by the attached player as the run engine will (one refusal for every reason the gate says no). */
  async function runCall(player: RunPlayer, op: RunOp, raw: Record<string, unknown>, pressed: boolean): Promise<PluginBridgeAnswer> {
    const refuse = frameAnswer(refused())
    const a = parseRunOpArgs(op, raw)
    if (!granted || !a) return refuse
    // runs.start is the door's (by its kind); answering, opening the run and its confirm were the app's to refuse (`appRefuses`).
    if (notPressed(changes(op), pressed)) return NOT_PRESSED_ANSWER
    switch (op) {
      case 'runs.start': {
        const record = readable(a.recordId)
        // The same request again answers the run it made, even after the record moved on.
        const asked = record && player.requested(viewer, record.id, a.step as string, a.requestId as string)
        if (asked) return { ok: true, data: { runId: asked, reused: true } }
        const step = Object.prototype.hasOwnProperty.call(manifest.steps, a.step as string) ? manifest.steps[a.step as string] : undefined
        // A declared step a person starts (never one the AI's turn runs by itself), of this record's type, in the state
        // the step is for (the engine does not run a record that left it).
        if (!record || !step || step.start !== 'person' || !step.for || step.for.type !== record.type || step.for.state !== record.state || !player.has(a.step as string)) return refuse
        const r = await player.start(record.id, a.step as string, a.requestId as string, viewer)
        return r.ok ? { ok: true, data: { runId: r.runId, ...(r.reused ? { reused: true } : {}) } } : refuse
      }
      case 'runs.list':
        return readable(a.recordId) ? { ok: true, data: { runs: player.list(a.recordId as string, viewer) } } : refuse
      case 'runs.events': {
        const run = runOf(player, a.runId)
        const r = run && await player.events(run.runId, viewer, a.after as number, a.version as number, 'screen')
        return r && r.ok ? { ok: true, data: { events: r.events, state: r.state, retryAfterMs: RUN_POLL_MS } } : refuse
      }
      case 'runs.answer': {
        const run = runOf(player, a.runId)
        if (!run) return refuse
        const r = await player.answer(run.runId, a.waitId as string, { ...(a.choice !== undefined ? { choice: a.choice as string } : {}), ...(a.text !== undefined ? { text: a.text as string } : {}) }, { by: viewer, from: 'screen' })
        if (r.ok) return { ok: true, data: { accepted: true } }
        return r.code === 'BAD_ANSWER'
          ? { ok: false, error: { code: BRIDGE_ERROR.badRequest, message: '選べるもののどれかで答えてください' } }
          : { ok: false, error: { code: 'RUN_NOT_WAITING', message: 'この問いには、もう答えられません' } }
      }
      case 'runs.stop': {
        const run = runOf(player, a.runId)
        const r = run && player.stop(run.runId, viewer)
        return r && r.ok ? { ok: true, data: { stopped: r.stopped } } : refuse
      }
      case 'ui.confirm': {
        // The core's own: it opens its sheet or nothing; the screen never learns more than whether it opened.
        const run = runOf(player, a.runId)
        const r = run && player.confirm(run.runId, a.waitId as string, viewer)
        return r && r.ok ? { ok: true, data: { opened: r.opened } } : refuse
      }
      case 'runs.open': {
        // ［答える］: the app opens the run's own consultation in its chat; the screen learns only whether it opened. The demo
        // has no chat of the run to open, so it says opened for the viewer's own run (the consult panel stands for it).
        const run = runOf(player, a.runId)
        return run ? { ok: true, data: { opened: true } } : refuse
      }
      default: return refuse
    }
  }

  /** A consult op (ACB's own chat): what the screen shows, and the consult AI's tool results for it. */
  function consultCall(channel: ConsultChannel, op: RunOp, raw: Record<string, unknown>): PluginBridgeAnswer {
    const refuse = frameAnswer(refused())
    const a = parseRunOpArgs(op, raw)
    if (!granted || !a) return refuse
    if (op === 'consult.events') {
      // The viewer's own consult, and of the records it changed only those they read.
      const events = channel.read(a.after as number, a.version as number, viewer).flatMap<RunEvent>(e => {
        if (e.kind !== 'consult_changed') return [e]
        const recordIds = e.recordIds.filter(id => readable(id))
        return recordIds.length > 0 ? [{ ...e, recordIds }] : []
      })
      return { ok: true, data: { events, retryAfterMs: RUN_POLL_MS } }
    }
    // screen.context, as the app takes it (client/shared/screen-context.ts, chat-server): always `accepted` — the screen
    // never learns what the person can read — and what is kept is only a record the person reads, the field names the
    // plugin hands its screen for that type, and the selected records they read. Names only: the consult AI reads the
    // values again (design 6-3).
    const record = a.recordId === undefined ? null : readable(a.recordId)
    const handedHere = record ? fieldsOf(record.type) : new Set<string>()
    const def = record ? world.typeOf(world.memberOf(viewer)!, record.type) : null
    const names = record && def ? ((a.fields as string[] | undefined) ?? []).filter(n => Object.prototype.hasOwnProperty.call(def.fields, n) && (handedHere === null || handedHere.has(n))) : []
    const selected = ((a.selected as string[] | undefined) ?? []).filter(id => readable(id))
    channel.setContext({ ...(record ? { recordId: record.id } : {}), ...(names.length ? { fields: names } : {}), ...(selected.length ? { selected } : {}) })
    return { ok: true, data: { accepted: true } }
  }

  /** One message from the frame's port → the reply posted back on it (with its id), or null for none. */
  async function onFrameMessage(data: unknown, pressed = false): Promise<({ id: string | number } & PluginBridgeAnswer) | null> {
    const at = new Date().toISOString()
    const msg = isObj(data) ? data : null
    const said = (answer: PluginBridgeAnswer, op: string) => { log.push({ at, op, ok: answer.ok, ...(answer.ok ? {} : { code: answer.error.code, message: answer.error.message }) }); return answer }
    // The run's own ops of the core (ui.confirm, the app's own since #1519): answered by an attached player or channel, as
    // the app answers them; with none attached, unknown (the preview has no run to open a sheet for). The consult's ops the
    // app reads itself (screen.context, consult.events) go through its envelope below, which checks their shape first.
    if (msg && isRunOp(msg.op) && RUN_OPS[msg.op].where === 'core' && (opListOf(msg.op) === 'run' || (opListOf(msg.op) === 'app' && !CONSULT_OPS.includes(msg.op))) && (typeof msg.id === 'string' || typeof msg.id === 'number')) {
      const op = msg.op
      const args = msg.args === undefined ? {} : msg.args
      const consultOp = CONSULT_OPS.includes(op)
      const answer = !isObj(args) ? frameAnswer(refused())
        : appRefuses(op, pressed) ? NOT_PRESSED_ANSWER
        : consultOp ? (opts.consult ? consultCall(opts.consult, op, args) : unknown())
          : opts.runs ? await runCall(opts.runs, op, args, pressed) : unknown()
      return { id: msg.id, ...said(answer, op) }
    }
    const envelope = parseBridgeMessage(data)
    if (!envelope.ok) {
      log.push({ at, op: String((data as { op?: unknown } | null)?.op ?? '?'), ok: false, code: envelope.code })
      return envelope.id === null ? null : { id: envelope.id, ok: false, error: { code: envelope.code, message: envelope.message } }
    }
    const c = envelope.call
    if (appRefuses(c.op, pressed)) return { id: envelope.id, ...said(NOT_PRESSED_ANSWER, c.op) }
    // A document is read on the person's PC (`documents.read`, the app's features/plugins/documents.ts): only a path the
    // door lists for the record now (`records.made_files`, compared exactly), answered in the app's own split. Every
    // refusal is the one answer, as the app's. With no hash handed in (the page's demo), there is nothing to read.
    if (c.to === 'documents') return { id: envelope.id, ...said(await readDocument(c.args), c.op) }
    if (c.to === 'app') {
      // screen.context and consult.events are the app's own now (#1473): kept for the consultation and answered from it
      // (with a channel); with no one to keep them, unknown — as the app's host says it.
      if (c.op === 'consult.events') return { id: envelope.id, ...said(opts.consult ? consultCall(opts.consult, 'consult.events', { after: c.args.after, version: c.args.version }) : unknown(), c.op) }
      if (c.op === 'screen.context') return { id: envelope.id, ...said(opts.consult ? consultCall(opts.consult, 'screen.context', { ...(c.args.recordId !== null ? { recordId: c.args.recordId } : {}), ...(c.args.fields.length ? { fields: c.args.fields } : {}), ...(c.args.selected.length ? { selected: c.args.selected } : {}) }) : unknown(), c.op) }
      // consult.open: the paragraph of the document as it is now, only for the version the screen showed (the app's rule).
      if (c.op === 'consult.open') {
        const answer = await consultOpenWith(c.args, {
          call: async (_op, a) => readDocument(a as { recordId: string; path: string }),
          open: target => { log.push({ at, op: c.op, ok: true, opened: target }); return { ok: true, data: null } },
        })
        if (!answer.ok) log.push({ at, op: c.op, ok: false, code: answer.error.code })
        return { id: envelope.id, ...answer }
      }
      // documents.make: the page, kept here for the preview to show (the app keeps it in the person's 今日のフォルダ and opens it).
      if (c.op === 'documents.make') {
        const answer = await serverCall('compute.document', { ...c.args })
        if (!answer.ok) return { id: envelope.id, ...said(answer, c.op) }
        const { html, name } = answer.data as { html: string; name: string }
        madePage = html
        return { id: envelope.id, ...said({ ok: true, data: { name: `${name}.html` } }, c.op) }
      }
      log.push({ at, op: c.op, ok: true, opened: c.args })
      return { id: envelope.id, ok: true, data: null }
    }
    return { id: envelope.id, ...said(await serverCall(c.op, c.args, pressed), c.op) }
  }

  async function readDocument(args: { recordId: string; path: string }): Promise<PluginBridgeAnswer> {
    const notRead: PluginBridgeAnswer = { ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: DOCUMENT_NOT_READ_TEXT } }
    if (!opts.sha256) return notRead
    const listed = await call('records.made_files', { recordId: args.recordId })
    const files = listed.ok ? (listed.value.value as { files: Array<{ path: string }> }).files : []
    if (!files.some(f => f.path === args.path)) return notRead
    const text = made.get(viewer)?.get(args.recordId)?.get(args.path)
    if (text === undefined || new TextEncoder().encode(text).length > DOCUMENT_MAX_BYTES) return notRead
    const answer: DocumentAnswer = { path: args.path, version: documentVersionWith(opts.sha256, text), paragraphs: paragraphsWith(opts.sha256, text) }
    return { ok: true, data: answer }
  }

  return {
    call, serverCall, onFrameMessage, log,
    /**
     * A file a step's run made for a record on `userId`'s PC (default: the viewer), as the app would find it: a text kind
     * under `.personal/` (anything else is a test's mistake and throws). Listed by `records.made_files`, read by
     * `documents.read`; written again, it is the file changed (a paragraph rewritten).
     */
    madeFile(recordId: string, path: string, text: string, userId: string = viewer) {
      if (!isPersonalPath(path) || !isDocumentKind(path)) throw new Error(`作った物は .personal/ の下の文書（md・txt・html）にしてください: ${path}`)
      const mine = made.get(userId) ?? new Map<string, Map<string, string>>()
      const files = mine.get(recordId) ?? new Map<string, string>()
      files.set(path, text)
      mine.set(recordId, files)
      made.set(userId, mine)
    },
    /** Look through another person's eyes (the preview's 「この人で見る」). */
    viewAs(userId: string) { if (world.memberOf(userId)) viewer = userId },
    /** The OK the type rule names, pressed (ACB's approval card; the kit has none): the latest waiting one, or this one. */
    approveOk(approvalId?: string) {
      const id = approvalId ?? world.okRequests().filter(r => r.state === 'pending').at(-1)?.id
      return id ? world.approveOk(id) : Promise.resolve({ ok: false, kind: 'conflict', body: { error: 'OK を待っているお願いはありません', code: 'NOT_PENDING' } } as Refusal)
    },
    get viewer() { return viewer },
    /** The page the last `documents.make` made, or null. */
    get madePage() { return madePage },
  }
}

export type FakeBridge = ReturnType<typeof createFakeBridge>
