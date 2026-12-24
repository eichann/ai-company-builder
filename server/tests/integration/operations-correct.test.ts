/**
 * 「その場で直す」 and ［元に戻す］ from a plugin's screen (`records.correct`, `records.undo`, bridge 4): the core's typed
 * operation against the fake HubSpot, through the operations door.
 *
 * Guards (each mutation-checked):
 * - only an update the plugin lets its screen reach (`via`), on a record the person reads, on fields it is handed;
 *   never a refresh or a create; one refusal for the rest;
 * - run now only when every field is automatic; a field that needs approval or a version moved on writes nothing;
 * - undo only while nothing it writes back moved on (its fields or the record's state, in ACB or brought in; another
 *   field changed since is no reason), of this record, by this screen;
 * - the answer is the operation's id, its state and the record's version: never the values before.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { PLUGIN_FIXTURES, putSampleHub } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const KEY = 'pat-fake-NOT-REAL-correct-0123456789'
const CO = 'oc-co'
const ts = () => new Date().toISOString()
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: true, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal, presentationscheduled: quote, decisionmakerboughtin: final } }
    confidence: { from: juchu_kakudo, write: true, values: { high: a, medium: b, low: c } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
    assignee:   { from: hubspot_owner_id, write: false, people: owners }
people:
  owners:
    "75123001": oc-member
    "75123002": oc-other
policy:
  log_meeting: auto
`
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: expect.any(String) } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let fake: FakeHubSpot
let server: ServerType
let kekDir: string, shelfDir: string
const owner = { companyId: CO, userId: 'oc-owner', role: 'owner' }
/** Called as each request reaches the fake HubSpot, before it answers (a race test acts there). */
const arrival: { on: ((method: string, path: string) => void) | null } = { on: null }
const member = { companyId: CO, userId: 'oc-member', role: 'member' }
const reader = { companyId: CO, userId: 'oc-reader', role: 'member' }

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-sales', version: '0.1.0', op, args })
const recordOf = (externalId: string) => (db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = ? AND object = 'deal'").get(CO, externalId) as Json).record_id as string
const versionOf = (recordId: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).version as number
const fieldsOf = (recordId: string) => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, recordId) as Json).fields as string) as Json
const writes = () => fake.requests.filter(r => r.method !== 'GET').length
const correct = (m: Json, recordId: string, fields: Json, operation = 'update_deal', expectedVersion = versionOf(recordId)) =>
  bridge(m, 'records.correct', { recordId, operation, expectedVersion, fields })

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: async (req: Request, ...rest: unknown[]) => {
    await arrival.on?.(req.method, new URL(req.url).pathname)
    return (fake.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
  }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-oc-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-oc-shelf-')
  putSampleHub(shelfDir)
  // The business plugin with a screen of bridge 4 that may reach update_deal (not add_note, not refresh_deal).
  const pkg = join(shelfDir, 'sample-sales@0.1.0')
  const manifest = readFileSync(join(pkg, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
    .replace('    note: optional\n    decision: true\n', '    note: optional\n    decision: true\n    via: [screen, plugin]\n')
    // A refresh and a create the screen may reach too: still never through 「その場で直す」 or ［元に戻す］.
    .replace('  refresh_deal:\n    who: [viewer, ai]\n', '  refresh_deal:\n    who: [viewer, ai]\n    via: [screen, plugin]\n')
    .replace('  log_meeting:\n    who: [assignee, dept_manager, admin, ai]\n', '  log_meeting:\n    who: [assignee, dept_manager, admin, ai]\n    via: [screen, plugin]\n')
  expect(manifest.match(/via: \[screen, plugin\]/g)).toHaveLength(3)
  cpSync(join(PLUGIN_FIXTURES, 'sample-flow', 'ui'), join(pkg, 'ui'), { recursive: true })
  writeFileSync(join(pkg, 'plugin.yaml'), `${manifest}\nui:\n  bridge: 4\n  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }\n`)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${port}`,
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-sales@0.1.0')

  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'oc-owner', ts(), ts())
  for (const [u, r] of [['oc-owner', 'owner'], ['oc-member', 'member'], ['oc-other', 'member'], ['oc-reader', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('oc-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oc-r1', 'oc-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  for (const [id, u] of [['oc-r2', 'oc-member'], ['oc-r3', 'oc-other']]) {
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'oc-s-sales', 'user', ?, 1, 1, ?)`).run(CO, id, u, ts())
  }
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'oc-owner')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  expect((await services.plugins.install(owner, 'sample-sales', { version: '0.1.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-sales', { enabled: true })).ok).toBe(true)
  expect((await services.plugins.install(owner, 'sample-hub', { version: '0.1.0', keyId: key })).ok).toBe(true)
  expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
  expect((await services.plugins.setReadScope(owner, 'sample-hub', { userIds: ['oc-member'] })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-hub', { enabled: true })).ok).toBe(true)
  expect((await services.pluginImport.run(owner, 'sample-sales')).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(() => r(null)))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_HUBSPOT_URL']) delete process.env[k]
})

describe('records.correct: 「その場で直す」 from a screen', () => {
  it('automatic fields are written to HubSpot and the record at once; the answer is the id, the state and the version', async () => {
    const id = recordOf('1000000001')
    const before = writes()
    const r = await correct(member, id, { confidence: 'a', next_step: '12/24 デモ' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value).toEqual({ operation: { id: expect.any(String), state: 'applied', undoable: true }, record: { id, version: versionOf(id) } })
    expect(writes()).toBe(before + 1)
    expect(fake.deal('1000000001')?.properties).toMatchObject({ juchu_kakudo: 'high', hs_next_step: '12/24 デモ' })
  })

  it('a field that needs approval, or a version moved on, writes nothing (the screen asks with approvals.request)', async () => {
    const id = recordOf('1000000001')
    const before = writes()
    expect(await correct(member, id, { amount: 1 })).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
    expect(await correct(member, id, { next_step: '古い版で' }, 'update_deal', versionOf(id) - 1)).toMatchObject({ ok: false, body: { code: 'VERSION_CONFLICT' } })
    expect(writes()).toBe(before)
  })

  it('only an update its via reaches, on a record the person reads: the rest is the one refusal', async () => {
    const id = recordOf('1000000001')
    const before = writes()
    // A refresh is not a change (its body would be ignored), add_note is not the screen's (no via), a create is not an update.
    expect(await correct(member, id, { next_step: 'x' }, 'refresh_deal')).toEqual(REFUSED)
    expect(await correct(member, id, { next_step: 'x' }, 'add_note')).toEqual(REFUSED)
    expect(await correct(member, id, { next_step: 'x' }, 'log_meeting')).toEqual(REFUSED)
    expect(await correct(member, id, { next_step: 'x' }, 'no_such_op')).toEqual(REFUSED)
    // Someone who cannot read the deal, and a record that is not there.
    expect(await correct(reader, id, { next_step: 'x' })).toEqual(REFUSED)
    expect(await correct(member, 'deal-0000000000000000', { next_step: 'x' }, 'update_deal', 1)).toEqual(REFUSED)
    expect(writes()).toBe(before)
  })
})

describe('records.undo: ［元に戻す］ while its own fields did not move on', () => {
  it('the last change is written back to the values before, in HubSpot and the record', async () => {
    const id = recordOf('1000000002')
    const was = fake.deal('1000000002')?.properties.hs_next_step
    const made = await correct(member, id, { next_step: '戻す前' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: made.value.value.operation.id })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value).toEqual({ operation: { id: expect.any(String), state: 'applied', undoable: false }, record: { id, version: versionOf(id) } })
    expect(fake.deal('1000000002')?.properties.hs_next_step ?? null).toBe(was ?? null)
  })

  it('a field changed since by another change does not stop it: only its own fields go back', async () => {
    const id = recordOf('1000000002')
    const ai = await correct(member, id, { confidence: 'a' })
    const later = await correct(member, id, { next_step: 'あとから直した' })
    expect(ai.ok && later.ok, JSON.stringify([ai, later])).toBe(true)
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: ai.value.value.operation.id })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    // The change made after it stays, in HubSpot and the record.
    expect(fake.deal('1000000002')?.properties.hs_next_step).toBe('あとから直した')
    expect(fieldsOf(id).next_step).toBe('あとから直した')
  })

  it('the real run: the AI\'s write (v3), the same run moving the state (v6), a person correcting one field (v7) — the other field goes back; the corrected one is refused, and the buttons say the same', async () => {
    const id = recordOf('1000000002')
    const was = fake.deal('1000000002')?.properties.juchu_kakudo ?? null
    const ai = await services.pluginOperations.run(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { confidence: 'a', next_step: 'AI が商談のあとに' }, note: '商談のあと' })
    expect(ai.ok, JSON.stringify(ai)).toBe(true)
    const opId = ai.value.operation.id as string
    // The same run moves the state on (finish_after_meeting: after_meeting → open), no field changed — as the engine writes it.
    const v = versionOf(id)
    db.prepare(`INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at)
      VALUES (?, ?, ?, 'finish_after_meeting', 'after_meeting', 'open', 'oc-member', 'ai', ?)`).run(CO, id, v + 1, ts())
    db.prepare('UPDATE record_state SET version = ? WHERE company_id = ? AND record_id = ?').run(v + 1, CO, id)
    // A person corrects one of the fields the AI wrote.
    expect((await correct(member, id, { next_step: '人が直した' })).ok).toBe(true)
    // The buttons: not the whole change, the untouched field alone.
    const entry = ((await bridge(member, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === opId)
    expect(entry).toMatchObject({ undoable: false, undoableFields: ['confidence'] })
    // The corrected field is refused by name; the other goes back, and the correction stays.
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['next_step'] })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(fake.deal('1000000002')?.properties.juchu_kakudo ?? null).toBe(was)
    expect(fake.deal('1000000002')?.properties.hs_next_step).toBe('人が直した')
  })

  it('a change of the same field made after it (in ACB) is not undone over; another record\'s operation is the one refusal', async () => {
    const id = recordOf('1000000002')
    const first = await correct(member, id, { next_step: '一度目' })
    const second = await correct(member, id, { next_step: '二度目' })
    expect(first.ok && second.ok, JSON.stringify([first, second])).toBe(true)
    const before = writes()
    const asked = fake.requests.length
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: first.value.value.operation.id })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    // Told before HubSpot is read at all.
    expect(fake.requests.length).toBe(asked)
    expect(await bridge(member, 'records.undo', { recordId: recordOf('1000000001'), operationId: second.value.value.operation.id })).toEqual(REFUSED)
    expect(await bridge(reader, 'records.undo', { recordId: id, operationId: second.value.value.operation.id })).toEqual(REFUSED)
    expect(writes()).toBe(before)
    // The last one still goes back.
    expect((await bridge(member, 'records.undo', { recordId: id, operationId: second.value.value.operation.id })).ok).toBe(true)
  })

  it('a change written in ACB while the outside is read, that nothing tells of, is not undone over', async () => {
    const id = recordOf('1000000001')
    const made = await correct(member, id, { next_step: '読んでいる間に' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const before = writes()
    // While the undo reads HubSpot, the record moves on in ACB with no entry saying which field: taken as its own.
    arrival.on = (method, path) => {
      if (method === 'GET' && path.includes('1000000001')) { arrival.on = null; db.prepare('UPDATE record_state SET version = version + 1 WHERE company_id = ? AND record_id = ?').run(CO, id) }
    }
    try {
      expect(await bridge(member, 'records.undo', { recordId: id, operationId: made.value.value.operation.id })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    } finally { arrival.on = null }
    expect(writes()).toBe(before)
  })

  it('nor an update its via does not let the caller reach (asked as a step\'s run would)', async () => {
    const id = recordOf('1000000001')
    const made = await correct(member, id, { next_step: '画面から' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const asRun = await services.pluginOperations.undo(member, 'sample-sales', made.value.value.operation.id, {}, { recordId: id, call: { from: 'run', by: 'ai' } })
    expect(asRun).toMatchObject({ ok: false, body: { code: 'OPERATION_RECORD_NOT_FOUND' } })
    expect((await bridge(member, 'records.undo', { recordId: id, operationId: made.value.value.operation.id })).ok).toBe(true)
  })

  it('nor a create (a meeting logged on the deal), even one the screen may reach', async () => {
    const id = recordOf('1000000001')
    const logged = await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'log_meeting', { title: '商談', body: '前向き', at: '2026-12-22T15:00:00+09:00', outcome: 'COMPLETED' })
    expect(logged.ok, JSON.stringify(logged)).toBe(true)
    const before = writes()
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: logged.value.operation.id })).toEqual(REFUSED)
    expect(writes()).toBe(before)
    // And no button says otherwise (the undo's own rule draws it).
    const entry = ((await bridge(member, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === logged.value.operation.id)
    expect(entry).toMatchObject({ undoable: false, undoableFields: [] })
  })

  it('the record moved on after the last check (while the write waits to leave): nothing is sent', async () => {
    const id = recordOf('1000000001')
    const made = await correct(member, id, { next_step: '送る直前に' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const before = writes()
    // The undo's operation row is written after the last check and before the send: the record moves on right then.
    db.exec(`CREATE TRIGGER oc_moves_on AFTER INSERT ON plugin_operations WHEN NEW.operation = 'undo' BEGIN
      UPDATE record_state SET version = version + 1 WHERE company_id = NEW.company_id AND record_id = NEW.record_id; END`)
    try {
      const r = await bridge(member, 'records.undo', { recordId: id, operationId: made.value.value.operation.id })
      expect(r.ok && r.value.value.operation.state).not.toBe('applied')
    } finally { db.exec('DROP TRIGGER oc_moves_on') }
    expect(writes()).toBe(before)
  })

  it('the AI\'s automatic change (「AI が変えました」) a person undoes from the screen; one a person approved, not', async () => {
    const id = recordOf('1000000002')
    const was = fake.deal('1000000002')?.properties.hs_next_step
    const byAi = await services.pluginOperations.run(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: 'AI が自動で' }, note: '議事録で次の段取りが決まったため' })
    expect(byAi.ok, JSON.stringify(byAi)).toBe(true)
    // An approved one is the approver's decision, not the AI's automatic change: not the screen's to undo.
    db.prepare('UPDATE plugin_operations SET approved_by = ? WHERE company_id = ? AND id = ?').run('oc-owner', CO, byAi.value.operation.id)
    const before = writes()
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: byAi.value.operation.id })).toEqual(REFUSED)
    expect(writes()).toBe(before)
    db.prepare('UPDATE plugin_operations SET approved_by = NULL WHERE company_id = ? AND id = ?').run(CO, byAi.value.operation.id)
    // Asked by an AI (not a person's press) from a place the update lets the AI reach: refused, every field handed.
    const asAi = await services.pluginOperations.undo(member, 'sample-sales', byAi.value.operation.id, {}, { recordId: id, call: { from: 'core', by: 'ai' }, via: { plugin: 'sample-sales', version: '0.1.0' }, handed: () => true })
    expect(asAi).toMatchObject({ ok: false, body: { code: 'OPERATION_RECORD_NOT_FOUND' } })
    expect(writes()).toBe(before)
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: byAi.value.operation.id })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.operation.state).toBe('applied')
    expect(fake.deal('1000000002')?.properties.hs_next_step ?? null).toBe(was ?? null)
    // The undo is the person's, through the screen.
    const entries = services.recordEngine.history(member, id).value.entries
    expect(entries[entries.length - 1]).toMatchObject({ actorKind: 'human', via: { plugin: 'sample-sales' } })
  })

  it('the AI\'s change the one pressing approved themselves (a prepared change they OK\'d) goes back from the screen; one another approved, not, and no button is drawn for it', async () => {
    const id = recordOf('1000000002')
    const shown = async (m: Json, opId: string) => ((await bridge(m, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === opId)?.undoable
    const prepared = async (text: string, approvedBy: string) => {
      const r = await services.pluginOperations.run(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: text }, note: '商談のあとの準備' })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      db.prepare('UPDATE plugin_operations SET approved_by = ? WHERE company_id = ? AND id = ?').run(approvedBy, CO, r.value.operation.id)
      return r.value.operation.id as string
    }
    // Approved by someone else (the owner): not from the screen, for the AI's owner nor for another; no button.
    const byOwner = await prepared('所有者が承認', 'oc-owner')
    const before = writes()
    expect(await shown(member, byOwner)).toBe(false)
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: byOwner })).toEqual(REFUSED)
    expect(writes()).toBe(before)
    // Approved by another member: not drawn for the AI's owner either.
    const byOther = await prepared('別の人が承認', 'oc-other')
    expect(await shown(member, byOther)).toBe(false)
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: byOther })).toEqual(REFUSED)
    // Approved by the one pressing: the button is drawn, and it goes back.
    const own = await prepared('自分で承認', 'oc-member')
    expect(await shown(member, own)).toBe(true)
    expect((await bridge(member, 'records.undo', { recordId: id, operationId: own })).ok).toBe(true)
  })

  it('only a change made through the plugin\'s screens, of fields the screen is handed', async () => {
    const id = recordOf('1000000001')
    // The same operation from ACB's own screen (no plugin screen): not the screen's to undo.
    const core = await services.pluginOperations.run(member, { kind: 'human' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { next_step: 'ACB の画面から' } })
    expect(core.ok, JSON.stringify(core)).toBe(true)
    const before = writes()
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: core.value.operation.id })).toEqual(REFUSED)
    // A screen's own change of a field it is no longer handed (a later version narrowed `hands`).
    const mine = await correct(member, id, { next_step: '画面から' })
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    const via = { plugin: 'sample-sales', version: '0.1.0' }
    expect(await services.pluginOperations.undo(member, 'sample-sales', mine.value.value.operation.id, {}, { recordId: id, call: { from: 'plugin', by: 'person' }, via, handed: (f: string) => f === 'confidence' }))
      .toMatchObject({ ok: false, body: { code: 'OPERATION_RECORD_NOT_FOUND' } })
    expect(writes()).toBe(before + 1)
    // The ledger says the screen's change came through the plugin's screen.
    const entries = services.recordEngine.history(member, id).value.entries
    expect(entries[entries.length - 1].via).toEqual(via)
  })
})

describe('records.undo with `fields`: ［元に戻す］ on one field of a change of several', () => {
  const undoneBy = (opId: string) => (db.prepare('SELECT undone_by FROM plugin_operations WHERE company_id = ? AND id = ?').get(CO, opId) as Json).undone_by as string | null
  const hs = () => fake.deal('1000000002')?.properties ?? {}

  it('one field goes back while another field of the same change was corrected since; each field is judged by itself', async () => {
    const id = recordOf('1000000002')
    const was = { conf: hs().juchu_kakudo ?? null }
    const both = await correct(member, id, { confidence: 'a', next_step: 'AI が一度に' })
    expect(both.ok, JSON.stringify(both)).toBe(true)
    const opId = both.value.value.operation.id
    // The person corrects one of them afterwards.
    expect((await correct(member, id, { next_step: '人が直した' })).ok).toBe(true)
    // The whole change, and the corrected field, would write over the person's correction: refused.
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['next_step'] })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    // The other field alone goes back, in HubSpot and the record; the correction stays.
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(hs().juchu_kakudo ?? null).toBe(was.conf)
    expect(hs().hs_next_step).toBe('人が直した')
    expect(fieldsOf(id).next_step).toBe('人が直した')
    // Not the whole change yet: still undoable for what is left. Asked again, the field already back: refused.
    expect(undoneBy(opId)).toBeNull()
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    // The whole change from the notice row's ［元に戻す］: a field is back already, said so before HubSpot is read — not
    // 「changed outside」.
    const asked = fake.requests.length
    const part = { ok: false, body: { code: 'NOT_UNDOABLE', error: '一部の欄はもう戻してあります。残りは画面で欄ごとに戻してください' } }
    expect(await services.pluginOperations.undo(member, 'sample-sales', opId)).toMatchObject(part)
    // From the screen without fields, its own field moved on (the corrected one) is said first.
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId })).toMatchObject({ ok: false, body: { code: 'CHANGED_SINCE' } })
    expect(fake.requests.length).toBe(asked)
  })

  it('after one field went back, another field of it still goes back (the undo changed only the first); then it is written back as a whole', async () => {
    const id = recordOf('1000000002')
    const was = { conf: hs().juchu_kakudo ?? null, next: hs().hs_next_step ?? null }
    const both = await correct(member, id, { confidence: 'b', next_step: '二つ一度に' })
    expect(both.ok, JSON.stringify(both)).toBe(true)
    const opId = both.value.value.operation.id
    expect((await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })).ok).toBe(true)
    const r = await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['next_step'] })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect([hs().juchu_kakudo ?? null, hs().hs_next_step ?? null]).toEqual([was.conf, was.next])
    expect(undoneBy(opId)).not.toBeNull()
  })

  it('the approval rules of just the chosen fields: one that needs approval now asks, the other goes back', async () => {
    const id = recordOf('1000000002')
    const both = await correct(member, id, { confidence: 'b', next_step: '承認の前' })
    expect(both.ok, JSON.stringify(both)).toBe(true)
    const opId = both.value.value.operation.id
    // next_step needs approval now (the company's choice since the change).
    const prior = MAPPING.replace('  log_meeting: auto', '  log_meeting: auto\n  next_step: prior')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: prior, acknowledgeAuto: ['confidence', 'log_meeting'] })).ok).toBe(true)
    try {
      // The field that needs approval has no button, the change as a whole neither; the other field keeps its own.
      const entry = ((await bridge(member, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === opId)
      expect(entry).toMatchObject({ undoable: false, undoableFields: ['confidence'] })
      expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId })).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
      expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['next_step'] })).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
      const r = await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })
      expect(r.ok, JSON.stringify(r)).toBe(true)
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
    }
  })

  it('a deal closed since: an automatic field of the change goes back; the stage (asked first) is refused, and the buttons say so', async () => {
    const id = recordOf('1000000002')
    const stageAuto = `${MAPPING.replace('  log_meeting: auto', '  log_meeting: auto\n  stage: auto')}closing_stages: [final]\n`
    const saved = await services.plugins.saveMapping(owner, 'sample-sales', { text: stageAuto, acknowledgeAuto: ['confidence', 'next_step', 'stage', 'log_meeting'] }); expect(saved.ok, JSON.stringify(saved)).toBe(true)
    let opId: string
    try {
      const made = await correct(member, id, { confidence: 'c', stage: 'quote' })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      opId = made.value.value.operation.id
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
    }
    // Closed (won) since, as the engine writes a state move: no field changed.
    const v = versionOf(id)
    db.prepare(`INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at)
      VALUES (?, ?, ?, 'win', 'open', 'won', 'oc-owner', 'human', ?)`).run(CO, id, v + 1, ts())
    db.prepare('UPDATE record_state SET version = ?, state = ? WHERE company_id = ? AND record_id = ?').run(v + 1, 'won', CO, id)
    try {
      const entry = ((await bridge(member, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === opId)
      expect(entry).toMatchObject({ undoable: false, undoableFields: ['confidence'] })
      const before = writes()
      expect(await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['stage'] })).toMatchObject({ ok: false, body: { code: 'APPROVAL_REQUIRED' } })
      expect(writes()).toBe(before)
      const r = await bridge(member, 'records.undo', { recordId: id, operationId: opId, fields: ['confidence'] })
      expect(r.ok, JSON.stringify(r)).toBe(true)
    } finally { db.prepare('UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?').run('open', CO, id) }
  })

  it('a name that is not a field of that change is the one refusal; nothing is sent', async () => {
    const id = recordOf('1000000002')
    const made = await correct(member, id, { next_step: '一つだけ' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const before = writes()
    expect(await bridge(member, 'records.undo', { recordId: id, operationId: made.value.value.operation.id, fields: ['confidence'] })).toEqual(REFUSED)
    expect(writes()).toBe(before)
  })
})

describe('records.undo with `fields` after the mapping changed', () => {
  it('a field the mapping now writes elsewhere than the change did is not taken back alone (it could take another field\'s value)', async () => {
    const id = recordOf('1000000002')
    const both = await correct(member, id, { confidence: 'a', next_step: '読み替えの前' })
    expect(both.ok, JSON.stringify(both)).toBe(true)
    const swapped = MAPPING.replace('next_step:  { from: hs_next_step, write: true }', 'next_step:  { from: description, write: true }')
    expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: swapped, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
    const before = writes()
    try {
      expect(await bridge(member, 'records.undo', { recordId: id, operationId: both.value.value.operation.id, fields: ['confidence'] })).toMatchObject({ ok: false, body: { code: 'NOT_UNDOABLE' } })
    } finally {
      expect((await services.plugins.saveMapping(owner, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['confidence', 'next_step', 'log_meeting'] })).ok).toBe(true)
    }
    expect(writes()).toBe(before)
  })
})

describe('an approved change keeps both reasons: the request\'s own as the change\'s, the approver\'s words beside it', () => {
  const AI_REASON = '議事録で先方が予算を増やすと話したため'
  const APPROVER = '内容を確かめました'

  it('the history tells the AI\'s reason as the change\'s and the approver\'s words as theirs; neither replaces the other', async () => {
    const id = recordOf('1000000002')
    const asked = await services.approvals.request(member, { kind: 'ai', source: 'claude-code' }, 'sample-sales', id, 'update_deal', { expectedVersion: versionOf(id), fields: { amount: 2350000 }, note: AI_REASON })
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    const approval = asked.value.approval
    const done = await services.approvals.approve(owner, approval.id, { hash: approval.hash, reason: APPROVER })
    expect(done.ok, JSON.stringify(done)).toBe(true)
    const opId = done.value.operation.id as string
    const entry = ((await bridge(member, 'records.history', { recordId: id })).value.value.entries as Json[]).find(e => e.id === opId)
    expect(entry).toMatchObject({ note: AI_REASON, approved: { note: APPROVER } })
    expect(entry.approved).toHaveProperty('byName')
    // The record's own 経緯 keeps both too: the note is the change's reason, the decision the approver's words.
    const trail = services.recordEngine.shownHistory(member, id)
    const last = (trail.value.entries as Json[]).at(-1)
    expect([last.note, last.decision?.reason]).toEqual([AI_REASON, APPROVER])
  })

  it('told only to who reads the deal now: one who does not gets the one refusal, nothing of either reason', async () => {
    const id = recordOf('1000000002')
    const r = await bridge(reader, 'records.history', { recordId: id })
    expect(r).toEqual(REFUSED)
    expect(JSON.stringify(r)).not.toContain(AI_REASON)
  })
})
