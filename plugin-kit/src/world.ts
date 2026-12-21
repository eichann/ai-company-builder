/**
 * The sample company in memory: what the fake bridge's gate reads and writes. It answers in the server's
 * shapes (RecordQueryResult, RecordDetail, the engine's refusals with their codes) so a screen written
 * against it meets the same answers on staging. It is a small stand-in for the record engine, not a copy:
 * it follows the engine's order of checks for an action (missing → no such action → `via` → version → state
 * → who (with `who_unless`) → note → arguments and their values → version; a correction that changes nothing
 * writes nothing) and stops there — no acceptance, delegates, audiences, notices, record links or decisions sent
 * with an action (accepted, not checked), no ledger provenance. What it cannot know (who really holds a role in a
 * company, `link:` who-entries) it answers on the safe side; staging is where a plugin meets the real engine.
 * tests/world.test.ts holds it to the engine's answers on the cases the bridge contract test cannot see.
 */
import {
  actionWho, isCorrection, normalizeRecordTitle, roleOfWho, callOf, reaches,
  type ActionDef, type PluginManifest, type RecordDetail, type RecordLinkView, type RecordQueryResult, type RecordSummary, type TypeDefinition,
} from './contract'
import { settingValue, type SampleData, type SampleRecord } from './sample-data'

export interface Member { companyId: string; userId: string; role: string }
export type Refusal = { ok: false; kind: 'bad-request' | 'forbidden' | 'not-found' | 'conflict'; body: { error: string; code?: string } & Record<string, unknown> }
export type Outcome<T> = { ok: true; value: T } | Refusal
/** `consult`: the AI answering in ACB's chat (the core's own place, `via: screen`), not a step's run. */
export interface Actor { kind: 'human' | 'ai'; via?: { plugin: string; version: string }; consult?: true }

const refuse = (kind: Refusal['kind'], error: string, code?: string, extra: Record<string, unknown> = {}): Refusal =>
  ({ ok: false, kind, body: { error, ...(code ? { code } : {}), ...extra } })
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

interface Row { rec: SampleRecord; version: number; updatedAt: string }

export interface ApprovalRequest { id: string; operation: string; recordId: string | null; input: Record<string, unknown>; requestedBy: string; requestedAt: string; state: 'pending' | 'approved' | 'sent_back' }
/** What an action wrote, for whoever keeps the sample's history (demo/assumed-ops.ts). `by`: a person, or `ai`. */
export interface WorldEntry { by: string; at: string; changes: Array<{ field: string; before: unknown; after: unknown }> }

/** An argument's value as the engine accepts it (record-engine/values.ts `checkValue`, the kinds a plugin's action uses), else null. */
function argValue(kind: string, v: unknown, options: string[] | undefined): string | number | boolean | null {
  switch (kind) {
    case 'text': return typeof v === 'string' && v.length <= 500 ? v.normalize('NFC') : null
    case 'long_text': return typeof v === 'string' && v.length <= 20_000 ? v.normalize('NFC') : null
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? v : null
    case 'boolean': return typeof v === 'boolean' ? v : null
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(v) ? v : null
    case 'datetime': return typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null
    case 'choice': return typeof v === 'string' && (options ?? []).includes(v) ? v : null
    default: return typeof v === 'string' && v.length <= 200 ? v : null
  }
}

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

export function createWorld(input: { manifest: PluginManifest; types: Map<string, TypeDefinition>; data: SampleData; now?: () => string }) {
  const { manifest, types, data } = input
  const now = input.now ?? (() => '2026-12-17T09:00:00.000Z')
  const rows = new Map<string, Row>(data.records.map(r => [r.id, { rec: structuredClone(r), version: 0, updatedAt: now() }]))
  const approvals = new Map<string, ApprovalRequest>()
  /** A screen's create's request key → the record it makes (the server derives the id from the key). */
  const madeIds = new Map<string, string>()
  let approvalSeq = 0
  const entryListeners: Array<(recordId: string, entry: WorldEntry) => void> = []

  const memberOf = (userId: string): Member | null => {
    const p = data.people.find(x => x.id === userId)
    return p ? { companyId: SAMPLE_COMPANY, userId: p.id, role: p.role } : null
  }
  const summary = (row: Row): RecordSummary => {
    const t = types.get(row.rec.type)
    const fields: RecordSummary['fields'] = {}
    for (const [k, def] of Object.entries(t?.fields ?? {})) if (def.source === 'server') fields[k] = (row.rec.fields?.[k] ?? null) as RecordSummary['fields'][string]
    return { id: row.rec.id, type: row.rec.type, typeVersion: t?.version ?? null, title: row.rec.title, summary: '', path: null, state: row.rec.state, fields, version: row.version, updatedAt: row.updatedAt }
  }
  const linkIds = (rec: SampleRecord, name: string): string[] => {
    const v = rec.links?.[name]
    return v === undefined ? [] : Array.isArray(v) ? v : [v]
  }

  /** A query as the server's (records.ts); `whole`: every match, not a page (`queryAll`, for counts and sums). */
  function query(_member: Member, body: unknown, whole = false): Outcome<RecordQueryResult> {
    const q = (body ?? {}) as Record<string, unknown>
    let list = [...rows.values()]
    if (typeof q.type === 'string') {
      if (!types.has(q.type)) return refuse('bad-request', `Unknown type ${q.type}`)
      list = list.filter(r => r.rec.type === q.type)
    }
    // The query service's refusals (server/src/services/records.ts): unknown states, non-server fields, ordering on
    // a field that is not a date, date-and-time or number.
    const def = typeof q.type === 'string' ? types.get(q.type) : undefined
    if (def) {
      const states = q.state === undefined ? [] : Array.isArray(q.state) ? q.state : [q.state]
      if (!states.every(s => def.states.includes(s as string))) return refuse('bad-request', `Unknown state of ${q.type as string}`)
      for (const f of Object.keys((q.fields ?? {}) as object)) {
        if (def.fields[f]?.source !== 'server') return refuse('bad-request', `Field ${f} is not a server field of ${q.type as string}`)
      }
      const ordered = [
        ...Object.entries((q.fields ?? {}) as Record<string, unknown>).filter(([, w]) => w !== null && typeof w === 'object' && !Array.isArray(w) && !('in' in w)).map(([f]) => f),
        ...(q.sort && typeof q.sort === 'object' ? [(q.sort as { field?: string }).field ?? ''] : []),
      ]
      if (ordered.some(f => def.fields[f]?.source !== 'server' || !['date', 'datetime', 'number'].includes(def.fields[f].kind))) {
        return refuse('bad-request', `${ordered.join(', ')} must be date, date-and-time or number fields of ${q.type as string}`)
      }
    }
    if (q.state !== undefined) {
      const states = Array.isArray(q.state) ? q.state : [q.state]
      list = list.filter(r => states.includes(r.rec.state))
    }
    if (q.fields && typeof q.fields === 'object') {
      for (const [f, want] of Object.entries(q.fields as Record<string, unknown>)) {
        list = list.filter(r => {
          const v = r.rec.fields?.[f] ?? null
          if (want && typeof want === 'object' && !Array.isArray(want)) {
            const w = want as { in?: unknown[]; gte?: string | number; lt?: string | number }
            if (w.in) return w.in.includes(v)
            if (v === null) return false
            return (w.gte === undefined || v >= w.gte) && (w.lt === undefined || v < w.lt)
          }
          return v === want
        })
      }
    }
    if (q.link && typeof q.link === 'object') {
      const l = q.link as { name?: string; id?: string }
      list = list.filter(r => typeof l.name === 'string' && typeof l.id === 'string' && linkIds(r.rec, l.name).includes(l.id))
    }
    if (q.linkedTo && typeof q.linkedTo === 'object') {
      // Both directions, one or two hops, the start itself left out (records.ts `linkedTo`).
      const { id, hops } = q.linkedTo as { id?: string; hops?: number }
      if (typeof id !== 'string' || !rows.has(id)) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
      const neighbours = (of: string) => [...Object.values(rows.get(of)?.rec.links ?? {}).flat(), ...linkIdsTo(of)]
      const reached = new Set(neighbours(id))
      if (hops === 2) for (const n of [...reached]) for (const m of neighbours(n)) reached.add(m)
      reached.delete(id)
      list = list.filter(r => reached.has(r.rec.id))
    }
    if (typeof q.text === 'string' && q.text !== '') list = list.filter(r => r.rec.title.includes(q.text as string))
    if (q.sort && typeof q.sort === 'object') {
      const s = q.sort as { field?: string; order?: 'asc' | 'desc' }
      const sign = s.order === 'desc' ? -1 : 1
      list.sort((a, b) => {
        const x = a.rec.fields?.[s.field ?? ''] ?? null
        const y = b.rec.fields?.[s.field ?? ''] ?? null
        if (x === y) return 0
        if (x === null) return 1
        if (y === null) return -1
        return (x < y ? -1 : 1) * sign
      })
    }
    const total = list.length
    if (whole) return { ok: true, value: { total, records: list.map(summary) } }
    if (q.countOnly === true) return { ok: true, value: { total, records: [] } }
    const offset = typeof q.offset === 'number' ? q.offset : 0
    const limit = typeof q.limit === 'number' ? Math.min(q.limit, 200) : 50
    return { ok: true, value: { total, records: list.slice(offset, offset + limit).map(summary) } }
  }
  const linkIdsTo = (id: string): string[] => [...rows.values()].filter(r => Object.values(r.rec.links ?? {}).flat().includes(id)).map(r => r.rec.id)

  function get(_member: Member, recordId: string): Outcome<RecordDetail> {
    const row = rows.get(recordId)
    if (!row) return refuse('not-found', 'Record not found', 'RECORD_NOT_FOUND')
    const links: RecordLinkView[] = []
    for (const [name, v] of Object.entries(row.rec.links ?? {})) {
      for (const id of Array.isArray(v) ? v : [v]) { const r = rows.get(id); if (r) links.push({ name, direction: 'out', record: summary(r) }) }
    }
    for (const other of rows.values()) {
      for (const [name, v] of Object.entries(other.rec.links ?? {})) {
        if ((Array.isArray(v) ? v : [v]).includes(recordId)) links.push({ name, direction: 'in', record: summary(other) })
      }
    }
    return { ok: true, value: { record: summary(row), links } }
  }

  /** The engine's order of checks for an action (server/src/services/record-engine/act.ts `prepare`), on the sample. */
  async function act(member: Member, actor: Actor, recordId: string, actionName: string, body: unknown): Promise<Outcome<unknown>> {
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
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return refuse('bad-request', 'The body must be an object')
    if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return refuse('bad-request', 'expectedVersion: the version you saw', 'VERSION_REQUIRED')
    const note = b.note === undefined ? '' : b.note
    if (typeof note !== 'string') return refuse('bad-request', 'note: text')
    if (action.from && !action.from.includes(row.rec.state)) return refuse('conflict', 'いまの状態ではこの操作はできません', 'ACTION_NOT_ALLOWED_IN_STATE', { state: row.rec.state })
    const allowed = actionWho(action, row.rec.fields ?? {}).some(w => holdersOf(w, row.rec, data).includes(member.userId) || (w === 'ai' && actor.kind === 'ai'))
    if (!allowed) return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    if (action.note === 'required' && note.trim() === '') return refuse('bad-request', 'この操作にはひとことのメモが要ります', 'NOTE_REQUIRED')
    const rawArgs = (b.args ?? {}) as Record<string, unknown>
    for (const k of Object.keys(rawArgs)) if (!(k in action.args)) return refuse('bad-request', `Unknown argument ${k}`)
    const args: Record<string, string | number | boolean> = {}
    for (const [name, kind] of Object.entries(action.args)) {
      if (rawArgs[name] === undefined || rawArgs[name] === null) return refuse('bad-request', `${name} is required`, 'ARG_REQUIRED')
      const v = argValue(kind, rawArgs[name], def.fields[name]?.options)
      if (v === null) return refuse('bad-request', `${name}: a ${kind} value${kind === 'choice' ? ` (${(def.fields[name]?.options ?? []).join(' / ')})` : ''}`, 'BAD_VALUE')
      args[name] = v
    }
    if (b.expectedVersion !== row.version) return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: row.version })
    const changes: Array<{ field: string; before: unknown; after: unknown }> = []
    const fields = { ...(row.rec.fields ?? {}) }
    for (const [name, v] of Object.entries(args)) {
      if ((fields[name] ?? null) !== v) changes.push({ field: name, before: fields[name] ?? null, after: v })
      fields[name] = v
    }
    // A correction that changes nothing: no entry, no new version (act.ts).
    if (isCorrection(action) && changes.length === 0) return { ok: true, value: { record: summary(row), entry: null } }
    const fromState = row.rec.state
    if (action.to) row.rec.state = action.to
    row.rec.fields = fields
    row.version++
    row.updatedAt = now()
    const entry = { version: row.version, action: actionName, actor: member.userId, at: row.updatedAt, fromState, toState: row.rec.state, note: note || null, changes }
    for (const l of entryListeners) l(recordId, { by: actor.kind === 'ai' ? 'ai' : member.userId, at: row.updatedAt, changes })
    return { ok: true, value: { record: summary(row), entry } }
  }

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
    // One pending request per operation, record and input: asking again answers the first (approvals.ts).
    const same = [...approvals.values()].find(x => x.operation === operation && x.recordId === recordId && JSON.stringify(x.input) === JSON.stringify(input) && x.state !== 'sent_back')
    if (same) return { ok: true, value: { outcome: 'approval-requested', approval: card(same), existing: true } }
    const id = `approval-${String(++approvalSeq).padStart(6, '0')}`
    const a: ApprovalRequest = { id, operation, recordId, input, requestedBy: member.userId, requestedAt: now(), state: 'pending' }
    approvals.set(id, a)
    // Nothing of the record changed, yet what stands on it did.
    if (recordId) for (const l of entryListeners) l(recordId, { by: member.userId, at: a.requestedAt, changes: [] })
    return { ok: true, value: { outcome: 'approval-requested', approval: card(a), existing: false } }
  }
  /**
   * A record made by a screen's declared create, as the engine's create (record-engine/create.ts) checks what the sample
   * can know: a server type, a title by the engine's rule, server fields that are not money with values of their kind,
   * the first state, links to records that exist; an id already there is `ID_TAKEN`. Places and audiences: none here.
   */
  function create(_member: Member, _actor: Actor, body: unknown, chosen: { id: string }): Outcome<{ record: RecordSummary }> {
    const b = (body ?? {}) as Record<string, unknown>
    const def = typeof b.type === 'string' ? types.get(b.type) : undefined
    if (!def) return refuse('bad-request', 'Unknown type', 'TYPE_UNKNOWN')
    if (def.storage === 'file') return refuse('bad-request', 'Records of this type are files: create the file', 'FILE_RECORD')
    const titled = normalizeRecordTitle(b.title)
    if ('error' in titled) return refuse('bad-request', titled.error)
    if (rows.has(chosen.id)) return refuse('bad-request', 'This record was already made', 'ID_TAKEN')
    const isPerson = (v: unknown) => typeof v === 'string' && data.people.some(p => p.id === v)
    const fields: Record<string, string | number | boolean | null> = {}
    for (const [name, value] of Object.entries((b.fields ?? {}) as Record<string, unknown>)) {
      const f = own(def.fields, name)
      if (!f || f.source !== 'server') return refuse('bad-request', `${name} is not a server field of ${def.name}`)
      if (f.money) return refuse('bad-request', `「${f.label}」はお金の欄です。承認のお願いを通してだけ書けます`, 'MONEY_NEEDS_APPROVAL')
      const tags = f.kind === 'tags' && Array.isArray(value) && value.length <= 20 && value.every(t => typeof t === 'string' && t.length >= 1 && t.length <= 40)
        ? JSON.stringify(value) : null
      const v = value === null ? null : f.kind === 'person' ? (isPerson(value) ? value as string : null) : f.kind === 'tags' ? tags : argValue(f.kind, value, f.options)
      if (value !== null && v === null) return refuse('bad-request', `${name}: a ${f.kind} value`, 'BAD_VALUE')
      fields[name] = v
    }
    const state = typeof b.state === 'string' ? b.state : def.initial
    if (state !== def.initial && !(def.createStates ?? []).includes(state ?? '')) return refuse('bad-request', 'state', 'BAD_STATE')
    const links: Record<string, string | string[]> = {}
    for (const [name, v] of Object.entries((b.links ?? {}) as Record<string, unknown>)) {
      if (!own(def.links, name)) return refuse('bad-request', `${name} is not a link of ${def.name}`)
      const all = Array.isArray(v) ? v : [v]
      if (!all.every(x => typeof x === 'string')) return refuse('bad-request', `${name}: a record id`)
      const ids = all as string[]
      if (!ids.every(id => rows.has(id))) return refuse('bad-request', 'つなぐ記録が見つかりません', 'LINK_TARGET_NOT_FOUND')
      links[name] = Array.isArray(v) ? ids : ids[0]
    }
    const row: Row = { rec: { id: chosen.id, type: def.name, title: titled.title, state: state ?? '', fields, links }, version: 1, updatedAt: now() }
    rows.set(chosen.id, row)
    return { ok: true, value: { record: summary(row) } }
  }
  const card = (a: ApprovalRequest) => ({ id: a.id, state: a.state, operation: a.operation, recordId: a.recordId, requestedBy: a.requestedBy, input: a.input })
  async function approvalCard(_member: Member, approvalId: string): Promise<Outcome<{ approval: unknown }>> {
    const a = approvals.get(approvalId)
    return a ? { ok: true, value: { approval: card(a) } } : refuse('not-found', 'Approval not found', 'APPROVAL_NOT_FOUND')
  }

  return {
    manifest, types, data, memberOf, query, get, act, requestApproval, approvalCard, create,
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
    /** The sample's people's names among `ids` (people-names.ts: members only). */
    names: (_member: Member, ids: string[]): Record<string, string> =>
      Object.fromEntries(ids.flatMap(id => { const p = data.people.find(x => x.id === id); return p ? [[id, p.name]] : [] })),
    holdsRole: (_companyId: string, _pluginId: string, role: string, userId: string): boolean => (data.roles?.[role] ?? []).includes(userId),
    approvals: () => [...approvals.values()],
    /** The demo's approver answered (demo/assumed-ops.ts): the request is no longer waiting. */
    settleApproval: (id: string, state: 'approved' | 'sent_back') => { const a = approvals.get(id); if (a) a.state = state },
    /** One field written without an action (demo/assumed-ops.ts: a correction): a sentence when the value is not one of its kind. */
    write: (recordId: string, field: string, value: unknown): string | null => {
      const row = rows.get(recordId)
      const def = row && own(types.get(row.rec.type)?.fields, field)
      if (!row || !def) return 'この欄はありません'
      const v = value === null ? null : argValue(def.kind, value, def.options)
      if (value !== null && v === null) return `${def.label}に入れられない値です`
      if ((row.rec.fields?.[field] ?? null) === v) return null
      row.rec.fields = { ...(row.rec.fields ?? {}), [field]: v }
      row.version++
      row.updatedAt = now()
      return null
    },
    onEntry: (l: (recordId: string, entry: WorldEntry) => void) => { entryListeners.push(l) },
    record: (id: string) => rows.get(id)?.rec ?? null,
    setting: (name: string) => settingValue(data, manifest, name),
  }
}

export type World = ReturnType<typeof createWorld>
