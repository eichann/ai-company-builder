/**
 * The sample company in memory: what the fake bridge's gate reads and writes. It answers in the server's
 * shapes (RecordQueryResult, RecordDetail, the engine's refusals with their codes) so a screen written
 * against it meets the same answers on staging. It is a small stand-in for the record engine, not a copy:
 * it follows the engine's order of checks for an action (missing → no such action → `via` → version → state
 * → who → note → arguments) and stops there — no acceptance, delegates, audiences or notices. What it cannot
 * know (who really holds a role in a company, a type's `who_unless`, `link:` who-entries) it answers on the
 * safe side and the preview says so; staging is where a plugin meets the real engine.
 */
import {
  roleOfWho, viaOf,
  type ActionDef, type PluginManifest, type RecordDetail, type RecordLinkView, type RecordQueryResult, type RecordSummary, type TypeDefinition,
} from './contract'
import { settingValue, type SampleData, type SampleRecord } from './sample-data'

export interface Member { companyId: string; userId: string; role: string }
export type Refusal = { ok: false; kind: 'bad-request' | 'forbidden' | 'not-found' | 'conflict'; body: { error: string; code?: string } & Record<string, unknown> }
export type Outcome<T> = { ok: true; value: T } | Refusal
export interface Actor { kind: 'human' | 'ai'; via?: { plugin: string; version: string } }

const refuse = (kind: Refusal['kind'], error: string, code?: string, extra: Record<string, unknown> = {}): Refusal =>
  ({ ok: false, kind, body: { error, ...(code ? { code } : {}), ...extra } })
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

interface Row { rec: SampleRecord; version: number; updatedAt: string }

export interface ApprovalRequest { id: string; operation: string; recordId: string | null; input: Record<string, unknown>; requestedBy: string; state: 'waiting' }

export const SAMPLE_COMPANY = 'sample-company'

/** Who a `who` entry names on a record of the sample company. */
export function holdersOf(entry: string, rec: SampleRecord | null, data: SampleData): string[] {
  if (entry === 'ai') return []
  if (entry === 'anyone' || entry === 'viewer') return data.people.map(p => p.id)
  if (entry === 'admin') return data.people.filter(p => p.role === 'owner' || p.role === 'admin').map(p => p.id)
  if (entry === 'dept_manager') return data.people.filter(p => p.deptManager).map(p => p.id)
  const role = roleOfWho(entry)
  if (role !== null) return [...(data.roles?.[role] ?? [])]
  const v = rec?.fields?.[entry]
  return typeof v === 'string' ? [v] : []
}

export const nameOf = (data: SampleData, id: string): string => data.people.find(p => p.id === id)?.name ?? id

export function createWorld(input: { manifest: PluginManifest; types: Map<string, TypeDefinition>; data: SampleData; now?: () => string }) {
  const { manifest, types, data } = input
  const now = input.now ?? (() => '2026-12-17T09:00:00.000Z')
  const rows = new Map<string, Row>(data.records.map(r => [r.id, { rec: structuredClone(r), version: 0, updatedAt: now() }]))
  const approvals = new Map<string, ApprovalRequest>()
  let approvalSeq = 0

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

  function query(_member: Member, body: unknown): Outcome<RecordQueryResult> {
    const q = (body ?? {}) as Record<string, unknown>
    let list = [...rows.values()]
    if (typeof q.type === 'string') {
      if (!types.has(q.type)) return refuse('bad-request', `Unknown type ${q.type}`)
      list = list.filter(r => r.rec.type === q.type)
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
      const id = (q.linkedTo as { id?: string }).id
      list = list.filter(r => Object.values(r.rec.links ?? {}).flat().includes(id as string) || linkIdsTo(id as string).includes(r.rec.id))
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
    const via = actor.via ? 'plugin' : actor.kind === 'ai' ? 'run' : 'screen'
    if (!viaOf(action).includes(via) || (via === 'plugin' && action.approval === 'prior')) {
      return refuse('forbidden', 'この操作はここからはできません。本体の画面から行ってください', 'NOT_VIA')
    }
    const b = body as Record<string, unknown> | null
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return refuse('bad-request', 'The body must be an object')
    if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return refuse('bad-request', 'expectedVersion: the version you saw', 'VERSION_REQUIRED')
    const note = b.note === undefined ? '' : b.note
    if (typeof note !== 'string') return refuse('bad-request', 'note: text')
    if (action.from && !action.from.includes(row.rec.state)) return refuse('conflict', 'いまの状態ではこの操作はできません', 'ACTION_NOT_ALLOWED_IN_STATE', { state: row.rec.state })
    const allowed = action.who.some(w => holdersOf(w, row.rec, data).includes(member.userId) || (w === 'ai' && actor.kind === 'ai'))
    if (!allowed) return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    if (action.note === 'required' && note.trim() === '') return refuse('bad-request', 'この操作にはひとことのメモが要ります', 'NOTE_REQUIRED')
    const rawArgs = (b.args ?? {}) as Record<string, unknown>
    for (const k of Object.keys(rawArgs)) if (!(k in action.args)) return refuse('bad-request', `Unknown argument ${k}`)
    for (const name of Object.keys(action.args)) if (rawArgs[name] === undefined || rawArgs[name] === null) return refuse('bad-request', `${name} is required`, 'ARG_REQUIRED')
    if (b.expectedVersion !== row.version) return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: row.version })
    const changes: Array<{ field: string; before: unknown; after: unknown }> = []
    const fields = { ...(row.rec.fields ?? {}) }
    for (const [name, v] of Object.entries(rawArgs)) { changes.push({ field: name, before: fields[name] ?? null, after: v }); fields[name] = v as string }
    const fromState = row.rec.state
    if (action.to) row.rec.state = action.to
    row.rec.fields = fields
    row.version++
    row.updatedAt = now()
    const entry = { version: row.version, action: actionName, actor: member.userId, at: row.updatedAt, fromState, toState: row.rec.state, note: note || null, changes }
    return { ok: true, value: { record: summary(row), entry } }
  }

  async function requestApproval(member: Member, _actor: Actor, _pluginId: string, recordId: string | null, operation: string, body: unknown): Promise<Outcome<unknown>> {
    const use = own(manifest.uses?.operations, operation)
    if (!use) return refuse('not-found', 'この操作はありません', 'OPERATION_NOT_FOUND')
    const rec = recordId ? rows.get(recordId)?.rec ?? null : null
    if (!use.who.some(w => holdersOf(w, rec, data).includes(member.userId))) return refuse('forbidden', 'この操作をする権限がありません', 'NOT_ALLOWED')
    const id = `approval-${String(++approvalSeq).padStart(6, '0')}`
    const a: ApprovalRequest = { id, operation, recordId, input: (body ?? {}) as Record<string, unknown>, requestedBy: member.userId, state: 'waiting' }
    approvals.set(id, a)
    return { ok: true, value: { outcome: 'approval-requested', approval: card(a), existing: false } }
  }
  const card = (a: ApprovalRequest) => ({ id: a.id, state: a.state, operation: a.operation, recordId: a.recordId, requestedBy: a.requestedBy, input: a.input })
  async function approvalCard(_member: Member, approvalId: string): Promise<Outcome<{ approval: unknown }>> {
    const a = approvals.get(approvalId)
    return a ? { ok: true, value: { approval: card(a) } } : refuse('not-found', 'Approval not found', 'APPROVAL_NOT_FOUND')
  }

  return {
    manifest, types, data, memberOf, query, get, act, requestApproval, approvalCard,
    approvals: () => [...approvals.values()],
    record: (id: string) => rows.get(id)?.rec ?? null,
    setting: (name: string) => settingValue(data, manifest, name),
  }
}

export type World = ReturnType<typeof createWorld>
