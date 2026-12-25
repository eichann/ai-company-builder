/**
 * The one press's 案 (owner decision 2026-12-24, 片付け ア) over the real records: the offer is read from the stored meeting,
 * its 案 and the engine's own `who`, and adding goes through the type's `adopt`. The run, its plugin and its mail are
 * stand-ins, its one slot left empty (the press's own tests cover the slots); what is under test is what the records answer.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
import { db, initDatabase } from '../../src/db'
import { createServices } from '../../src/composition'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { createPreparedPress, createRunCorrections } from '../../src/services/prepared-press'
import { ok as okOf } from '../../src/services/outcome'
import type { AiRunView } from '../../../shared/types/ai-runs'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'pap-co'
const TS = '2026-12-20T00:00:00.000Z'
const owner = { companyId: CO, userId: 'pap-owner', role: 'owner' as const }
const alice = { companyId: CO, userId: 'pap-alice', role: 'member' as const }
const { records, recordEngine } = createServices(db)
const RUN = 'run-papress01'

const must = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const stateOf = (id: string) => db.prepare('SELECT state, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json

let project: string, proposal: string
const sent = new Set<string>()
const draft = { id: 'outbound_message-papmail1', state: 'draft', hash: 'sha256:m', subject: 'ご提案書の送付', body: '本文' } as OutboundMailView
const press = createPreparedPress({
  companyData: sqliteCompanyData(db), corrections: createRunCorrections({ companyData: sqliteCompanyData(db), reads: () => true, nowMs: () => Date.now() }),
  runs: { get: () => okOf({ run: { id: RUN } as AiRunView }) },
  approvals: { get: async () => ({ ok: false, kind: 'not-found', body: {} }) as Json, glance: () => null, approve: async () => ({ ok: false, kind: 'not-found', body: {} }) as Json },
  mail: {
    filesRefusal: async () => null,
    get: () => okOf({ draft: { ...draft, state: sent.has(draft.id) ? 'sent' : 'draft' } as OutboundMailView }),
    send: async () => { sent.add(draft.id); return okOf({ outcome: 'sent' as const, draft }) as Json },
  },
  plugin: async () => ({ version: '1.0.0', fingerprint: 'fp', sends: () => [{ slot: 'proposal', kind: 'mail' as const, optional: true }] }),
  newClaim: () => `claim-${Math.random().toString(36).slice(2, 10)}`,
  records: { whoMay: (m, id, actions) => recordEngine.whoMay(m, id, actions), act: (m, actor, id, action, b) => recordEngine.act(m, actor, id, action, b) },
})

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, TS, TS)
  for (const m of [owner, alice]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, TS, TS)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare("INSERT INTO record_settings (company_id, enabled, updated_by, updated_at) VALUES (?, 1, ?, ?) ON CONFLICT (company_id) DO UPDATE SET enabled = 1").run(CO, owner.userId, TS)
  await records.refreshIndex(owner)
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { systemClock, randomIds } = await import('../../src/adapters/system')
  const writer = createServiceRecordWriter({ companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {} })
  const actor = { id: alice.userId, kind: 'human' as const, source: null }
  const made = (r: Json) => { if (!r.ok) throw new Error(JSON.stringify(r)); return r.record.id as string }
  const p = recordEngine.create(alice, { kind: 'human' }, { type: 'project', title: '架空商事の研修', fields: { owner: alice.userId } })
  if (!p.ok) throw new Error(JSON.stringify(p))
  project = p.value.record.id
  const meeting = made(writer.create(CO, { type: 'meeting', title: '架空商事との商談', folder: null, state: 'received', fields: { assignee: alice.userId, meeting_at: '2026-12-19T10:00:00.000Z' }, links: { bundle: [project] }, actor }))
  proposal = made(writer.create(CO, { type: 'task', title: '1/8 までに見積を送る', folder: null, fields: { assignee: alice.userId, requested_by: alice.userId, due: '2027-01-08' }, links: { meeting: [meeting] }, actor: { id: 'acb:minutes', kind: 'external', source: 'ACB の議事録の受付' } }))
  db.prepare("UPDATE record_state SET state = 'proposed' WHERE company_id = ? AND record_id = ?").run(CO, proposal)
  db.prepare(`INSERT INTO ai_runs (company_id, id, subject_kind, record_id, step, user_id, state, generation, closed_at, created_at, updated_at) VALUES (?, ?, 'record', ?, 'p__after_meeting', ?, 'done', 1, ?, ?, ?)`)
    .run(CO, RUN, project, alice.userId, '2026-12-20T09:00:00.000Z', '2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z')
})

describe('the 案 offered beside a set are the stored ones, with their title, added by the type\'s own 「足す」', () => {
  it('offered with its title, assignee and due; added once by the press; pressed again it is already a やること', async () => {
    const v = must(await press.view(alice, RUN)).prepared
    expect(v.proposals).toEqual([{ id: proposal, version: stateOf(proposal).version, title: '1/8 までに見積を送る', assignee: alice.userId, due: '2027-01-08' }])
    const body = { hash: v.hash, slots: v.slots.map(s => ({ slot: s.slot, hash: s.hash })), adopt: [{ id: proposal, version: v.proposals![0]!.version }] }
    const r = must(await press.press(alice, RUN, body)).press
    expect(r.adopted).toEqual([{ id: proposal, state: 'added' }])
    expect(stateOf(proposal).state).toBe('todo')
    const again = must(await press.press(alice, RUN, { ...body, hash: must(await press.view(alice, RUN)).prepared.hash })).press
    expect(again.adopted).toEqual([{ id: proposal, state: 'already' }])
    expect(must(await press.view(alice, RUN)).prepared.proposals).toEqual([])
  })
})
