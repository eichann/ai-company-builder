/**
 * The sample company in memory: what the fake bridge's gate reads and writes. It answers in the server's
 * shapes (RecordQueryResult, RecordDetail, the engine's refusals with their codes) so a screen written
 * against it meets the same answers on staging. It is a small stand-in for the record engine, not a copy: what a
 * query may ask and what a value may be are the server's own rules (shared/core/record-query.ts, record-values.ts);
 * the order of an action's checks follows the engine's (missing → no such action → `via` → version → state → who
 * (with `who_unless`) → note → arguments and their values → version; a correction that changes nothing writes
 * nothing). Record links and decisions sent with an action, someone's OK (`ok_from`) and searches by an interface, a
 * person across records, a file or a finish date it does not reproduce, and says so (`KIT_NOT_REPRODUCED`). What it
 * cannot know (who really holds a role in a company, `link:` who-entries) it answers on the safe side. **Who may read a
 * record, and which folder one may be put in, it does not ask**: everyone in the sample reads everything.
 * tests/kit-vs-real.test.ts asks it and a real test company the same calls.
 */
import { mayApprove, okApprover, type ApproverSpec } from '../../shared/core/approvals'
import { addBusinessDays, addDays, inWorkingHours } from '../../shared/core/business-days'
import { askersOf, nobodyElseText, ownOkText } from '../../shared/core/ok-askers'
import { readOkBy } from '../../shared/core/type-rules'
import { waitOfNotice, waitsOfDayText, waitStands, waitTellings, waitText } from '../../shared/core/type-waits'
import { sampleLocal, sampleNow } from './sample-clock'
import {
  RECORD_TITLE_ARG, RECORD_TITLE_CHANGE, actionWho, callOf, checkValue, implementsInterface, isCorrection, isReplyStep, isSettledStep, doneByHand, asGiven, mayLeaveOut, givesNothing, NOTHING_GIVEN, notOnCreate, normalizeRecordTitle, NOTE_MAX, parseRecordQuery, parseTagsValue, queryProblem, reaches, roleOfWho, ruleRefusal, SLOT_FIELDS, okByLabel, okNeededBy, rulesUnmetBy, setsRecordTitle, CREATE_NOT_ALLOWED, DUPLICATE_RECORD, UNIQUE_DEFAULT_SAY, uniqueKeysOf,
  type ActionDef, type LedgerEntry, type LedgerValue, type PluginManifest, type RecordDetail, type RecordLinkView, type RecordQueryResult, type RecordSummary, type TypeDefinition,
} from './contract'
import { settingValue, type SampleData, withHeld, type SampleRecord } from './sample-data'

export interface Member { companyId: string; userId: string; role: string }
export type Refusal = { ok: false; kind: 'bad-request' | 'forbidden' | 'not-found' | 'conflict' | 'too-large'; body: { error: string; code?: string } & Record<string, unknown> }
export type Outcome<T> = { ok: true; value: T } | Refusal
/** `consult`: the AI answering in ACB's chat (the core's own place, `via: screen`), not a step's run. */
export interface Actor { kind: 'human' | 'ai'; via?: { plugin: string; version: string }; consult?: true }

const refuse = (kind: Refusal['kind'], error: string, code?: string, extra: Record<string, unknown> = {}): Refusal =>
  ({ ok: false, kind, body: { error, ...(code ? { code } : {}), ...extra } })
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** `touched`: the order records were changed in (0: as the sample has them) — the latest first, as the server lists them. */
interface Row { rec: SampleRecord; version: number; updatedAt: string; touched: number; entered: { at: string; version: number } }

/** A step that something began by itself, as it would start: all that belongs to its record is over (`count`: how many), or an answer came. */
export interface KitBegun { at: string; step: string; label: string; recordId: string; title: string; userId: string; name: string; count?: number }
/** A record whose mail an answer may be said to have come to: its step would start. */
export interface KitAnswerable { step: string; label: string; recordId: string; title: string; name: string }
/** A notice of a type's `waits` in the practice company: when, to whom, in the server's words. */
export interface KitTold { at: string; userId: string; name: string; recordId: string; count: number; text: string }
/** The practice company's time goes on this far in one go. */
export const ADVANCE_DAYS_MAX = 400

export interface ApprovalRequest {
  id: string; operation: string; recordId: string | null; input: Record<string, unknown>; requestedBy: string; requestedAt: string
  state: 'pending' | 'approved' | 'stale'
  /** Who gives the OK by the plugin's mapping; null: this practice company reads none (the department managers, as the core's rule when nothing names one). */
  approver: ApproverSpec | null
  /** The values of the fields asked, when it was asked. */
  before: Record<string, LedgerValue>
  outcome: { by: string; at: string; note: string | null } | null
}

/**
 * An OK asked from a screen for an action a type rule's `ok_by` holds (`records.request_ok`, services/approvals.ts
 * `requestAction`): fixed to the record's version and the rules it needs; nothing is written until it is approved.
 */
export interface OkRequest { id: string; recordId: string; version: number; action: string; input: Record<string, unknown>; rules: string[]; by: ApproverSpec; askedAt: string; changes: ReadonlyArray<{ field: string; after: LedgerValue }>; requestedBy: string; actor: Actor; state: 'pending' | 'approved' | 'stale'; askers: ReadonlySet<string>; outcome: { by: string; at: string; note: string | null } | null }
/** What one act would do, without writing (the engine's `planAct`): the OKs it needs, by rule. */
export interface ActPlan { planned: true; oks: Array<{ rule: string; by: string }>; type: string }

/** As the engine's `bad` (record-engine/refusals.ts). */
const bad = (error: string, code = 'BAD_REQUEST') => refuse('bad-request', error, code)
/**
 * What the practice company does not reproduce: said so, never an answer the real one might not give. (On a test
 * company it runs as it is: `acb-kit preview --real`, `acb-kit test`.)
 */
export const KIT_NOT_REPRODUCED = 'KIT_NOT_REPRODUCED'
const notReproduced = (what: string) => refuse('conflict', `下見では${what}を再現できません。テスト会社（acb-kit preview --real）で確かめてください`, KIT_NOT_REPRODUCED)

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const SAMPLE_COMPANY = 'sample-company'

/** Who a `who` entry names on a record of the sample company. */
export function holdersOf(entry: string, rec: SampleRecord | null, data: SampleData): string[] {
  if (entry === 'ai') return []
  if (entry === 'anyone' || entry === 'viewer') return data.people.map(p => p.id)
  if (entry === 'admin') return data.people.filter(p => p.role === 'owner' || p.role === 'admin').map(p => p.id)
  if (entry === 'dept_manager') return data.people.filter(p => p.deptManager).map(p => p.id)
  const role = roleOfWho(entry)
  if (role !== null) { const held = data.roles?.[role]; return Array.isArray(held) ? [...held] : [] }
  const v = rec?.fields?.[entry]
  return typeof v === 'string' ? [v] : []
}

export const nameOf = (data: SampleData, id: string): string => data.people.find(p => p.id === id)?.name ?? id

/** One write of the plugin's to the outside service in the practice company (the server's plugin operation row). */
export interface KitOperation {
  id: string
  recordId: string
  /** The plugin's operation (`update_deal`), or `undo`. */
  operation: string
  /** The values before, of the fields it wrote (what ［元に戻す］ writes back). */
  previous: Record<string, unknown>
  /** The fields it was asked to write (names). */
  fields: string[]
  /** The record's version it made in ACB. */
  recordVersion: number
  /** Written back since (or a write-back itself). */
  undone: boolean
  /** The fields written back so far, a field at a time (plugin-operation-undo.ts with `fields`); all of them = `undone`. */
  undoneFields?: string[]
  actorId: string
  actorKind: 'person' | 'ai'
  /** Whose OK it was written with, when it needed one. */
  approvedBy: string | null
  at: string
}

/** What the plugin's mapping says of a write (the demo's: demo/approvals.ts `writeRules`): the fields it never writes, those that ask first, and who gives that OK. */
export type WriteRules = (operation: string, fields: Record<string, LedgerValue>, current: Record<string, LedgerValue>, byAi: boolean) => { off: string[]; prior: string[]; approver: ApproverSpec }

/** No asker is left out of who may say an OK. */
const NOBODY: ReadonlySet<string> = new Set()

export function createWorld(input: { manifest: PluginManifest; types: Map<string, TypeDefinition>; data: SampleData; now?: () => string; writeRules?: WriteRules }) {
  const { manifest, types, data, writeRules } = input
  let advanced: string | null = null
  const now = () => (advanced === null ? (input.now ?? (() => sampleNow(data.today)))() : sampleNow(advanced))
  // One moment for the whole sample: records without `movedDaysAgo` all moved then, those with it that many days before.
  const opened = Date.parse(now())
  const movedAt = (r: SampleRecord) => new Date(opened - (r.movedDaysAgo ?? 0) * 86_400_000).toISOString()
  const rows = new Map<string, Row>(data.records.map(r => [r.id, { rec: withHeld(structuredClone(r), opened), version: 1, updatedAt: movedAt(r), touched: 0, entered: { at: movedAt(r), version: 1 } }]))
  const approvals = new Map<string, ApprovalRequest>()
  /** What went to the outside service in this practice company (a change written there, or written back), in order. */
  const outsideWrites: Array<{ recordId: string; at: string; fields: Record<string, LedgerValue> }> = []
  /** A screen's create's request key → the record it makes (the server derives the id from the key). */
  const madeIds = new Map<string, string>()
  let approvalSeq = 0
  let touches = 0
  /** Each record's 経緯 written here (the sample's own past is not: it starts empty), oldest first, as the engine keeps it. */
  const ledger = new Map<string, LedgerEntry[]>()
  const keep = (entry: LedgerEntry) => { ledger.set(entry.recordId, [...(ledger.get(entry.recordId) ?? []), entry]) }
  /** An entry the engine would write for a change made here (no decision, no attachment). */
  const entryOf = (row: Row, actor: Actor, member: Member, action: string, changes: LedgerEntry['changes'], note = '', fromState = row.rec.state): LedgerEntry => ({
    recordId: row.rec.id, version: row.version, action, fromState, toState: row.rec.state, actorId: member.userId, actorKind: actor.kind, actorSource: null,
    at: row.updatedAt, note, changes, attachments: [], decision: null, isDecision: false, typeVersion: types.get(row.rec.type)?.version ?? 1, reversesVersion: null,
    proposedBy: null, conversationId: null, runId: actor.kind === 'ai' && !actor.consult ? 'kit-run' : null, ...(actor.via ? { via: actor.via } : {}),
  })

  const memberOf = (userId: string): Member | null => {
    const p = data.people.find(x => x.id === userId)
    return p ? { companyId: SAMPLE_COMPANY, userId: p.id, role: p.role } : null
  }
  const summary = (row: Row): RecordSummary => {
    const t = types.get(row.rec.type)
    const fields: RecordSummary['fields'] = {}
    for (const [k, def] of Object.entries(t?.fields ?? {})) if (def.source === 'server') {
      // A field with no value: null on a record read in from a connected service, not there on one made in ACB.
      const v = Array.isArray(row.rec.fields?.[k]) ? JSON.stringify(row.rec.fields[k]) : row.rec.fields?.[k]
      if (v !== undefined || manifest.uses) fields[k] = (v ?? null) as RecordSummary['fields'][string]
    }
    return { id: row.rec.id, type: row.rec.type, typeVersion: t?.version ?? null, title: row.rec.title, summary: '', path: null, state: row.rec.state, fields, version: row.version, updatedAt: row.updatedAt }
  }
  const isMember = (id: string) => data.people.some(p => p.id === id)
  const linkIds = (rec: SampleRecord, name: string): string[] => {
    const v = rec.links?.[name]
    return v === undefined ? [] : Array.isArray(v) ? v : [v]
  }

  /** A query as the server's (records.ts); `whole`: every match, not a page (`queryAll`, for counts and sums). */
  function query(_member: Member, body: unknown, whole = false): Outcome<RecordQueryResult> {
    const q = parseRecordQuery(body)
    if (typeof q === 'string') return refuse('bad-request', q)
    if (q.implements || q.actor || q.linkedToFile || q.finishedSince) return notReproduced('この探し方')
    let list = [...rows.values()]
    if (q.type) {
      const def = types.get(q.type)
      if (!def) return refuse('bad-request', `Unknown type ${q.type}`)
      const problem = queryProblem(q, def)
      if (problem !== null) return refuse('bad-request', problem)
      list = list.filter(r => r.rec.type === q.type)
    }
    const value = (r: Row, field: string) => summary(r).fields[field] ?? null
    /** A value of another kind than the bound is in no range (as in the server's database). */
    const within = (v: unknown, bound: unknown, hit: (order: number) => boolean) => bound === undefined || (typeof v === typeof bound && hit((v as number) < (bound as number) ? -1 : v === bound ? 0 : 1))
    if (q.ids) list = list.filter(r => q.ids!.includes(r.rec.id))
    if (q.state) list = list.filter(r => q.state!.includes(r.rec.state))
    for (const f of q.fields) list = list.filter(r => f.values.includes(value(r, f.name)))
    for (const c of q.contains) list = list.filter(r => parseTagsValue(value(r, c.name)).includes(c.tag))
    for (const w of q.ranges) {
      list = list.filter(r => { const v = value(r, w.name); return v !== null && within(v, w.gte, o => o >= 0) && within(v, w.lt, o => o < 0) })
    }
    if (q.link) {
      const { name, id } = q.link
      if (!rows.has(id)) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
      list = list.filter(r => linkIds(r.rec, name).includes(id))
    }
    if (q.linkedTo) {
      // Both directions, one or two hops, the start itself left out (records.ts `linkedTo`).
      const { id, hops } = q.linkedTo
      if (!rows.has(id)) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
      const neighbours = (of: string) => [...Object.values(rows.get(of)?.rec.links ?? {}).flat(), ...linkIdsTo(of)]
      const reached = new Set(neighbours(id))
      if (hops === 2) for (const n of [...reached]) for (const m of neighbours(n)) reached.add(m)
      reached.delete(id)
      list = list.filter(r => reached.has(r.rec.id))
    }
    // (As SQLite's LIKE: A–Z either way.)
    const plain = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase())
    if (q.text) list = list.filter(r => plain(r.rec.title).includes(plain(q.text!)))
    // The latest changed first; by a field when asked, records without it last.
    list.sort((a, b) => {
      if (q.sort) {
        const [x, y] = [value(a, q.sort.field), value(b, q.sort.field)]
        if (x !== y) return x === null ? 1 : y === null ? -1 : (x < y ? -1 : 1) * (q.sort.order === 'desc' ? -1 : 1)
      }
      return b.touched - a.touched || (a.updatedAt === b.updatedAt ? 0 : a.updatedAt < b.updatedAt ? 1 : -1) || (a.rec.id < b.rec.id ? -1 : 1)
    })
    const total = list.length
    if (whole) return { ok: true, value: { total, records: list.map(summary) } }
    if (q.countOnly) return { ok: true, value: { total, records: [] } }
    return { ok: true, value: { total, records: list.slice(q.offset, q.offset + q.limit).map(summary) } }
  }
  const linkIdsTo = (id: string): string[] => [...rows.values()].filter(r => Object.values(r.rec.links ?? {}).flat().includes(id)).map(r => r.rec.id)

  /** A link that says where the record came from (`origin`) is not removed by hand. */
  const madeWith = (source: Row, name: string) => (types.get(source.rec.type)?.links[name]?.origin ? { fixed: true as const, origin: true as const } : {})

  function get(_member: Member, recordId: string): Outcome<RecordDetail> {
    const row = rows.get(recordId)
    if (!row) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
    const links: RecordLinkView[] = []
    for (const [name, v] of Object.entries(row.rec.links ?? {})) {
      for (const id of Array.isArray(v) ? v : [v]) { const r = rows.get(id); if (r) links.push({ name, direction: 'out', record: summary(r), ...madeWith(row, name) }) }
    }
    for (const other of rows.values()) {
      for (const [name, v] of Object.entries(other.rec.links ?? {})) {
        if ((Array.isArray(v) ? v : [v]).includes(recordId)) links.push({ name, direction: 'in', record: summary(other), ...madeWith(other, name) })
      }
    }
    return { ok: true, value: { record: summary(row), links } }
  }

  /**
   * A type's `unique` keys (shared/core/type-create.ts), as the server holds them: a write that would newly take values
   * another record holds is refused, naming it (the sample reads every record).
   */
  function duplicateOf(def: TypeDefinition, recordId: string | null, before: Record<string, unknown> | null, after: Record<string, unknown>) {
    if (!def.unique) return null
    const had = new Set(uniqueKeysOf(def.unique, before ?? {}).map(k => `${k.name}\u0000${k.value}`))
    for (const k of uniqueKeysOf(def.unique, after)) {
      if (had.has(`${k.name}\u0000${k.value}`)) continue
      const holder = [...rows.values()].find(o => o.rec.id !== recordId && o.rec.type === def.name
        && uniqueKeysOf(def.unique, o.rec.fields ?? {}).some(h => h.name === k.name && h.value === k.value))
      if (holder) return refuse('conflict', def.unique[k.name].say ?? UNIQUE_DEFAULT_SAY, DUPLICATE_RECORD, { key: k.name, fields: def.unique[k.name].fields, existing: holder.rec.id })
    }
    return null
  }

  /** A type's `rules`, as the engine refuses a write that breaks one (server/src/services/record-engine/type-rules.ts); its `unique` first. */
  function brokenRules(def: TypeDefinition, before: Record<string, unknown> | null, after: Record<string, unknown>, gives: (field: string) => boolean, actor: Actor, recordId: string | null, okGiven: ReadonlySet<string> = new Set()) {
    const duplicate = duplicateOf(def, recordId, before, after)
    if (duplicate) return duplicate
    const broken = rulesUnmetBy(def, before, after, okGiven)
    if (broken.length === 0) return null
    const roleLabel = (role: string) => own(manifest.roles, role)?.label ?? null
    const { error, code, unmet } = ruleRefusal(def, broken, { gives, ai: actor.kind === 'ai', okLabel: by => okByLabel(by, roleLabel) })
    return refuse('conflict', error, code, { unmet })
  }

  /** The engine's order of checks for an action (server/src/services/record-engine/act.ts `prepare`), on the sample. */
  /**
   * `plan`: every check, nothing written; the answer is the OKs the write needs (rules of `ok_by` alone are not refused).
   * `okGiven`: the rules whose OK an approved request carries (only `approveOk` passes it).
   */
  async function act(member: Member, actor: Actor, recordId: string, actionName: string, body: unknown, opts: { plan?: boolean; okGiven?: ReadonlySet<string> } = {}): Promise<Outcome<unknown>> {
    const row = rows.get(recordId)
    if (!row) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
    const def = types.get(row.rec.type)
    if (!def) return refuse('conflict', 'この記録の型の定義がありません', 'TYPE_UNKNOWN')
    const action: ActionDef | undefined = own(def.actions, actionName)
    if (!action) return refuse('not-found', 'この操作はありません', 'ACTION_NOT_FOUND')
    // The kit's AI is a step's run, unless it answers a consultation: the core's own reading of the call.
    const call = callOf({ ...actor, runId: actor.kind === 'ai' && !actor.consult ? 'kit-run' : null })
    if (!reaches(action, call) || (call.from === 'plugin' && action.approval === 'prior')) {
      return refuse('forbidden', 'この操作はここからはできません。本体の画面から行ってください', 'NOT_VIA')
    }
    const b = body as Record<string, unknown> | null
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return bad('The body must be an object')
    if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return bad('expectedVersion: the version you saw', 'VERSION_REQUIRED')
    const note = b.note === undefined ? '' : b.note
    if (typeof note !== 'string' || note.length > NOTE_MAX) return bad(`note: up to ${NOTE_MAX} characters`)
    if (action.from && !action.from.includes(row.rec.state)) return refuse('conflict', 'いまの状態ではこの操作はできません', 'ACTION_NOT_ALLOWED_IN_STATE', { state: row.rec.state })
    if (action.whoFallback) return notReproduced('担当がいない時だけほかの人ができる操作')
    const allowed = actionWho(action, row.rec.fields ?? {}).some(w => holdersOf(w, row.rec, data).includes(member.userId) || (w === 'ai' && actor.kind === 'ai'))
    if (!allowed) {
      if (actor.kind === 'human' && (action.okFrom ?? []).some(w => row.rec.fields?.[w] === member.userId)) return notReproduced('ほかの人の OK をもらって進める操作')
      return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    }
    if (action.note === 'required' && note.trim() === '') return bad('この操作にはひとことのメモが要ります', 'NOTE_REQUIRED')
    const rawArgs = (b.args ?? {}) as Record<string, unknown>
    if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return bad('args must be an object')
    for (const k of Object.keys(rawArgs)) if (!(k in action.args)) return bad(`Unknown argument ${k}`)
    const args: Record<string, string | number | boolean | null> = {}
    let title = row.rec.title
    for (const [name, kind] of Object.entries(action.args)) {
      if (rawArgs[name] === undefined && mayLeaveOut(action, name)) continue
      if (rawArgs[name] === undefined || rawArgs[name] === null) return bad(`${name} is required`, 'ARG_REQUIRED')
      if (name === RECORD_TITLE_ARG && setsRecordTitle(def, action)) {
        const t = normalizeRecordTitle(rawArgs[name])
        if ('error' in t) return bad(t.error, 'BAD_VALUE')
        title = t.title
        continue
      }
      const v = checkValue({ ...def.fields[name], kind }, rawArgs[name], isMember)
      if (v !== null && typeof v === 'object') return bad(`${name}: ${v.error}`, 'BAD_VALUE')
      args[name] = v
    }
    const links = b.links ?? {}
    if (typeof links !== 'object' || Array.isArray(links)) return bad('links must be an object')
    for (const name of Object.keys(links)) if (!(action.links ?? []).includes(name)) return bad(`This action does not set the link ${name}`, 'BAD_LINK')
    if (Object.keys(links).length > 0) return notReproduced('つながりを変える操作')
    if (action.to === null && Object.keys(action.args).length === 0) return bad('links: the records to link', 'LINKS_REQUIRED')
    if (givesNothing(action, rawArgs)) return bad(NOTHING_GIVEN.error, NOTHING_GIVEN.code)
    if (b.decision !== undefined) return notReproduced('判断の根拠をつけた操作')
    if (b.expectedVersion !== row.version) return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: row.version })
    const fromState = row.rec.state
    const toState = action.to ?? fromState
    const fields = { ...(row.rec.fields ?? {}) }
    const changes: LedgerEntry['changes'] = []
    if (toState !== fromState) changes.push({ field: 'state', before: fromState, after: toState })
    if (title !== row.rec.title) changes.push({ field: RECORD_TITLE_CHANGE, before: row.rec.title, after: title })
    const next: Record<string, string | number | boolean | null> = { ...args }
    if (action.handTo && implementsInterface(def, 'work')) next.next_actor = next[action.handTo] ?? fields[action.handTo] ?? null
    for (const [name, v] of Object.entries(next)) {
      if ((fields[name] ?? null) !== v) changes.push({ field: name, before: fields[name] ?? null, after: v })
      fields[name] = v
    }
    // Planned, nothing would change: nothing to ask an OK for (act.ts `planAct`).
    if (opts.plan && changes.length === 0) return refuse('conflict', 'この操作では何も変わりません', 'NOTHING_CHANGES')
    // A correction that changes nothing: no entry, no new version (act.ts).
    if (isCorrection(asGiven(action, rawArgs)) && changes.length === 0) return { ok: true, value: { record: summary(row), entry: null } }
    const oks = okNeededBy(def, row.rec.fields ?? {}, fields)
    const given = opts.plan ? new Set([...(opts.okGiven ?? []), ...oks.map(o => o.rule)]) : opts.okGiven
    const unmet = brokenRules(def, row.rec.fields ?? {}, fields, f => own(action.args, f) !== undefined, actor, row.rec.id, given)
    if (unmet) return unmet
    if (opts.plan) return { ok: true, value: { planned: true, oks: oks.filter(o => !(opts.okGiven ?? new Set()).has(o.rule)), type: def.name } satisfies ActPlan }
    row.rec = { ...row.rec, title, state: toState, fields }
    row.version++
    row.updatedAt = now()
    row.touched = ++touches
    if (toState !== fromState) row.entered = { at: row.updatedAt, version: row.version }
    const entry: LedgerEntry = {
      recordId, version: row.version, action: actionName, fromState, toState, actorId: member.userId, actorKind: actor.kind, actorSource: null,
      at: row.updatedAt, note, changes, attachments: [], decision: null, isDecision: action.decision, typeVersion: def.version, reversesVersion: null,
      proposedBy: null, conversationId: null, runId: null, ...(actor.via ? { via: actor.via } : {}),
    }
    // Kept as the engine keeps it: the AI of a step's run is told apart from the AI answering in a consultation.
    keep({ ...entry, runId: actor.kind === 'ai' && !actor.consult ? 'kit-run' : null })
    return { ok: true, value: { record: summary(row), entry } }
  }

  const notWritten = (off: string[]) => refuse('bad-request', `書き戻さない欄です：${off.join('、')}（何も変えていません）`, 'FIELD_NOT_WRITABLE', { fields: off })
  async function requestApproval(member: Member, _actor: Actor, _pluginId: string, recordId: string | null, operation: string, body: unknown): Promise<Outcome<unknown>> {
    const use = own(manifest.uses?.operations, operation)
    if (!use) return refuse('not-found', 'この操作はありません', 'OPERATION_NOT_FOUND')
    const rec = recordId ? rows.get(recordId)?.rec ?? null : null
    if (!use.who.some(w => holdersOf(w, rec, data).includes(member.userId))) return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    const input = (body ?? {}) as Record<string, unknown>
    const row = recordId ? rows.get(recordId) : undefined
    if (row && input.expectedVersion !== undefined && input.expectedVersion !== row.version) {
      return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: row.version })
    }
    const declared = own(manifest.operations, operation)
    const recordType = types.get(row?.rec.type ?? own(manifest.objects, declared?.object ?? '')?.recordType ?? '')
    // An operation that makes the record is held to its type's `create_who` too (plugin-operation-checks.ts).
    if (!row && declared?.kind === 'create' && recordType?.createWho && !mayCreate(recordType.createWho, member, _actor)) {
      return refuse('forbidden', _actor.kind === 'ai' ? CREATE_NOT_ALLOWED.ai : CREATE_NOT_ALLOWED.person, CREATE_NOT_ALLOWED.code)
    }
    if (recordType && typeof input.fields === 'object' && input.fields !== null) {
      const before = row ? row.rec.fields ?? {} : null
      const after = { ...row?.rec.fields, ...input.fields as Record<string, unknown> }
      // Whose OK a rule needs (`ok_by`) is asked when the request is approved, not when it is made (plugin-operation-approvals.ts `okAtApproval`).
      const oks = new Set(okNeededBy(recordType, before, after).map(o => o.rule))
      const unmet = brokenRules(recordType, before, after, f => own(recordType.fields, f) !== undefined, _actor, row?.rec.id ?? null, oks)
      if (unmet) return unmet
    }
    const current = (row?.rec.fields ?? {}) as Record<string, LedgerValue>
    const asked = (isPlain(input.fields) ? input.fields : {}) as Record<string, LedgerValue>
    const rules = row && declared?.kind === 'update' ? writeRules?.(operation, asked, current, _actor.kind === 'ai') : undefined
    if (rules?.off.length) return notWritten(rules.off)
    if (rules?.prior.length === 0) return refuse('conflict', 'この変更は承認なしで書けます', 'APPROVAL_NOT_NEEDED')
    // One pending request per person, operation, record and input: asking again answers their first (approvals.ts).
    const same = [...approvals.values()].find(x => x.state === 'pending' && x.requestedBy === member.userId && x.operation === operation && x.recordId === recordId && JSON.stringify(x.input) === JSON.stringify(input))
    if (same) return { ok: true, value: { outcome: 'approval-requested', approval: card(same), existing: true } }
    const id = `approval-${String(++approvalSeq).padStart(6, '0')}`
    const a: ApprovalRequest = {
      id, operation, recordId, input, requestedBy: member.userId, requestedAt: now(), state: 'pending', outcome: null,
      approver: rules?.approver ?? null, before: Object.fromEntries(Object.keys(asked).map(f => [f, current[f] ?? null])),
    }
    approvals.set(id, a)
    askedInOrder.push(id)
    return { ok: true, value: { outcome: 'approval-requested', approval: card(a), existing: false } }
  }
  /**
   * Whose OK of this write is no other person's (`ok_by: other:…`, shared/core/ok-askers.ts), as the server asks it:
   * nobody when none of its rules says so. The sample's own records have no past: their people are those they name now.
   */
  function askersFor(row: Row, oks: ReadonlyArray<{ by: string }>, after: Readonly<Record<string, unknown>>, moves: boolean, askedBy: string[]): ReadonlySet<string> {
    if (!oks.some(o => readOkBy(o.by).notAsker)) return NOBODY
    const kept = ledger.get(row.rec.id) ?? []
    const named = Object.entries(row.rec.fields ?? {}).map(([field, v]) => ({ field, before: null, after: v as LedgerValue }))
    const history = kept[0]?.version === 1 ? kept : [{ version: 1, fromState: null, toState: null, actorId: '', changes: named, reversesVersion: null }, ...kept.map((e, i) => ({ ...e, version: i + 2 }))]
    return askersOf(() => history, { after, moves, askedBy }) ?? NOBODY
  }
  /** Whether this person may give an OK that `requestedBy` asked for (shared/core/approvals.ts, the server's own question). */
  function mayGiveOk(spec: ApproverSpec, requestedBy: string, userId: string, askers: ReadonlySet<string> = NOBODY): boolean {
    if (askers.has(userId)) return false
    const p = data.people.find(x => x.id === userId)
    return !!p && mayApprove(spec, {
      isRequester: userId === requestedBy, isDeptManager: p.deptManager === true, isAdmin: p.role === 'owner' || p.role === 'admin',
      holdsRole: spec.startsWith('role:') && (data.roles?.[spec.slice('role:'.length)] ?? []).includes(userId),
    })
  }
  /** The one person a request is put to (approvals.ts `resolveApprover`): the first the rule names, else an owner / admin. */
  function askedFor(spec: ApproverSpec, requestedBy: string, askers: ReadonlySet<string> = NOBODY): string | null {
    if (spec === 'self') return requestedBy
    const first = (who: string) => holdersOf(who, null, data).filter(id => !askers.has(id)).sort()[0]
    return (spec === 'admin' ? undefined : first(spec)) ?? first('admin') ?? null
  }
  /** Who is waited for (approvals.ts `waitingFor`): the one asked and a role's holders; the one who asked only when it is theirs to give. */
  function okGivers(spec: ApproverSpec, requestedBy: string, askers: ReadonlySet<string> = NOBODY): string[] {
    const asked = [askedFor(spec, requestedBy, askers), ...(spec.startsWith('role:') ? holdersOf(spec, null, data) : [])].filter(id => id !== null)
    return [...new Set(asked)].filter(id => (id !== requestedBy || spec === 'self') && mayGiveOk(spec, requestedBy, id, askers)).sort()
  }
  /**
   * An OK given to a change a screen asked for: written once, as the one who asked (plugin-operation-approvals.ts
   * `executeApproved`). A value that moved since it was asked → stale, nothing written.
   */
  async function approveRequest(approvalId: string, by: string, reason: string): Promise<Outcome<unknown>> {
    const a = approvals.get(approvalId)
    if (!a || a.state !== 'pending') return refuse('conflict', 'このお願いはもう決まっています', 'NOT_PENDING')
    if (!mayGiveOk(a.approver ?? 'dept_manager', a.requestedBy, by)) return refuse('forbidden', 'この承認のお願いを承認できるのは、決められた人だけです', 'NOT_APPROVER')
    const row = a.recordId ? rows.get(a.recordId) : undefined
    const requester = memberOf(a.requestedBy)
    if (!row || !requester || !isPlain(a.input.fields)) return notReproduced('この操作の承認')
    const outcome = { by, at: now(), note: reason }
    if (Object.entries(a.before).some(([f, v]) => (row.rec.fields?.[f] ?? null) !== v)) {
      Object.assign(a, { state: 'stale', outcome })
      return refuse('conflict', 'お願いの後で値が変わったので、何も書きませんでした', 'APPROVAL_STALE')
    }
    // Marked before anything is awaited: one request, one write.
    Object.assign(a, { state: 'approved', outcome })
    const done = await runUpdate(requester, { kind: 'human', via: { plugin: manifest.id, version: manifest.version } }, manifest.id, row.rec.id, a.operation, { expectedVersion: row.version, fields: a.input.fields }, { approvedBy: by })
    if (!done.ok) Object.assign(a, { state: 'pending', outcome: null })
    return done
  }
  /** The practice company's typed writes (no outside tool here): the core's run of an update and its undo, as they answer. */
  /**
   * The plugin's writes to the outside service here, in the order made (the server's plugin operation rows): who made
   * it and when, the fields asked, the record's version it made, and whether it was written back since.
   */
  const operations = new Map<string, KitOperation>()
  let operationSeq = 0
  /**
   * 「その場で直す」 (plugin-operations.ts `run`, updates only): who and the version as for a request, then every field must be
   * automatic (`field_policy_defaults: auto`, or `ai_prior` for a person's write; never money) — else `APPROVAL_REQUIRED` — and the values are written.
   * `approvedBy`: whose press gave the OK (a demo's 「確かめて送る」); every other check stays, the type's rules too.
   */
  async function runUpdate(member: Member, actor: Actor, pluginId: string, recordId: string, operation: string, body: unknown, opts: { approvedBy?: string } = {}): Promise<Outcome<unknown>> {
    const use = own(manifest.uses?.operations, operation)
    if (!use) return refuse('not-found', 'この操作はありません', 'OPERATION_NOT_FOUND')
    // Where it may be called from (the core's run checks `via`: plugin-operation-checks.ts); a read operation is not told apart here.
    // An AI not of the consultation is a step's run here, as in `act` (the sample has no run ids of its own).
    if (!reaches(use, callOf({ ...actor, runId: actor.kind === 'ai' && !actor.consult ? 'kit-run' : null }))) return refuse('forbidden', 'この操作はここからはできません。本体の画面から行ってください', 'NOT_VIA')
    const row = rows.get(recordId)
    if (!row) return refuse('not-found', '記録が見つかりません', 'RECORD_NOT_FOUND')
    if (!use.who.some(w => holdersOf(w, row.rec, data).includes(member.userId))) return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    const b = (body ?? {}) as { expectedVersion?: unknown; fields?: Record<string, unknown> }
    const asked = b.fields ?? {}
    const def = types.get(row.rec.type)
    const auto = (f: string) => manifest.fieldPolicyDefaults[f] === 'auto' || (manifest.fieldPolicyDefaults[f] === 'ai_prior' && actor.kind !== 'ai')
    const rules = own(manifest.operations, operation)?.kind === 'update' ? writeRules?.(operation, asked as Record<string, LedgerValue>, (row.rec.fields ?? {}) as Record<string, LedgerValue>, actor.kind === 'ai') : undefined
    if (rules?.off.length) return notWritten(rules.off)
    const prior = rules?.prior ?? Object.keys(asked).filter(f => !auto(f) || def?.fields[f]?.money === true)
    if (prior.length > 0 && opts.approvedBy === undefined) return refuse('conflict', '承認が要る欄があります', 'APPROVAL_REQUIRED', { fields: prior })
    if (b.expectedVersion !== row.version) return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: row.version })
    if (def) {
      const current = row.rec.fields ?? {}
      const next = { ...current, ...asked }
      // A rule's own OK (`ok_by`) comes only from who pressed on ACB's card, never from the screen that writes (type-rules.ts `writerOk`).
      const needed = okNeededBy(def, current, next)
      const askers = askersFor(row, needed, next, false, [member.userId])
      const oks = needed.filter(o => opts.approvedBy !== undefined && !(readOkBy(o.by).notAsker && askers.has(opts.approvedBy)) && [...holdersOf(readOkBy(o.by).who, row.rec, data), ...holdersOf('admin', null, data)].includes(opts.approvedBy))
      // Whether this call may carry the field too (plugin-operations.ts): never one the mapping does not write.
      const gives = (f: string) => opts.approvedBy === undefined && own(def.fields, f) !== undefined && !writeRules?.(operation, { [f]: null }, current as Record<string, LedgerValue>, actor.kind === 'ai').off.includes(f)
      // Refused at a person's press: said to them, also for what an AI prepared.
      const unmet = brokenRules(def, current, next, gives, opts.approvedBy === undefined ? actor : { kind: 'human' }, recordId, new Set(oks.map(o => o.rule)))
      if (unmet) return unmet
    }
    const previous = Object.fromEntries(Object.keys(asked).map(f => [f, row.rec.fields?.[f] ?? null]))
    row.rec = { ...row.rec, fields: { ...row.rec.fields, ...asked as Record<string, string | number | boolean | null> } }
    row.version++
    row.updatedAt = now()
    row.touched = ++touches
    const changed = Object.entries(asked).filter(([f, v]) => previous[f] !== v).map(([field, after]) => ({ field, before: previous[field] as LedgerEntry['changes'][number]['before'], after: after as LedgerEntry['changes'][number]['after'] }))
    // The engine names a plugin operation's change `<plugin>.<operation>` (plugin-operations.ts).
    if (changed.length > 0) keep(entryOf(row, actor, member, `${pluginId}.${operation}`, changed))
    const id = `op-${String(++operationSeq).padStart(8, '0')}`
    operations.set(id, { id, recordId, operation, previous, fields: Object.keys(asked), recordVersion: row.version, undone: false, actorId: member.userId, actorKind: actor.kind === 'ai' ? 'ai' : 'person', approvedBy: opts.approvedBy ?? null, at: row.updatedAt })
    outsideWrites.push({ recordId, at: row.updatedAt, fields: { ...asked as Record<string, LedgerValue> } })
    return { ok: true, value: { operation: { id, state: 'applied', undoable: true }, record: { id: recordId, version: row.version } } }
  }
  /** ［元に戻す］ (plugin-operation-undo.ts with `last`): this record's change, reachable from the screen, while its fields did not move on. */
  type UndoCall = { recordId: string; call: { from: string; by: string }; handed: (field: string) => boolean; fields?: readonly string[] }
  /**
   * What an undo of these fields would refuse, read without writing (null: it goes back). One rule for the undo and for
   * the history's buttons (records-tools.ts `history`). No mapping, policy or approval here, so the server's refusals for
   * them never come (its own tests guard them).
   */
  function undoRefusal(operationId: string, last: UndoCall): Outcome<never> | null {
    const op = operations.get(operationId)
    // Only the chosen fields of it, each a field it wrote (else the one refusal); absent = all.
    const names = op ? (last.fields ? [...new Set(last.fields)] : Object.keys(op.previous)) : []
    if (op && (names.length === 0 || names.some(n => !(n in op.previous)))) return refuse('not-found', 'その操作はありません', 'OPERATION_RECORD_NOT_FOUND')
    const use = op ? own(manifest.uses?.operations, op.operation) : undefined
    if (!op || op.recordId !== last.recordId || !use || !reaches(use, last.call as never) || !Object.keys(op.previous).every(f => last.handed(f))) {
      return refuse('not-found', 'その操作はありません', 'OPERATION_RECORD_NOT_FOUND')
    }
    // Only what the undo writes back (plugin-operation-undo.ts `movedOn`): a later change of one of its fields, or of the
    // state when it wrote the state; another field or a state move alone is no reason.
    const fields = new Set(names)
    const movedOn = (ledger.get(op.recordId) ?? []).some(e => e.version > op.recordVersion && e.changes.some(c => fields.has(c.field) || (fields.has('state') && c.field === 'state')))
    if (movedOn) return refuse('conflict', 'このあとに変わったため、元に戻せません。今の値を見て直してください', 'CHANGED_SINCE')
    if (op.undone || op.operation === 'undo') return refuse('conflict', 'この変更はもう書き戻してあるか、書き戻しそのものです', 'NOT_UNDOABLE')
    if (!last.fields && (op.undoneFields ?? []).length > 0) return refuse('conflict', '一部の欄はもう戻してあります。残りは画面で欄ごとに戻してください', 'NOT_UNDOABLE')
    return null
  }
  /** The history's ［元に戻す］ of one change: the whole change, and each field alone, by the undo's own rule. */
  function undoableOf(operationId: string, last: Omit<UndoCall, 'fields'>): { undoable: boolean; fields: string[] } {
    const op = operations.get(operationId)
    if (!op) return { undoable: false, fields: [] }
    return { undoable: undoRefusal(operationId, last) === null, fields: Object.keys(op.previous).filter(f => undoRefusal(operationId, { ...last, fields: [f] }) === null) }
  }
  async function undoLast(member: Member, pluginId: string, operationId: string, last: UndoCall): Promise<Outcome<unknown>> {
    const refused = undoRefusal(operationId, last)
    if (refused) return refused
    const op = operations.get(operationId)!
    const names = last.fields ? [...new Set(last.fields)] : Object.keys(op.previous)
    const row = rows.get(op.recordId)!
    const previous = Object.fromEntries(Object.entries(op.previous).filter(([f]) => names.includes(f)))
    const back = Object.entries(previous).filter(([f, v]) => (row.rec.fields?.[f] ?? null) !== v).map(([field, after]) => ({ field, before: (row.rec.fields?.[field] ?? null) as LedgerEntry['changes'][number]['before'], after: after as LedgerEntry['changes'][number]['after'] }))
    row.rec = { ...row.rec, fields: { ...row.rec.fields, ...previous as Record<string, string | number | boolean | null> } }
    row.version++
    row.updatedAt = now()
    row.touched = ++touches
    // As plugin-operation-undo.ts writes it: `<plugin>.undo`, its note naming the operation taken back (UNDO_LABEL).
    if (back.length > 0) keep(entryOf(row, { kind: 'human', via: { plugin: manifest.id, version: manifest.version } }, member, `${pluginId}.undo`, back, `変更前の値を書き戻す（${operationId}）`))
    op.undoneFields = [...new Set([...(op.undoneFields ?? []), ...names])]
    op.undone = Object.keys(op.previous).every(f => op.undoneFields!.includes(f))
    // Written back outside too (plugin-operation-undo.ts): the outside service shows the values before again.
    outsideWrites.push({ recordId: op.recordId, at: row.updatedAt, fields: { ...previous as Record<string, LedgerValue> } })
    const id = `op-${String(++operationSeq).padStart(8, '0')}`
    operations.set(id, { id, recordId: op.recordId, operation: 'undo', previous: {}, fields: names, recordVersion: row.version, undone: true, actorId: member.userId, actorKind: 'person', approvedBy: null, at: row.updatedAt })
    return { ok: true, value: { operation: { id, state: 'applied', undoable: false }, record: { id: op.recordId, version: row.version } } }
  }
  function mayCreate(who: string[], member: Member, actor: Actor): boolean {
    if (actor.kind === 'ai' && !who.includes('ai')) return false
    const people = who.filter(w => w !== 'ai')
    if (people.length === 0) return actor.kind === 'ai'
    return people.some(w => holdersOf(w, null, data).includes(member.userId))
  }
  /**
   * A record made by a screen's declared create, as the engine's create (record-engine/create.ts) checks what the sample
   * can know: a server type, a title by the engine's rule, server fields that are not money with values of their kind,
   * the first state, links to records that exist; an id already there is `ID_TAKEN`. Places and audiences: none here.
   */
  function create(member: Member, _actor: Actor, body: unknown, chosen: { id: string }): Outcome<{ record: RecordSummary }> {
    const b = (body ?? {}) as Record<string, unknown>
    const def = typeof b.type === 'string' ? types.get(b.type) : undefined
    if (!def) return bad('Unknown type', 'TYPE_UNKNOWN')
    if (def.storage === 'file') return bad('Records of this type are files: create the file', 'FILE_RECORD')
    const titled = normalizeRecordTitle(b.title)
    if ('error' in titled) return bad(titled.error)
    if (rows.has(chosen.id)) return bad('This record was already made', 'ID_TAKEN')
    // `create_who` (type-create.ts), as the engine's `mayAct` on a record not made yet: the AI only when `ai` is listed.
    if (def.createWho && !mayCreate(def.createWho, member, _actor)) {
      return refuse('forbidden', _actor.kind === 'ai' ? CREATE_NOT_ALLOWED.ai : CREATE_NOT_ALLOWED.person, CREATE_NOT_ALLOWED.code)
    }
    const fields: Record<string, string | number | boolean | null> = {}
    for (const [name, value] of Object.entries((b.fields ?? {}) as Record<string, unknown>)) {
      const f = own(def.fields, name)
      if (!f || f.source !== 'server') return bad(`${name} is not a server field of ${def.name}`)
      if (f.money) return bad(`「${f.label}」はお金の欄です。承認のお願いを通してだけ書けます`, 'MONEY_NEEDS_APPROVAL')
      if (f.onCreate) { const no = notOnCreate(f); return bad(no.error, no.code) }
      const v = checkValue(f, value, isMember)
      if (v !== null && typeof v === 'object') return bad(`${name}: ${v.error}`, 'BAD_VALUE')
      fields[name] = v
    }
    // What the engine fills when nobody is named (create.ts): a まとまり's 責任者, who asks and whose turn it is.
    if (implementsInterface(def, 'bundle') && def.fields.owner?.kind === 'person' && def.fields.owner.source === 'server') fields.owner ??= member.userId
    if (implementsInterface(def, 'work')) { fields.requested_by ??= member.userId; fields.next_actor ??= fields.assignee ?? null }
    const state = typeof b.state === 'string' ? b.state : def.initial
    if (state !== def.initial && !(def.createStates ?? []).includes(state ?? '')) return bad(`state: ${[def.initial, ...(def.createStates ?? [])].filter(Boolean).join(' / ')}`, 'BAD_STATE')
    const links: Record<string, string | string[]> = {}
    for (const [name, v] of Object.entries((b.links ?? {}) as Record<string, unknown>)) {
      if (!own(def.links, name)) return bad(`${name} is not a link of ${def.name}`)
      const all = Array.isArray(v) ? v : [v]
      if (all.length > 50) return bad('At most 50 targets per link')
      if (!all.every(x => typeof x === 'string')) return bad(`${name}: a record id`)
      const ids = all as string[]
      if (!ids.every(id => rows.has(id))) return bad('つなぐ先の記録が見つかりません', 'LINK_TARGET_NOT_FOUND')
      links[name] = Array.isArray(v) ? ids : ids[0]
    }
    const unmet = brokenRules(def, null, fields, f => def.fields[f]?.source === 'server' && !def.fields[f].money && !def.fields[f].onCreate && f !== SLOT_FIELDS.apartBy, _actor, null)
    if (unmet) return unmet
    const row: Row = { rec: { id: chosen.id, type: def.name, title: titled.title, state: state ?? '', fields, links }, version: 1, updatedAt: now(), touched: ++touches, entered: { at: now(), version: 1 } }
    rows.set(chosen.id, row)
    keep(entryOf(row, _actor, member, 'create', [
      ...(row.rec.state ? [{ field: 'state', before: null, after: row.rec.state }] : []),
      ...Object.entries(fields).filter(([, v]) => v !== null).map(([field, after]) => ({ field, before: null, after })),
    ], '', ''))
    return { ok: true, value: { record: summary(row) } }
  }
  const notices = new Map<string, KitTold>()
  /** One look of the server's clock (services/type-waits.ts) at `at`, by the same rule (shared/core/type-waits.ts); everyone in the sample reads everything. */
  const begun = new Map<string, KitBegun>()
  /**
   * The steps that start once all that belongs to a record is over (`when: { all_settled }`), as the server starts them
   * (services/plugins/step-settled.ts, compared in tests/settled-steps.test.ts): once each time the record came to wait. No AI runs here.
   */
  function lookAtSettled(): KitBegun[] {
    for (const [step, s] of Object.entries(manifest.steps)) {
      if (!isSettledStep(s)) continue
      const { of, by, about, state } = s.when
      for (const row of rows.values()) {
        const userId = row.rec.fields?.assignee
        if (row.rec.type !== about || row.rec.state !== state || typeof userId !== 'string' || !isMember(userId)) continue
        const own = [...rows.values()].filter(c => c.rec.type === of && c.rec.fields?.[by] === row.rec.id)
        const key = `${step}\n${row.rec.id}\n${row.entered.version}`
        if (begun.has(key) || own.length === 0 || own.some(c => !types.get(of)?.final.includes(c.rec.state))) continue
        // Done by a person already: the AI writes nothing over it.
        if (doneByHand(ledger.get(row.rec.id) ?? [], row.entered.version, s.actions ?? [])) continue
        begun.set(key, { at: sampleLocal(now()), step, label: s.label || step, recordId: row.rec.id, title: row.rec.title, userId, name: nameOf(data, userId), count: own.length })
      }
    }
    return [...begun.values()]
  }
  /** What a step `when: { mail_reply }` waits for: a record of its type that is not over and has its person. The mail itself is not in a sample. */
  const answerable = (): Array<KitAnswerable & { userId: string }> => Object.entries(manifest.steps).flatMap(([step, s]) => (isReplyStep(s) ? [...rows.values()].flatMap(({ rec }) => {
    const userId = rec.fields?.assignee
    return rec.type === s.when.about && !types.get(rec.type)?.final.includes(rec.state) && typeof userId === 'string' && isMember(userId)
      ? [{ step, label: s.label || step, recordId: rec.id, title: rec.title, name: nameOf(data, userId), userId }] : []
  }) : []))
  /** An answer to the mail about a record came: its step begins (services/plugins/step-reply.ts). No AI runs here. */
  function answerCame(step: string, recordId: string): boolean {
    const a = answerable().find(x => x.step === step && x.recordId === recordId)
    if (a) begun.set(`${step}\n${recordId}\n${begun.size}`, { ...a, at: sampleLocal(now()) })
    return a !== undefined
  }
  function lookAtWaits(at: string): void {
    if (!inWorkingHours(at)) return
    const tellings = waitTellings(at.slice(0, 10))
    const own = [...rows.values()].flatMap(row => Object.entries(types.get(row.rec.type)?.waits ?? {}).flatMap(([wait, w]) => {
      const fields = row.rec.fields ?? {}
      const from = waitStands(w, { state: row.rec.state, entered: sampleLocal(row.entered.at), values: fields }, at)
      if (!from) return []
      const people = [...new Set(w.notify.map(f => fields[f]).filter((u): u is string => typeof u === 'string' && isMember(u)))]
      return tellings.told({ round: { recordId: row.rec.id, enteredVersion: row.entered.version, wait, due: from.due }, type: row.rec.type, every: w.every !== undefined, before: null }, people)
    }))
    for (const t of [...own, ...tellings.together()]) {
      const key = `${t.userId}\n${t.key}`
      if (notices.has(key)) continue
      const { rec, entered } = rows.get(t.recordId)!
      const def = types.get(rec.type)
      const of = waitOfNotice(t.key, def, rec.state, rec.fields ?? {})
      const [y, m, d, time] = sampleLocal(entered.at).split(/[-T]/)
      notices.set(key, {
        at, userId: t.userId, name: nameOf(data, t.userId), recordId: t.recordId, count: t.count,
        text: t.count > 1 ? waitsOfDayText(rec.title, t.count) : waitText(rec.title, def, of?.wait ?? null, { state: rec.state, standing: true, due: of?.due ?? null, since: y && `${Number(m)}月${Number(d)}日 ${time}` }),
      })
    }
  }
  /**
   * The practice company's time goes on to `to` (`YYYY-MM-DDTHH:MM`, never back), the clock looking at the waits each hour
   * of the business days on the way. Only the waits: nothing else of the company happens by itself.
   */
  function advanceTo(to: string): string | null {
    const from = sampleLocal(now())
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(to) || sampleLocal(sampleNow(to)) !== to) return `「${to}」という日時はありません`
    if (to <= from) return `いまは ${from.replace('T', ' ')} です。時間は先にだけ進められます`
    if (to.slice(0, 10) > addDays(from.slice(0, 10), ADVANCE_DAYS_MAX)) return `一度に進められるのは ${ADVANCE_DAYS_MAX} 日までです`
    lookAtWaits(from)
    for (let day = from.slice(0, 10); day <= to.slice(0, 10); day = addDays(day, 1)) {
      for (let h = 9; h < 18; h++) { const at = `${day}T${String(h).padStart(2, '0')}:00`; if (at > from && at < to) lookAtWaits(at) }
    }
    advanced = to
    lookAtWaits(to)
    return null
  }
  const okRequests = new Map<string, OkRequest>()
  /** Every request of both kinds in the order asked (the sample's clock may stand still). */
  const askedInOrder: string[] = []
  const OK_BODY_KEYS = new Set(['expectedVersion', 'args', 'note'])
  /** `records.request_ok`: an OK asked for an action (approvals.ts `requestAction`); asking the same again answers the first. */
  async function requestOk(member: Member, actor: Actor, recordId: string, action: string, input: Record<string, unknown>): Promise<Outcome<{ outcome: 'approval-requested'; approval: { id: string }; existing: boolean }>> {
    // Only what the request can fix: no links, files, decision or OK statement of its own.
    if (Object.keys(input).some(k => !OK_BODY_KEYS.has(k))) return refuse('bad-request', 'OK のお願いには、値の変更だけを書けます', 'OK_REQUEST_PLAIN')
    const plan = await act(member, actor, recordId, action, input, { plan: true })
    if (!plan.ok) return plan
    const { oks } = plan.value as ActPlan
    if (oks.length === 0) return refuse('conflict', 'この変更に OK は要りません。そのまま変えられます。', 'OK_NOT_NEEDED')
    const row = rows.get(recordId)!
    const same = [...okRequests.values()].find(x => x.state === 'pending' && x.recordId === recordId && x.version === row.version && x.action === action && x.requestedBy === member.userId && JSON.stringify(x.input) === JSON.stringify(input))
    if (same) return { ok: true, value: { outcome: 'approval-requested', approval: { id: same.id }, existing: true } }
    const by = okApprover(oks.map(o => o.by))
    const args = isPlain(input.args) ? input.args : {}
    const to = own(types.get(row.rec.type)?.actions ?? {}, action)?.to ?? null
    const askers = askersFor(row, oks, args, to !== null && to !== row.rec.state, [member.userId])
    if (askedFor(by, member.userId, askers) === null) return refuse('conflict', nobodyElseText(okByLabel(by, role => own(manifest.roles, role)?.label ?? null)), 'NO_APPROVER')
    const id = `okr-k${String(okRequests.size + 1).padStart(6, '0')}`
    askedInOrder.push(id)
    okRequests.set(id, { id, recordId, version: row.version, action, input, rules: oks.map(o => o.rule), by, askers, outcome: null, askedAt: now(),
      changes: Object.entries(args).filter(([f, v]) => own(types.get(row.rec.type)?.fields ?? {}, f) && v !== (row.rec.fields?.[f] ?? null)).map(([field, after]) => ({ field, after: after as LedgerValue })),
      requestedBy: member.userId, actor, state: 'pending' })
    return { ok: true, value: { outcome: 'approval-requested', approval: { id }, existing: false } }
  }
  /** `records.ok_status`: the state of a request the caller made. */
  function okStatus(member: Member, approvalId: string): Outcome<{ state: OkRequest['state'] }> {
    const r = okRequests.get(approvalId)
    return r && r.requestedBy === member.userId ? { ok: true, value: { state: r.state } } : refuse('not-found', 'Approval not found', 'APPROVAL_NOT_FOUND')
  }
  /**
   * The one the rule names (`by`; absent: the first who may) presses OK on ACB's card (the kit has no card: a test or the
   * preview approves). The record
   * changed since the request → stale, nothing written; else the action runs once as the requester, with the OK.
   */
  async function approveOk(approvalId: string, by?: string, note: string | null = null): Promise<Outcome<unknown>> {
    const r = okRequests.get(approvalId)
    if (!r || r.state !== 'pending') return refuse('conflict', 'このお願いは、もう待っていません', 'NOT_PENDING')
    const givers = okGivers(r.by, r.requestedBy, r.askers)
    const presser = by ?? givers[0] ?? askedFor(r.by, r.requestedBy, r.askers)
    if (presser === null || !mayGiveOk(r.by, r.requestedBy, presser, r.askers)) {
      return refuse('forbidden', presser !== null && r.askers.has(presser) ? ownOkText(givers.flatMap(id => data.people.find(p => p.id === id)?.name ?? [])) : 'この承認のお願いを承認できるのは、決められた人だけです', 'NOT_APPROVER')
    }
    const row = rows.get(r.recordId)
    const requester = memberOf(r.requestedBy)
    const outcome = { by: presser, at: now(), note }
    if (!row || row.version !== r.version || !requester) { Object.assign(r, { state: 'stale', outcome }); return refuse('conflict', 'お願いの後で記録が変わったので、何も書きませんでした', 'APPROVAL_STALE') }
    const done = await act(requester, r.actor, r.recordId, r.action, r.input, { okGiven: new Set(r.rules) })
    if (done.ok) Object.assign(r, { state: 'approved', outcome })
    return done
  }

  const card = (a: ApprovalRequest) => ({ id: a.id, state: a.state, operation: a.operation, recordId: a.recordId, requestedBy: a.requestedBy, input: a.input })
  async function approvalCard(_member: Member, approvalId: string): Promise<Outcome<{ approval: unknown }>> {
    const a = approvals.get(approvalId)
    return a ? { ok: true, value: { approval: card(a) } } : refuse('not-found', 'Approval not found', 'APPROVAL_NOT_FOUND')
  }

  return {
    manifest, types, data, memberOf, query, get, act, requestApproval, approvalCard, create, runUpdate, undoLast, undoableOf, requestOk, okStatus, approveOk,
    advanceTo,
    /** The practice company's time now, `YYYY-MM-DDTHH:MM`, and nine in the morning of its next business day. */
    time: () => { const at = sampleLocal(now()); return { now: at, nextMorning: `${addBusinessDays(at.slice(0, 10), 1)}T09:00` } },
    /** The notices of the types' `waits` so far, oldest first. */
    told: (): KitTold[] => { lookAtWaits(sampleLocal(now())); return [...notices.values()] },
    /** The steps begun because all that belongs to a record is over, oldest first. */
    begun: lookAtSettled,
    answerable: (): KitAnswerable[] => answerable().map(({ userId: _, ...a }) => a),
    answerCame,
    /** A record's 経緯 written here, oldest first (the engine's ledger; the sample's own past is not in it). */
    ledgerOf: (recordId: string): readonly LedgerEntry[] => ledger.get(recordId) ?? [],
    /** The plugin's writes on a record, newest first (plugin-operations.ts `operationsOn`). */
    operationsOn: (recordId: string): readonly KitOperation[] => [...operations.values()].filter(o => o.recordId === recordId).reverse(),
    okRequests: () => [...okRequests.values()],
    /** The writes to the outside service of one record (the demo's 「外のサービスでの見え方」 marks only these). */
    outsideWritesOf: (recordId: string) => outsideWrites.filter(w => w.recordId === recordId).map(w => ({ ...w, fields: { ...w.fields } })),
    /** The id of the record a screen's create makes for this request key (one per key, never one already taken). */
    madeFor: (key: string, type: string): string => {
      const known = madeIds.get(key)
      if (known) return known
      const reserved = new Set(madeIds.values())
      let n = madeIds.size + 1
      while (rows.has(`${type}-k${String(n).padStart(6, '0')}`) || reserved.has(`${type}-k${String(n).padStart(6, '0')}`)) n++
      const id = `${type}-k${String(n).padStart(6, '0')}`
      madeIds.set(key, id)
      return id
    },
    /** Every record of a query (records.ts `queryAll`): the sample is read whole. */
    all: (member: Member, body: unknown): Outcome<{ records: RecordSummary[]; complete: boolean }> => {
      const r = query(member, body, true)
      return r.ok ? { ok: true, value: { records: r.value.records, complete: true } } : r
    },
    typeOf: (_member: Member, type: string): TypeDefinition | null => types.get(type) ?? null,
    /**
     * Which records of `type` the member reads changed after write number `afterSeq` (the order writes were made in:
     * the server's ledger delivery numbers), oldest change first (records.ts `changesAfter`).
     */
    changesAfter: (member: Member, type: string, afterSeq: number | null, want: number): Outcome<{ records: RecordSummary[]; cursor: number; more: boolean }> => {
      if (afterSeq === null) return { ok: true, value: { records: [], cursor: touches, more: false } }
      const r = query(member, { type }, true)
      if (!r.ok) return r
      const order = new Map([...rows.values()].map(x => [x.rec.id, x.touched]))
      const after = r.value.records.filter(x => (order.get(x.id) ?? 0) > afterSeq).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      const page = after.slice(0, want)
      const last = page.at(-1)
      return { ok: true, value: { records: page, cursor: last ? order.get(last.id) ?? touches : touches, more: after.length > want } }
    },
    /** The sample's people's names among `ids` (people-names.ts: members only). */
    names: (_member: Member, ids: string[]): Record<string, string> =>
      Object.fromEntries(ids.flatMap(id => { const p = data.people.find(x => x.id === id); return p ? [[id, p.name]] : [] })),
    holdsRole: (_companyId: string, _pluginId: string, role: string, userId: string): boolean => (data.roles?.[role] ?? []).includes(userId),
    approvals: () => [...approvals.values()],
    /**
     * The requests of these operations about one record, newest first (services/approvals.ts `onRecord`). The practice
     * company keeps no mapping: a request waits for the department managers (the core's rule when nothing names one).
     */
    approvalsOn: (member: Member, _pluginId: string, operations: readonly string[], recordId: string) => [...[...approvals.values()]
      .filter(a => a.recordId === recordId && operations.includes(a.operation))
      .map(a => ({
        id: a.id, operation: a.operation, state: a.state, askedAt: a.requestedAt, requestedBy: a.requestedBy,
        asked: Object.entries(isPlain(a.input.fields) ? a.input.fields : {}).map(([field, after]) => ({ field, after: after as string | number | boolean | null })),
        waitingFor: a.state !== 'pending' ? [] : a.approver === null ? holdersOf('dept_manager', null, data).filter(id => id !== a.requestedBy).sort() : okGivers(a.approver, a.requestedBy),
        mayGive: a.approver !== null && mayGiveOk(a.approver, a.requestedBy, member.userId),
        outdated: undefined as true | undefined,
        outcome: a.outcome,
      })),
    // The OKs asked from the screen for the record's own actions (approvals.ts `onRecord`).
    ...[...okRequests.values()].filter(a => a.recordId === recordId).map(a => ({
      id: a.id, operation: a.action, state: a.state, askedAt: a.askedAt, requestedBy: a.requestedBy, asked: a.changes,
      waitingFor: a.state === 'pending' ? okGivers(a.by, a.requestedBy, a.askers) : [],
      outdated: a.state === 'pending' && rows.get(recordId)?.version !== a.version ? true as const : undefined,
      // Only who may read the line, asker or not (approval-access.ts `standingByRule`): `other:` takes the OK away, not the reading.
      mayGive: mayGiveOk(a.by, a.requestedBy, member.userId), outcome: a.outcome,
    }))]
      // Only to the request's people, as the core's card (approval-access.ts `involvedIn`): who asked, who may approve, an owner / admin.
      .filter(a => a.requestedBy === member.userId || a.mayGive || a.waitingFor.includes(member.userId) || member.role === 'owner' || member.role === 'admin')
      .map(({ mayGive: _mayGive, ...a }) => a)
      .sort((x, y) => askedInOrder.indexOf(y.id) - askedInOrder.indexOf(x.id)),
    /** Every change asked for from a screen, oldest first (the demo's approval cards). */
    approvalRequests: (): readonly ApprovalRequest[] => [...approvals.values()],
    mayGiveOk, askedFor, okGivers, approveRequest,
    record: (id: string) => rows.get(id)?.rec ?? null,
    setting: (name: string) => settingValue(data, manifest, name),
  }
}

export type World = ReturnType<typeof createWorld>
