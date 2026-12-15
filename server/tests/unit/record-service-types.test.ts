/**
 * Milestone 4's record foundation (records.md "Service-owned types",
 * "Service writer", 「AI の番」, "Decisions") on the real schema behind real
 * company handles.
 *
 * Guards:
 * - the generic create refuses the service-owned types (meeting, approval,
 *   outbound_message, decision) for a person and for their AI;
 * - an approval / outbound message changes state through its service only:
 *   no generic action (even one a company's own definition adds) and no undo;
 * - the service writer moves state only along SERVICE_TRANSITIONS, with a
 *   compare-and-set on the version, the actor it is given in the ledger, and
 *   a person it names able to read the record;
 * - 「AI の番」 lists only the member's own records, only readable ones, only
 *   in a state with an AI-only action, never another company's;
 * - a decision is a server record (no file): readable only by those who can
 *   read its folder, never in a private folder (and the refusal never names
 *   the place), the same key records once, links only to readable records of
 *   this company.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine, type ServiceRecordWriter } from '../../src/services/record-engine'
import { createRecordService, type RecordService } from '../../src/services/records'
import { createDecisionService, type DecisionService } from '../../src/services/decisions'
import type { Member } from '../../src/services/access'
import { coreTypeDefinitions, SERVICE_OWNED_TYPES, SERVICE_TRANSITIONS } from '../../../shared/core/core-types'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-01T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let service: RecordService
let writer: ServiceRecordWriter
let decisions: DecisionService
let notified: Array<[string, string[]]>

const PEOPLE = ['u-owner', 'u-alice', 'u-bob', 'u-mallory']
const m = (userId: string, co = 'a', role = 'member'): Member => ({ companyId: co, userId, role })
const owner = (co = 'a') => m('u-owner', co, 'owner')
const HUMAN = { kind: 'human' as const }
const AI = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-1' }

/** A business plugin's 案件 (a まとまり) and 顧客 (a 相手), as corporate-sales has them. */
const DEAL_TYPE = '---\nlabel: 案件\nversion: 1\nstorage: server\nimplements: [bundle]\nfields:\n  owner: { label: 責任者, kind: person, source: server }\n  purpose: { label: なんのため, kind: text, source: server }\nlinks:\n  customer: { label: 顧客, target: customer, cardinality: one }\nstates: [open, won]\nfinal: [won]\n---\n'
const CUSTOMER_TYPE = '---\nlabel: 顧客\nversion: 1\nstorage: server\nimplements: [counterpart]\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n'
/** Another line of work's まとまり (企画): a bundle link takes it as it takes a 案件. */
const PLAN_TYPE = '---\nlabel: 企画\nversion: 1\nstorage: server\nimplements: [bundle]\nfields:\n  owner: { label: 責任者, kind: person, source: server }\n  purpose: { label: なんのため, kind: text, source: server }\nstates: [planning, aired]\nfinal: [aired]\n---\n'

function addType(co: string, name: string, text: string, version: number, src: 'file' | 'plugin' = 'plugin') {
  const r = parseTypeFile(name, text)
  if (!r.ok) throw new Error(r.errors.join())
  source.forCompany(co).records.insertTypeVersion({ name, version, definition: canonicalTypeJson(r.definition), source: src, commitSha: null, createdAt: TS })
}

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  for (const folder of ['営業部', '経理部', '秘書室']) {
    conn.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`${id}-${folder}`, id, folder, folder, TS, TS)
  }
  // 経理部: a private folder only u-alice (and owners/admins) may read.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, '経理部', 'folder', ?, ?)").run(`${id}-priv`, id, `${id}-repo`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 0, 0, ?)").run(`${id}-priv-e`, `${id}-priv`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'user', 'u-alice', 1, 1, ?)").run(`${id}-priv-a`, `${id}-priv`, TS)
  // 秘書室: a folder u-mallory cannot read (scope rules, not private).
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '秘書室', 'folder', ?)").run(`${id}-sec`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-sec-e`, `${id}-sec`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'user', 'u-mallory', 0, 0, ?)").run(`${id}-sec-m`, `${id}-sec`, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  addType(id, 'deal', DEAL_TYPE, 1)
  addType(id, 'customer', CUSTOMER_TYPE, 1)
  addType(id, 'plan', PLAN_TYPE, 1)
}

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

let tick = 0
beforeEach(() => {
  tick = 0
  notified = []
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  const clock = { now: () => `2026-11-01T01:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 }
  const ids = { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') }
  const roleOf = (_c: string, userId: string) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null)
  const base = {
    companyData: source, transactions: sqliteTransactions(conn), clock, ids,
    isMember: (_c: string, userId: string) => PEOPLE.includes(userId), roleOf,
    notify: (companyId: string, userIds: string[]) => { notified.push([companyId, userIds]) },
  }
  engine = createRecordEngine({
    ...base,
    concerned: concernedOver(source),
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => false },
    managedFolders: () => [],
  })
  service = createRecordService({ companyData: source, concerned: concernedOver(source), clock, indexer: { schedule: async () => {} } })
  writer = createServiceRecordWriter(base)
  decisions = createDecisionService({
    companyData: source, writer, ids,
    tokenDigest: { digest: (t: string) => createHash('sha256').update(t).digest('hex') },
  })
  company('a')
  company('b')
})

/** An approval for u-bob to approve, made by the service writer (as G6 will). */
function newApproval(co = 'a') {
  const r = writer.create(co, {
    type: 'approval', title: '金額の変更', folder: null, fields: { assignee: 'u-bob', operation: 'hubspot.update_deal', payload_hash: 'sha256:aa', payload_version: 1 },
    actor: { id: 'u-alice', kind: 'ai', source: 'claude-code' },
  })
  if (!r.ok) throw new Error(r.reason)
  return r.record
}

/** A meeting assigned to `assignee` (as the minutes intake makes them). */
function newMinutes(assignee: string, folder: string | null = null, co = 'a') {
  const r = writer.create(co, { type: 'meeting', title: '定例', folder, state: 'received', fields: { assignee, external_count: 2 }, actor: { id: assignee, kind: 'human', source: null } })
  if (!r.ok) throw new Error(r.reason)
  return r.record
}

describe('service-owned types', () => {
  it('the core definitions parse and every service transition names states of its type', () => {
    const defs = new Map(coreTypeDefinitions().map(d => [d.name, d]))
    for (const t of SERVICE_OWNED_TYPES) expect(defs.has(t)).toBe(true)
    for (const [type, rows] of Object.entries(SERVICE_TRANSITIONS)) {
      for (const r of rows) for (const s of [...r.from, r.to]) expect(defs.get(type)!.states).toContain(s)
    }
    expect(Object.keys(defs.get('approval')!.actions)).toEqual([])
    expect(Object.keys(defs.get('outbound_message')!.actions)).toEqual([])
  })

  it('the generic create refuses them, for a person and for their AI', () => {
    for (const type of SERVICE_OWNED_TYPES) {
      for (const actor of [HUMAN, AI]) {
        const r = engine.create(m('u-alice'), actor, { type, title: '作れない', fields: {} })
        expect(r).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'TYPE_CREATED_BY_SERVICE' } })
      }
    }
    expect(service.query(owner(), { type: 'approval' })).toMatchObject({ ok: true, value: { total: 0 } })
    // Other server types still can be.
    expect(ok(engine.create(m('u-alice'), AI, { type: 'task', title: 'できる' })).record.type).toBe('task')
  })

  it('an approval has no generic action — not even one a company definition adds — and no undo', async () => {
    const a = newApproval()
    // A company's own approval.md (higher version, additive) that adds an action anyone, or the AI, could run.
    const core = coreTypeDefinitions().find(d => d.name === 'approval')!
    source.forCompany('a').records.insertTypeVersion({
      name: 'approval', version: core.version + 1, source: 'file', commitSha: null, createdAt: TS,
      definition: canonicalTypeJson({ ...core, version: core.version + 1, actions: { approve: { label: '承認', from: ['pending'], to: 'approved', who: ['anyone', 'ai'], notify: [], attach: [], note: 'none', historyLine: false, decision: false, approval: 'none', args: {}, handTo: null } } }),
    })
    for (const actor of [HUMAN, AI]) {
      const r = await engine.act(m('u-bob'), actor, a.id, 'approve', { expectedVersion: 1 })
      expect(r).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'STATE_CHANGED_BY_SERVICE' } })
    }
    // Approved by the service: a person's undo cannot reopen it.
    const approved = writer.transition('a', { recordId: a.id, action: 'approve', expectedVersion: 1, to: 'approved', actor: { id: 'u-bob', kind: 'human', source: null }, decisionReason: '妥当な金額' })
    expect(approved.ok).toBe(true)
    const u = engine.undo(m('u-bob'), HUMAN, a.id, { version: 2, expectedVersion: 2 })
    expect(u).toMatchObject({ ok: false, body: { code: 'STATE_CHANGED_BY_SERVICE' } })
    expect(source.forCompany('a').records.states([a.id])[0].state).toBe('approved')
  })
})

describe('the service writer', () => {
  // Task version 16: one title rule — a title from outside (an event name, a mail subject) is folded onto one line, never refused.
  it('the one title rule: a title taken from outside is folded onto one line and trimmed; empty or too long is refused', () => {
    const made = (title: string) => writer.create('a', { type: 'meeting', title, folder: null, state: 'received', fields: { assignee: 'u-alice', external_count: 0 }, actor: { id: 'u-alice', kind: 'human', source: null } })
    const r = made('  定例\n（第2回）\t ')
    if (!r.ok) throw new Error(r.reason)
    expect(r.record.title).toBe('定例 （第2回）')
    expect(made('   ')).toMatchObject({ ok: false, reason: 'bad-value' })
    expect(made('あ'.repeat(201))).toMatchObject({ ok: false, reason: 'bad-value' })
  })

  it('moves state only along the table, compare-and-set on the version, with the actor it is given', () => {
    const a = newApproval()
    expect(a).toMatchObject({ state: 'pending', fields: { requested_by: 'u-alice', assignee: 'u-bob', next_actor: 'u-bob' } })
    expect(notified).toContainEqual(['a', ['u-bob']])
    const bob = { id: 'u-bob', kind: 'human' as const, source: null }
    expect(writer.transition('a', { recordId: a.id, action: 'x', expectedVersion: 1, to: 'draft', actor: bob })).toEqual({ ok: false, reason: 'transition-not-allowed' })
    expect(writer.transition('a', { recordId: a.id, action: 'approve', expectedVersion: 0, to: 'approved', actor: bob })).toEqual({ ok: false, reason: 'stale' })
    const r = writer.transition('a', { recordId: a.id, action: 'approve', expectedVersion: 1, to: 'approved', actor: bob, decisionReason: '妥当', fields: { reason: '妥当' } })
    if (!r.ok) throw new Error(r.reason)
    expect(r.entry).toMatchObject({ version: 2, action: 'approve', fromState: 'pending', toState: 'approved', actorId: 'u-bob', actorKind: 'human', isDecision: true, decision: { reason: '妥当' } })
    // Final: nothing moves it back to pending.
    expect(writer.transition('a', { recordId: a.id, action: 'x', expectedVersion: 2, to: 'pending', actor: bob })).toEqual({ ok: false, reason: 'transition-not-allowed' })
    // Only service-owned records — a task only along its listed moves (the server clock's, the inbox's
    // reply check), never a field change; a note alone that changes nothing is allowed (「返事は済み」).
    const task = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: 't', place: 'company' })).record
    expect(writer.transition('a', { recordId: task.id, action: 'x', expectedVersion: 1, to: 'cancelled', actor: bob })).toEqual({ ok: false, reason: 'transition-not-allowed' })
    expect(writer.transition('a', { recordId: task.id, action: 'x', expectedVersion: 1, to: null, fields: { purpose: 'x' }, actor: bob })).toEqual({ ok: false, reason: 'not-service-owned' })
    expect(writer.transition('a', { recordId: task.id, action: 'x', expectedVersion: 1, to: null, actor: bob })).toEqual({ ok: false, reason: 'not-service-owned' })
    const noted = writer.transition('a', { recordId: task.id, action: 'reply_noted', expectedVersion: 1, to: null, note: '返事は済み', actor: bob })
    expect(noted.ok && noted.entry).toMatchObject({ note: '返事は済み', changes: [], fromState: 'todo', toState: 'todo' })
  })

  it('a person it names must be able to read the record', () => {
    const r = writer.create('a', { type: 'approval', title: 'x', folder: '秘書室', fields: { assignee: 'u-mallory' }, actor: { id: 'u-alice', kind: 'human', source: null } })
    expect(r).toMatchObject({ ok: false, reason: 'assignee-cannot-read' })
    expect(JSON.stringify(r)).not.toContain('秘書室')
  })
})

describe('「AI の番」', () => {
  it('only the member’s own, only readable, only in a state with an AI-only action, never another company’s', async () => {
    const mine = newMinutes('u-mallory')
    newMinutes('u-bob') // someone else's
    newMinutes('u-mallory', '広報') // hers, but a rule made later closes the place to her
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-pr', 'a', '広報', 'folder', ?)").run(TS)
    conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-pr-m', 'a-pr', 'user', 'u-mallory', 0, 0, ?)").run(TS)
    newMinutes('u-mallory', null, 'b') // the same member id in another company
    newApproval() // nobody's AI turn: no AI-only action
    const ids = (r: ReturnType<RecordService['aiTurn']>) => ok(r).records.map(x => x.id)
    expect(ids(service.aiTurn(m('u-mallory')))).toEqual([mine.id])
    // Read and finished: no longer the AI's turn.
    ok(await engine.act(m('u-mallory'), AI, mine.id, 'start_reading', { expectedVersion: 1 }))
    expect(ids(service.aiTurn(m('u-mallory')))).toEqual([mine.id]) // reading → finish_reading is AI-only too
    ok(await engine.act(m('u-mallory'), AI, mine.id, 'finish_reading', { expectedVersion: 2, args: { summary_text: '要約' } }))
    expect(ids(service.aiTurn(m('u-mallory')))).toEqual([])
    // A person cannot do the AI's part, and the AI cannot skip for them.
    const other = newMinutes('u-mallory')
    expect(await engine.act(m('u-mallory'), HUMAN, other.id, 'start_reading', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await engine.act(m('u-mallory'), AI, other.id, 'skip', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
  })
})

describe('decisions', () => {
  function deal(co = 'a') {
    const customer = ok(engine.create(owner(co), HUMAN, { type: 'customer', title: '株式会社サンプル物産', place: 'company' })).record
    const d = ok(engine.create(owner(co), HUMAN, { type: 'deal', title: 'サンプル物産 導入案件', links: { customer: customer.id }, place: 'company' })).record
    // A 案件 without a 責任者 (as made before a create named its creator, owner FB #34).
    conn.prepare("UPDATE record_state SET fields = json_remove(fields, '$.owner') WHERE record_id = ?").run(d.id)
    return d
  }
  const body = (extra: Record<string, unknown> = {}) => ({ folder: '営業部', title: '対象の窓口を3つにする', why: 'チャット窓口も最初から入れたいとの要望', source: '議事録 2026-11-05', ...extra })

  it('is a server record, with no file, readable only by those who can read its folder; the AI’s is recorded as ai', async () => {
    const d = deal()
    const minutes = newMinutes('u-bob')
    // Names are fine in a server record now (visibility is by the reader's permissions).
    const r = ok(await decisions.record(m('u-alice'), AI, body({ title: '試験さんの案で窓口を3つにする', links: { bundle: d.id, meeting: minutes.id } })))
    expect(r.created).toBe(true)
    expect(r.record).toMatchObject({
      type: 'decision', state: 'unconfirmed', title: '試験さんの案で窓口を3つにする', path: null,
      fields: { recorded_by: 'ai', decided_by: null, owner: null, important: false, why: 'チャット窓口も最初から入れたいとの要望', source: '議事録 2026-11-05' },
    })
    expect(source.forCompany('a').records.find(r.record.id)).toMatchObject({ path: null, folder: '営業部', scopeId: null })
    expect(source.forCompany('a').records.ledger(r.record.id)[0]).toMatchObject({ actorId: 'u-alice', actorKind: 'ai', conversationId: 'conv-1' })
    // The deal has no 責任者, so a reader of the meeting confirms (decision version 6); the AI cannot.
    expect(await engine.act(m('u-bob'), AI, r.record.id, 'confirm', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(ok(await engine.act(m('u-bob'), HUMAN, r.record.id, 'confirm', { expectedVersion: 1 })).record.state).toBe('confirmed')

    // 秘書室 is closed to u-mallory: its decision is, to her, a record that does not exist.
    const closed = ok(await decisions.record(m('u-alice'), HUMAN, body({ folder: '秘書室' }))).record
    expect(ok(service.query(m('u-alice'), { type: 'decision' })).total).toBe(2)
    expect(ok(service.query(m('u-mallory'), { type: 'decision' })).records.map(x => x.id)).toEqual([r.record.id])
    expect(await service.get(m('u-mallory'), closed.id)).toEqual(await service.get(m('u-mallory'), 'decision-zzzzzzzz'))
    // Another company's member with the same id sees neither.
    expect(ok(service.query(m('u-alice', 'b'), { type: 'decision' })).total).toBe(0)
  })

  it('is never placed in a private folder, and the refusal never names the place', async () => {
    // 経理部 is private: even the owner (who may read and write it) is refused.
    const r = await decisions.record(owner(), HUMAN, body({ folder: '経理部' }))
    expect(r).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'DECISION_PLACE_REFUSED' } })
    expect(JSON.stringify(r)).not.toMatch(/経理/)
    // The same words for a folder that is not a department.
    const none = await decisions.record(owner(), HUMAN, body({ folder: '存在しない部' }))
    expect(none).toEqual(r)
    expect(ok(service.query(owner(), { type: 'decision' })).total).toBe(0)
  })

  it('the same key twice records once', async () => {
    const first = ok(await decisions.record(m('u-alice'), AI, body({ key: 'minutes-abc123:decision:2' })))
    const again = ok(await decisions.record(m('u-alice'), AI, body({ key: 'minutes-abc123:decision:2', title: '言い換えた件名' })))
    expect(again).toMatchObject({ record: first.record, created: false, reused: true })
    // At the same moment, too.
    const both = await Promise.all([1, 2].map(() => decisions.record(m('u-alice'), AI, body({ key: 'k-same-time' }))))
    expect(both.map(x => ok(x).record.id)[0]).toBe(ok(both[1]).record.id)
    expect(ok(service.query(owner(), { type: 'decision' })).total).toBe(2)
  })

  it('links only to readable records of this company, of the type the link names', async () => {
    const theirs = deal('b')
    const missing = await decisions.record(owner(), HUMAN, body({ links: { bundle: 'deal-zzzzzzzz' } }))
    expect(await decisions.record(owner(), HUMAN, body({ links: { bundle: theirs.id } }))).toEqual(missing)
    expect(missing).toMatchObject({ ok: false, body: { code: 'BAD_LINK' } })
    const minutes = newMinutes('u-bob')
    expect(await decisions.record(owner(), HUMAN, body({ links: { bundle: minutes.id } }))).toMatchObject({ ok: false, body: { code: 'BAD_LINK' } })
    expect(await decisions.record(owner(), HUMAN, body({ links: { meeting: deal().id } }))).toMatchObject({ ok: false, body: { code: 'BAD_LINK' } })
    // The old link names are gone: the core names no business type.
    expect(await decisions.record(owner(), HUMAN, body({ links: { deal: deal().id } }))).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(ok(service.query(owner(), { type: 'decision' })).total).toBe(0)
    expect(source.forCompany('b').records.linksTo([theirs.id])).toHaveLength(0)
  })

  it('a bundle link takes any まとまり — a 案件 or a 企画 — and nothing else', async () => {
    const d = deal()
    const plan = ok(engine.create(owner(), HUMAN, { type: 'plan', title: '秋の特番', place: 'company' })).record
    const customer = ok(engine.create(owner(), HUMAN, { type: 'customer', title: '株式会社サンプル物産', place: 'company' })).record
    const toDeal = ok(await decisions.record(owner(), HUMAN, body({ title: '案件で決めた', links: { bundle: d.id } })))
    const toPlan = ok(await decisions.record(owner(), HUMAN, body({ title: '企画で決めた', links: { bundle: plan.id } })))
    expect(source.forCompany('a').records.linksFrom([toDeal.record.id])).toMatchObject([{ name: 'bundle', targetId: d.id }])
    expect(source.forCompany('a').records.linksFrom([toPlan.record.id])).toMatchObject([{ name: 'bundle', targetId: plan.id }])
    // A 相手 is not a まとまり.
    expect(await decisions.record(owner(), HUMAN, body({ links: { bundle: customer.id } }))).toMatchObject({ ok: false, body: { code: 'BAD_LINK' } })
  })
})
