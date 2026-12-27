/**
 * `on_sent` of a plugin's step: the mail its run prepared went out → the record takes the step's action, as the person who
 * sent it, once. Real records, runs, plugin shelf and outgoing mail; only Google is a stand-in, saying what it is told to.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { nextRun } from '../../shared/core/ai-run-machine'
import { insertRun } from '../helpers/run-move'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ons-co'
const sato = { companyId: CO, userId: 'ons-sato', role: 'member' as const }
const mori = { companyId: CO, userId: 'ons-mori', role: 'member' as const }
const owner = { companyId: CO, userId: 'ons-owner', role: 'owner' as const }
const T0 = '2026-12-20T00:00:00.000Z'

const PLUGIN = `id: sample-thanks
label: お礼（見本）
version: 0.1.0
kind: official
contract: 2
description: 見本
types: [visit]
steps:
  thank:
    label: お礼を書く
    for: { type: visit, state: to_thank }
    start: ai_turn
    procedure: { default: steps/thank.md }
    tools: [records, outbound_draft]
    actions: []
    sends: [{ slot: thanks, kind: mail }]
    on_sent: thanked
`
const VISIT = `---
label: 訪問
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  memo: { label: メモ, kind: text, source: server }
states: [to_thank, thanked]
state_labels: { to_thank: お礼の前, thanked: お礼ずみ }
initial: to_thank
final: []
actions:
  thanked: { label: お礼を送った, from: [to_thank], to: thanked, who: [assignee] }
  again: { label: もう一度お礼する, from: [thanked], to: to_thank, who: [assignee] }
  hand: { label: 担当を替える, from: [to_thank], who: [assignee], args: { assignee: person } }
  note: { label: メモする, who: [assignee], args: { memo: text } }
---
# 訪問
`
let db: Json, services: Json, mail: Json, steps: Json, companyData: Json, shelfDir: string
let google: 'sent' | 'unknown' | 'refused'
let moved: Json[]
let n = 0

beforeAll(async () => {
  shelfDir = makeTempDir('acb-ons-shelf-')
  // 0.0.8 says the same; 0.0.9 did not move the record yet.
  for (const [version, text] of [['0.1.0', PLUGIN], ['0.0.8', PLUGIN], ['0.0.9', PLUGIN.replace('    on_sent: thanked\n', '')]]) {
    const dir = join(shelfDir, `sample-thanks@${version}`)
    mkdirSync(join(dir, 'types'), { recursive: true })
    mkdirSync(join(dir, 'steps'))
    writeFileSync(join(dir, 'plugin.yaml'), text.replace('version: 0.1.0', `version: ${version}`))
    writeFileSync(join(dir, 'types', 'visit.md'), VISIT)
    writeFileSync(join(dir, 'steps', 'thank.md'), '# お礼\n')
  }
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-thanks@0.1.0')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, T0, T0)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, T0, 'x')
  for (const m of [owner, sato, mori]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, T0, T0)
  const installed = await services.plugins.install(owner, 'sample-thanks', { version: '0.1.0', keyId: null })
  expect(installed.ok, JSON.stringify(installed)).toBe(true)
  const on = await services.plugins.setEnabled(owner, 'sample-thanks', { enabled: true })
  expect(on.ok, JSON.stringify(on)).toBe(true)

  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(companyData.forCompany(CO).records, T0)

  const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
  const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { systemClock, randomIds } = await import('../../src/adapters/system')
  const { concernedOver } = await import('../helpers/concerned')
  const { createPluginStepService } = await import('../../src/services/plugins/plugin-steps')
  const { createRunCorrections } = await import('../../src/services/prepared-press')
  const transactions = sqliteTransactions(db)
  steps = createPluginStepService({
    companyData, clock: systemClock, shelf: services.pluginShelf, skillTree: async () => null, actsFor: () => [], stepJobWrites: {} as Json,
    prepared: createRunCorrections({ companyData, reads: () => true, nowMs: () => Date.now() }),
    act: async (...a: Json[]) => { const r = await services.recordEngine.act(...a); moved.push({ by: a[0].userId, kind: a[1].kind, action: a[3], ok: r.ok }); return r },
  })
  mail = createOutboundMailService({
    corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
    dailySendLimit: 300, companyData, concerned: concernedOver(companyData), transactions, clock: systemClock, ids: randomIds, roleOf: () => 'member',
    writer: createServiceRecordWriter({ companyData, transactions, clock: systemClock, ids: randomIds, isMember: () => true, roleOf: () => 'member', notify: () => {} }),
    payloads: createFixedPayloads({ companyData, clock: systemClock }), digest: text => createHash('sha256').update(text).digest('hex'),
    members: () => [{ userId: sato.userId, email: 'sato@acme.example', name: '架空 佐藤' }, { userId: mori.userId, email: 'mori@acme.example', name: '架空 森' }],
    meetingAttendees: async () => null, bundleContacts: async () => ({ ok: true, contacts: [], still: () => true }),
    mail: {
      senderAccount: async () => ({ ok: true, account: 'sato@acme.example' }),
      send: async () => (google === 'sent' ? { ok: true, json: { id: `g${++n}`, threadId: 't' } } : { ok: false, kind: google === 'unknown' ? 'unknown' : 'refused', reason: 'x' }) as Json,
    },
    companyIds: () => [CO],
    onSent: { tells: (m, id) => steps.afterSent(m, id), moves: (m, id) => steps.moveSent(m, id) },
  } as Json)
})
afterAll(() => { delete process.env.PLUGINS_DIR; rmSync(shelfDir, { recursive: true, force: true }) })
beforeEach(() => { google = 'sent'; moved = [] })

const stateOf = (id: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).state
const entries = (id: string) => companyData.forCompany(CO).records.ledger(id) as Json[]
const act = async (who: Json, id: string, action: string, args?: Json) => {
  const version = companyData.forCompany(CO).records.states([id])[0].version
  const r = await services.recordEngine.act(who, { kind: 'human' }, id, action, { expectedVersion: version, ...(args ? { args } : {}) })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
function visit(): string {
  const r = services.recordEngine.create(sato, { kind: 'human' }, { type: 'visit', title: `さくら商事 ${++n}`, fields: { assignee: sato.userId } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id
}
const later = () => new Date(Date.now() + 1).toISOString()
function run(recordId: string, over: Json = {}): string {
  const id = `run-onsent${String(++n).padStart(4, '0')}`
  const at = over.at ?? later()
  insertRun(companyData.forCompany(CO).aiRuns, {
    id, subject: { kind: 'record', id: recordId }, step: 'sample-thanks__thank', userId: sato.userId, conversationId: null, pluginVersion: '0.1.0', stepsVersion: null, procedure: null,
    createdAt: at, updatedAt: at, state: over.state ?? 'done', deviceId: null, claimExpiresAt: null, ...(over.revises ? { revises: over.revises } : {}),
  } as Json)
  return id
}
const hold = (runId: string, mailId: string) => db.prepare(`INSERT INTO ai_run_operations (company_id, run_id, key, fingerprint, kind, state, generation, ref_kind, ref_id, created_at, updated_at)
  VALUES (?, ?, ?, 'f', 'outbound-create', 'done', 1, 'outbound', ?, ?, ?)`).run(CO, runId, `k-${++n}`, mailId, T0, T0)
async function draft(runId: string | null, held = true): Promise<Json> {
  const actor = runId ? { kind: 'ai' as const, source: 'claude-code', conversationId: null, runId } : { kind: 'human' as const }
  // What the mail is about gives whom it may go to: a piece of work of its own for each, so none is a second mail of one.
  const about = services.recordEngine.create(sato, { kind: 'human' }, { type: 'project', title: `件 ${++n}`, fields: { owner: sato.userId } })
  expect(about.ok, JSON.stringify(about)).toBe(true)
  const bundleId = about.value.record.id
  const offered = await mail.recipients(sato, { bundleId })
  expect(offered.ok, JSON.stringify(offered)).toBe(true)
  const ref = offered.value.recipients.find((r: Json) => r.email === 'mori@acme.example').ref
  const made = await mail.create(sato, actor, { bundleId, toRefs: [ref], subject: `お礼 ${++n}`, body: '本日はありがとうございました。' })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  if (runId && held) hold(runId, made.value.draft.id)
  return mail.get(sato, made.value.draft.id).value.draft
}
const send = (d: Json) => mail.send(sato, d.id, { hash: d.hash })
const MOVE = { action: 'お礼を送った', state: 'お礼ずみ' }

describe('a mail the step\'s run prepared went out: its record goes on by itself', () => {
  it('the card says so before; the press moves it as the person who sent it, once; the answer says nothing is left', async () => {
    const v = visit()
    const d = await draft(run(v))
    expect(d.afterSent).toMatchObject(MOVE)
    const r = await send(d)
    expect(r.value, JSON.stringify(r)).toMatchObject({ outcome: 'sent' })
    expect(r.value.draft.afterSent).toBeUndefined()
    expect(stateOf(v)).toBe('thanked')
    expect(entries(v).at(-1)).toMatchObject({ action: 'thanked', actorId: sato.userId, actorKind: 'human', note: 'メールを送ったので進めました' })
    // Pressed again: nothing is sent and nothing moves.
    expect((await send(d)).ok).toBe(false)
    expect(moved).toEqual([{ by: sato.userId, kind: 'human', action: 'thanked', ok: true }])
  })

  it('not known whether it went, or refused: the record stays; 「送られていた」 by the person moves it then', async () => {
    const v = visit()
    const d = await draft(run(v))
    google = 'refused'
    expect((await send(d)).ok).toBe(false)
    expect(stateOf(v)).toBe('to_thank')
    google = 'unknown'
    expect((await send(mail.get(sato, d.id).value.draft)).value.outcome).toBe('unknown')
    expect([stateOf(v), moved]).toEqual(['to_thank', []])
    expect((await mail.resolve(sato, d.id, { sent: true })).value.draft).toMatchObject({ state: 'sent' })
    expect(stateOf(v)).toBe('thanked')
  })

  it('moved back after it went: neither another mail of the run nor the same one moves it a second time', async () => {
    const v = visit()
    const r = run(v)
    const d = await draft(r)
    await send(d)
    await act(sato, v, 'again')
    expect(mail.get(sato, d.id).value.draft.afterSent).toBeUndefined()
    const second = await draft(r)
    expect(second.afterSent).toBeUndefined()
    await send(second)
    expect([stateOf(v), moved.length]).toEqual(['to_thank', 1])
  })

  it('a correction\'s mail counts from the first run: the record moved and moved back in between stays where the person put it', async () => {
    const v = visit()
    const first = run(v)
    await act(sato, v, 'thanked')
    await act(sato, v, 'again')
    const at = new Date(Date.now() + 50).toISOString()
    const d = await draft(run(v, { revises: first, at }))
    await send(d)
    expect([stateOf(v), moved]).toEqual(['to_thank', []])
    // The same correction with nobody having moved it: it goes on.
    const w = visit()
    await send(await draft(run(w, { revises: run(w), at })))
    expect(stateOf(w)).toBe('thanked')
  })

  it('only the mail the run prepared: one written in a consultation, or one of two the run left, moves nothing', async () => {
    const v = visit()
    const r = run(v)
    const other = await draft(null)
    expect(other.afterSent).toBeUndefined()
    await send(other)
    const [a] = [await draft(r), await draft(r)]
    await send(a)
    expect([stateOf(v), moved]).toEqual(['to_thank', []])
  })

  it('sent while the run is still at work: the record stays, and the mail\'s card says so once the run is over', async () => {
    const v = visit()
    const r = run(v, { state: 'running' })
    const d = await draft(r)
    expect(d.afterSent).toBeUndefined()
    await send(d)
    expect([stateOf(v), moved]).toEqual(['to_thank', []])
    const { aiRuns } = companyData.forCompany(CO)
    const closed = nextRun(aiRuns.byId(r), { kind: 'closed', at: later() }) as Json
    expect(closed.ok && aiRuns.update(closed.move)).toBeTruthy()
    expect(mail.get(sato, d.id).value.draft).toMatchObject({ state: 'sent', afterSent: MOVE })
  })

  it('the action refuses the sender (the record is a colleague\'s now): the send stands, the record stays, and the answer says it did not move', async () => {
    const v = visit()
    const d = await draft(run(v))
    await act(sato, v, 'hand', { assignee: mori.userId })
    const r = await send(d)
    expect(r.value).toMatchObject({ outcome: 'sent', draft: { state: 'sent', afterSent: MOVE } })
    expect([stateOf(v), moved]).toEqual(['to_thank', [{ by: sato.userId, kind: 'human', action: 'thanked', ok: false }]])
  })

  it('never for a mail not recorded as sent, one its run does not hold, or a plugin the operator stopped', async () => {
    const v = visit()
    const d = await draft(run(v))
    await steps.moveSent(sato, d.id)
    expect((await draft(run(v), false)).afterSent).toBeUndefined()
    const stopped = vi.spyOn(services.pluginShelf, 'stoppedNow').mockReturnValue(true)
    try { await send(d) } finally { stopped.mockRestore() }
    expect([stateOf(v), moved]).toEqual(['to_thank', []])
  })

  it('work an earlier version prepared moves only if that version said so too, and never once it is stopped', async () => {
    const pinned = async (version: string) => {
      const v = visit()
      const pin = { source: 'plugin', pluginId: 'sample-thanks', version, fingerprint: services.pluginShelf.find(CO, 'sample-thanks', version).fingerprint }
      expect(companyData.forCompany(CO).pluginSteps.insertPin({ recordId: v, pluginId: 'sample-thanks', step: 'thank', pin, pinnedAt: T0, updatedAt: T0 })).toBe(true)
      return { v, d: await draft(run(v)) }
    }
    const silent = await pinned('0.0.9')
    expect(silent.d.afterSent).toBeUndefined()
    await send(silent.d)
    const same = await pinned('0.0.8')
    expect(same.d.afterSent).toMatchObject(MOVE)
    const stopped = vi.spyOn(services.pluginShelf, 'stoppedNow').mockImplementation((_id: unknown, version: unknown) => version === '0.0.8')
    try { expect(mail.get(sato, same.d.id).value.draft.afterSent).toBeUndefined() } finally { stopped.mockRestore() }
    await send(same.d)
    expect([stateOf(silent.v), stateOf(same.v)]).toEqual(['to_thank', 'thanked'])
  })

  it('a change of its fields meanwhile does not hold it', async () => {
    const v = visit()
    const d = await draft(run(v))
    await act(sato, v, 'note', { memo: '次は1月' })
    await send(d)
    expect(stateOf(v)).toBe('thanked')
  })
})
