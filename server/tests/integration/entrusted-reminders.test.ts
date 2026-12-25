/**
 * 任せた催促 through its routes and the real composition, against the fake chat service served on this machine: a member
 * entrusts, sees and stops their own; and what ends one when nobody presses (the member leaves, a copy is put back, a
 * round's time goes by). Its rules themselves: tests/unit/entrusted-reminders.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { Hono } from 'hono'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeSlack, defaultSlackSeed, type FakeSlack } from '../fakes/slack/fake-slack'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const currentUser = vi.hoisted(() => ({ id: 'er-sakura' as string | null }))
vi.mock('../../src/lib/auth', () => {
  const user = (id: string) => ({ id, email: `${id}@example.com`, name: id.slice(3), image: null, emailVerified: true })
  return {
    getUserFromRequest: vi.fn().mockImplementation(async () => (currentUser.id ? user(currentUser.id) : null)),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, user(id)]))),
    auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

const CO = 'er-co'
const BASE = `/api/companies/${CO}`
const NOW = Date.parse('2026-11-25T00:00:00Z') // Wednesday 09:00 in Tokyo
const H = 3_600_000
const ENV = { ACB_ALLOW_FAKE_UPSTREAMS: '1', PUBLIC_URL: 'http://localhost:13001' }
const envBefore = Object.fromEntries(['BROKER_KEK_FILE', 'ACB_FAKE_SLACK_URL', ...Object.keys(ENV)].map(k => [k, process.env[k]]))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
let db: Json
let services: typeof import('../../src/composition').services
let app: Hono
let fake: FakeSlack
let server: ServerType
let kekDir: string

const member = (userId: string, role = 'member') => ({ companyId: CO, userId, role }) as Json
async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`${BASE}${path}`, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}
async function connect(userId: string, features: string[]) {
  const started = await services.slackConnector.connect(member(userId), { features })
  if (!started.ok) throw new Error(JSON.stringify(started))
  const url = new URL(started.value.authorizeUrl)
  const code = fake.issueCode({ clientId: fake.seed.apps[0].clientId, userId: `U0${userId.slice(3).toUpperCase()}`, scopes: url.searchParams.get('user_scope')!.split(','), redirectUri: url.searchParams.get('redirect_uri')! })
  expect((await services.memberOAuth.callback('slack', { state: url.searchParams.get('state')!, code }))?.granted).toBe(true)
}

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  kekDir = makeTempDir('acb-er-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  const seed = defaultSlackSeed()
  for (const name of ['sakura', 'hayashi', 'kashiwagi']) seed.users.push({ id: `U0${name.toUpperCase()}`, email: `er-${name}@example.com`, teamId: 'T0DIV' })
  fake = createFakeSlack(seed)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => server.once('listening', r))
  Object.assign(process.env, ENV, { BROKER_KEK_FILE: join(kekDir, 'kek'), ACB_FAKE_SLACK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { entrustedRemindersRoute } = await import('../../src/routes/entrusted-reminders')
  const { notificationsRoute } = await import('../../src/routes/notifications')
  app = new Hono()
  for (const r of [entrustedRemindersRoute, notificationsRoute]) app.route('/api/companies/:companyId', r)

  const ts = new Date(NOW - 86_400_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'er-owner', ts, ts)
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts, 'er-owner')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts)
  for (const [id, role] of [['er-owner', 'owner'], ['er-sakura', 'member'], ['er-hayashi', 'member'], ['er-kashiwagi', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${id}`, id, CO, role, ts, ts)
  }
  const a = fake.seed.apps[0]
  const saved = await services.slackConnector.saveApp(member('er-owner', 'owner'), { teamId: a.teamId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, botToken: a.botToken })
  expect(saved.ok, JSON.stringify(saved)).toBe(true)
  await connect('er-sakura', ['read', 'reply', 'notices'])
  await connect('er-hayashi', ['read'])
})

afterAll(async () => {
  vi.useRealTimers()
  await new Promise(r => server.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  for (const [k, v] of Object.entries(envBefore)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
})

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })

function task(by: string, more: Json = {}): string {
  const r = services.recordEngine.create(member(by), { kind: 'human' }, { type: 'task', title: '貸し出した備品', personal: true, fields: { assignee: by, due: '2026-12-10' }, ...more })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
const planOf = (recordId: string, more: Json = {}) => ({
  title: '貸し出したプロジェクター', recordId, subject: '貸出 77', recipients: ['er-kashiwagi'], basis: ['due'],
  rounds: [{ from: '2026-11-25T10:00', until: '2026-11-25T12:00', body: 'プロジェクターの返却をお願いします。' }, { from: '2026-11-26T10:00', until: '2026-11-26T12:00', body: '明日使うので、戻してもらえますか。' }],
  ...more,
})
let presses = 0
async function entrust(plan: Json, by = 'er-sakura') {
  const shown = await call(by, 'POST', '/entrusted-reminders-preview', plan)
  expect(shown.status, JSON.stringify(shown.json)).toBe(200)
  const r = await call(by, 'POST', '/entrusted-reminders', { plan, shownHash: shown.json.data.hash, pressId: `press-${++presses}-abcdef` })
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json.data.id as string
}
const mine = async (by = 'er-sakura') => (await call(by, 'GET', '/entrusted-reminders')).json.data.reminders as Json[]
const bell = async (by = 'er-sakura') => ((await call(by, 'GET', '/me/notifications')).json.data.items as Json[]).filter(n => n.kind === 'entrusted_reminder').map(n => n.text)
const dms = () => fake.posted.filter(p => p.by === fake.seed.apps[0].botUserId).map(p => p.text)
const settled = () => vi.waitFor(() => { if (dms().length === 0) throw new Error('not yet') })

describe('任せる・見る・止める', () => {
  it('見せた物を1度の押しで任せ、自分の一覧に出て、止めると次からは動かない。ほかの人には見えず、止められもしない', async () => {
    const recordId = task('er-sakura')
    const shown = (await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.data
    expect(shown.content).toMatchObject({ title: '貸し出したプロジェクター', recipients: [{ member: 'er-kashiwagi', name: 'kashiwagi' }], basis: { due: '2026-12-10' }, timeZone: 'Asia/Tokyo' })
    expect(JSON.stringify(shown)).not.toMatch(/U0KASHIWAGI|@example/)
    const id = await entrust(planOf(recordId))
    expect((await mine()).map(r => [r.id, r.endedAt, r.rounds.map((t: Json) => t.state)])).toEqual([[id, null, ['waiting', 'waiting']]])
    expect(await mine('er-owner')).toEqual([])
    expect((await call('er-owner', 'POST', `/entrusted-reminders/${id}/stop`)).status).toBe(404)
    expect((await call('er-sakura', 'POST', `/entrusted-reminders/${id}/stop`)).status).toBe(200)
    expect(await mine()).toMatchObject([{ id, endReason: 'person' }])
    // They stopped it themselves: nothing to tell.
    expect(await bell()).toEqual([])
    // Ended ones stay in the list for the days their texts do.
    vi.setSystemTime(NOW + 31 * 24 * H)
    expect(await mine()).toEqual([])
  })

  it('任せられない時は、何が足りないかを言う', async () => {
    const own = task('er-sakura')
    const refused = async (by: string, plan: Json) => { const r = await call(by, 'POST', '/entrusted-reminders-preview', plan); return [r.status, r.json.code] }
    // Another member's own record: the same answer as one that is not there.
    expect(await refused('er-sakura', planOf(task('er-hayashi')))).toEqual([404, 'REMINDER_NO_RECORD'])
    expect(await refused('er-sakura', planOf('no-such-record'))).toEqual([404, 'REMINDER_NO_RECORD'])
    expect(await refused('er-sakura', planOf(own, { recipients: ['someone@other.example'] }))).toEqual([409, 'REMINDER_NOT_COLLEAGUE'])
    expect(await refused('er-sakura', planOf(own, { recipients: ['er-owner'] }))).toEqual([409, 'REMINDER_UNREACHABLE'])
    expect(await refused('er-sakura', planOf(own, { basis: ['no_such'] }))).toEqual([400, 'REMINDER_NO_SUCH_FIELD'])
    expect(await refused('er-sakura', planOf(own, { rounds: [] }))).toEqual([400, 'REMINDER_BAD_PLAN'])
    // Nothing connected: an answer would not be heard. Connected to read only: nothing may go out in their name.
    expect(await refused('er-kashiwagi', planOf(task('er-kashiwagi'), { recipients: ['er-sakura'] }))).toEqual([409, 'REMINDER_CANNOT_HEAR'])
    expect(await refused('er-hayashi', planOf(task('er-hayashi')))).toEqual([409, 'REMINDER_NOT_ALLOWED'])
    expect((await call('er-sakura', 'POST', '/entrusted-reminders', { plan: planOf(own), shownHash: 'another', pressId: 'press-x-abcdef' })).json.code).toBe('REMINDER_CHANGED')
    expect((await call(null, 'GET', '/entrusted-reminders')).status).toBe(401)
  })

  it('会社が「受信を読む」を許していなければ任せられない。記録の機能を止めている間も', async () => {
    const recordId = task('er-sakura')
    const { DEFAULT_TASK_SETTINGS } = await import('../../../shared/core/task-settings')
    const before = services.taskSettings.settingsOf
    vi.spyOn(services.taskSettings, 'settingsOf').mockImplementation(c => ({ ...before(c), readIncoming: { ...DEFAULT_TASK_SETTINGS.readIncoming, allowed: false } }))
    expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.code).toBe('REMINDER_CANNOT_HEAR')
    vi.mocked(services.taskSettings.settingsOf).mockRestore()
    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    try { expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.code).toBe('REMINDER_CANNOT_CHECK') } finally { db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO) }
  })
})

describe('だれも押さない時', () => {
  it('回の時間が過ぎたら、送っていないことを本人だけに1度、アプリと外の両方で知らせる', async () => {
    const recordId = task('er-sakura')
    const id = await entrust(planOf(recordId))
    vi.setSystemTime(NOW + 4 * H)
    await services.serverClock.runOnce()
    await services.serverClock.runOnce()
    const [text, ...rest] = await bell()
    expect(rest).toEqual([])
    expect(text).toMatch(/^「貸し出したプロジェクター」：.*1回目の催促は送っていません。次の回は、その時間にもう一度確かめます。$/)
    expect(await bell('er-owner')).toEqual([])
    await settled()
    expect(dms()).toEqual([`ACB：${text}`])
    // Another member's row naming it says nothing to them.
    db.prepare("INSERT INTO notifications (id, company_id, user_id, kind, record_id, record_version, action, dedupe_key, created_at) SELECT 'er-copied', company_id, 'er-owner', kind, record_id, record_version, action, dedupe_key, created_at FROM notifications WHERE company_id = ? AND user_id = 'er-sakura' AND kind = 'entrusted_reminder'").run(CO)
    expect(await bell('er-owner')).toEqual([])
    // Stopped since: nothing is looked at again, so it no longer says so.
    await call('er-sakura', 'POST', `/entrusted-reminders/${id}/stop`)
    expect((await bell())[0]).not.toContain('もう一度確かめます')
    // What it was about is said only while its record is theirs to read.
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(new Date(NOW).toISOString(), CO, recordId)
    expect((await bell())[0]).toMatch(/1回目の催促は送っていません/)
    expect((await bell())[0]).not.toContain('プロジェクター')
  })

  it('記録の機能を止めている間も、過ぎた回は過ぎたことになる（つけ直した時に、古い回が動き出さない）', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    vi.setSystemTime(NOW + 4 * H)
    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    try { await services.serverClock.runOnce() } finally { db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO) }
    expect((await mine()).find(r => r.id === id).rounds.map((t: Json) => t.state)).toEqual(['skipped', 'waiting'])
    await call('er-sakura', 'POST', `/entrusted-reminders/${id}/stop`)
  })

  it('記録を読めなくなったら終わり、題を出さずに知らせる', async () => {
    const recordId = task('er-sakura')
    const id = await entrust(planOf(recordId))
    const before = await bell()
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(new Date(NOW).toISOString(), CO, recordId)
    services.entrustedReminders.sweep(CO)
    expect((await mine()).find(r => r.id === id)).toMatchObject({ endReason: 'record_gone', content: null, subject: null })
    const texts = await bell()
    expect(texts).toHaveLength(before.length + 1)
    const untitled = (all: string[]) => all.filter(t => !t.includes('プロジェクター')).length
    expect(untitled(texts)).toBe(untitled(before) + 1)
  })

  it('バックアップから戻した時は、全部が終わり、本人に知らせる', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    const before = (await bell()).length
    services.restorePause.pauseAfterRestore(CO)
    expect((await mine()).find(r => r.id === id).endReason).toBe('restored')
    expect(await bell()).toHaveLength(before + 1)
  })

  it('会社から外れた人の催促は、外す時に一緒に終わる', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    expect(services.companies.removeMember(member('er-owner', 'owner'), 'er-sakura').ok).toBe(true)
    expect(db.prepare('SELECT end_reason FROM entrusted_reminders WHERE company_id = ? AND id = ?').get(CO, id)).toEqual({ end_reason: 'owner_gone' })
  })
})
