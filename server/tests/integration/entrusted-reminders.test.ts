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
import { createFakeSlack, defaultSlackSeed, signEvent, type FakeSlack } from '../fakes/slack/fake-slack'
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
  for (const name of ['sakura', 'hayashi', 'kashiwagi', 'morishita']) seed.users.push({ id: `U0${name.toUpperCase()}`, email: `er-${name}@example.com`, teamId: 'T0DIV' })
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
  for (const [id, role] of [['er-owner', 'owner'], ['er-sakura', 'member'], ['er-hayashi', 'member'], ['er-kashiwagi', 'member'], ['er-morishita', 'member']]) {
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  fake.posted.length = 0
  for (const t of ['entrusted_reminders', 'notifications']) db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run(CO)
})

function task(by: string, more: Json = {}): string {
  const r = services.recordEngine.create(member(by), { kind: 'human' }, { type: 'task', title: '貸し出した備品', personal: true, fields: { assignee: by, due: '2026-12-10' }, ...more })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
const planOf = (recordId: string, more: Json = {}) => ({
  title: '貸し出したプロジェクター', recordId, subject: '貸出 77', subjectIn: null, watched: ['due'], onlyOne: false, waitHours: 20,
  steps: [{ number: 1, asks: 'all', chosen: null, name: '返却', people: [{ member: 'er-kashiwagi', seenAs: '柏木 みのり' }] }, { number: 2, asks: 'all', chosen: null, name: '点検', people: [{ member: 'er-morishita', seenAs: '森下 太一' }] }],
  times: [{ from: '2026-11-25T10:00', until: '2026-11-25T12:00' }, { from: '2026-11-26T10:00', until: '2026-11-26T12:00' }],
  texts: ['{相手}さん、{段}をお願いします。', '{相手}さん、{段}がまだのようです。'],
  ...more,
})
const only = (member: string) => ({ steps: [{ number: null, asks: 'all', chosen: null, name: '返却', people: [{ member, seenAs: 'だれか' }] }] })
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
    expect(shown.content).toMatchObject({ title: '貸し出したプロジェクター', people: [{ member: 'er-kashiwagi', name: 'kashiwagi' }, { member: 'er-morishita', name: 'morishita' }], watched: ['due'], timeZone: 'Asia/Tokyo' })
    expect(shown.rendered[1]).toEqual({ step: 1, member: 'er-morishita', texts: ['morishitaさん、点検をお願いします。', 'morishitaさん、点検がまだのようです。'] })
    expect(JSON.stringify(shown)).not.toMatch(/U0KASHIWAGI|@example|2026-12-10/)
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
    expect(await refused('er-sakura', planOf(own, only('someone@other.example')))).toEqual([409, 'REMINDER_NOT_COLLEAGUE'])
    expect(await refused('er-sakura', planOf(own, only('er-owner')))).toEqual([409, 'REMINDER_UNREACHABLE'])
    expect(await refused('er-sakura', planOf(own, { watched: ['no_such'] }))).toEqual([400, 'REMINDER_NO_SUCH_FIELD'])
    expect(await refused('er-sakura', planOf(own, { times: [] }))).toEqual([400, 'REMINDER_BAD_PLAN'])
    expect(await refused('er-sakura', planOf(own, { ...only('er-kashiwagi'), onlyOne: true }))).toEqual([409, 'REMINDER_NOT_ONLY_ONE'])
    // Nothing may go out in their name: nothing connected, or connected to read only.
    expect(await refused('er-kashiwagi', planOf(task('er-kashiwagi'), only('er-sakura')))).toEqual([409, 'REMINDER_NOT_ALLOWED'])
    expect(await refused('er-hayashi', planOf(task('er-hayashi')))).toEqual([409, 'REMINDER_NOT_ALLOWED'])
    expect((await call('er-sakura', 'POST', '/entrusted-reminders', { plan: planOf(own), shownHash: 'another', pressId: 'press-x-abcdef' })).json.code).toBe('REMINDER_CHANGED')
    expect((await call(null, 'GET', '/entrusted-reminders')).status).toBe(401)
  })

  it('会社が「受信を読む」を許していなければ任せられない。記録の機能を止めている間も', async () => {
    const recordId = task('er-sakura')
    const { DEFAULT_TASK_SETTINGS } = await import('../../../shared/core/task-settings')
    const before = services.taskSettings.settingsOf
    vi.spyOn(services.taskSettings, 'settingsOf').mockImplementation(c => ({ ...before(c), readIncoming: { ...DEFAULT_TASK_SETTINGS.readIncoming, allowed: false } }))
    expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.code).toBe('REMINDER_HEARING_OFF')
    vi.mocked(services.taskSettings.settingsOf).mockRestore()
    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    try { expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.code).toBe('REMINDER_CANNOT_CHECK') } finally { db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO) }
  })
})

describe('見に行った答えで送る', () => {
  const seen = (step: string | null, name: string | null) => ({ subject: '貸出 77', standing: { is: 'waiting', turn: { is: 'read', now: [{ number: null, step, people: name === null ? null : [name] }], route: null } } })
  async function look(id: string, body: Json, by = 'er-sakura') {
    const started = await call(by, 'POST', `/entrusted-reminders/${id}/looks`)
    if (started.status !== 200) return started.status
    const r = await call(by, 'POST', `/entrusted-reminders/${id}/looks/${started.json.data.lookId}/answer`, body)
    return r.status === 200 ? r.json.data : r.status
  }
  const sent = () => fake.posted.filter(p => p.by === 'U0SAKURA').map(p => [p.channel, p.text])
  /** `from` writes in a one-to-one conversation; Slack lists `listed` alone, whoever of the two it is. */
  async function writes(from: string, channel: string, listed: string) {
    const body = JSON.stringify({ type: 'event_callback', team_id: 'T0DIV', event_id: `Ev${++presses}${from}`, event: { type: 'message', channel_type: 'im', channel, user: from, text: '確かめます', ts: `${Math.floor(Date.now() / 1000)}.00000${presses % 10}` }, authorizations: [{ user_id: listed, team_id: 'T0DIV' }] })
    const at = Math.floor(Date.now() / 1000)
    expect((await services.slackEvents.receive(CO, { timestamp: String(at), signature: signEvent(fake.seed.apps[0].signingSecret, at, body) }, body)).status).toBe(200)
  }

  it('番の人に、本人の名前で、見せた文が1通だけ届く。番が移れば次の人へ。済んだら止まり、本人に知らせる', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    expect(await look(id, seen('返却', '柏木 みのり'))).toEqual({ is: 'held', why: 'not_now' })
    vi.setSystemTime(NOW + H)
    expect(await look(id, seen('返却', '柏木 みのり'))).toEqual({ is: 'sends', sends: [{ to: 'er-kashiwagi', state: 'sent' }], held: [] })
    expect(await look(id, seen('返却', '柏木 みのり'))).toEqual({ is: 'held', why: 'not_now' })
    vi.setSystemTime(NOW + 4 * H)
    expect(await look(id, seen('点検', '森下 太一'))).toEqual({ is: 'held', why: 'not_now' })
    vi.setSystemTime(NOW + 25 * H)
    expect(await look(id, seen('点検', null))).toEqual({ is: 'sends', sends: [{ to: 'er-morishita', state: 'sent' }], held: [] })
    expect(sent()).toEqual([['U0KASHIWAGI', 'kashiwagiさん、返却をお願いします。'], ['U0MORISHITA', 'morishitaさん、点検をお願いします。']])
  })

  it('読み方を固定した催促は、同じ読み方を名乗る見に行きと答えだけが通る', async () => {
    const reading = `sha256:${'c'.repeat(64)}`
    const id = await entrust(planOf(task('er-sakura'), { reading, site: 'site.example' }))
    vi.setSystemTime(NOW + H)
    const begin = (body?: Json) => call('er-sakura', 'POST', `/entrusted-reminders/${id}/looks`, body)
    // As an app that knows no reading asks.
    for (const body of [undefined, {}]) expect((await begin(body)).json.code).toBe('REMINDER_OTHER_READING')
    const lookId = (await begin({ reading })).json.data.lookId
    const answer = (body: Json) => call('er-sakura', 'POST', `/entrusted-reminders/${id}/looks/${lookId}/answer`, body)
    expect((await answer(seen('返却', '柏木 みのり'))).json.code).toBe('REMINDER_OTHER_READING')
    expect(sent()).toEqual([])
    expect((await answer({ ...seen('返却', '柏木 みのり'), reading })).json.data.is).toBe('sends')
    // A second device, with its own やること: the same thing is not entrusted twice.
    const plan = planOf(task('er-sakura'), { reading, site: 'site.example' })
    const second = await call('er-sakura', 'POST', '/entrusted-reminders-preview', plan)
    expect([second.status, second.json.code]).toEqual([409, 'REMINDER_SAME_THING'])
    // Asked before a やること is made: only shown, never entrusted without one.
    const unmade = { ...planOf('', { reading, site: 'other.example' }), watched: [] }
    expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', unmade)).status).toBe(200)
    expect((await call('er-sakura', 'POST', '/entrusted-reminders', { plan: unmade, shownHash: 'sha256:x', pressId: 'press-unmade' })).status).toBe(400)
  })

  it('済んだ・差し戻しと分かれば、送らずに終わる', async () => {
    for (const is of ['done', 'cannot_go_on']) {
      vi.setSystemTime(NOW)
      const id = await entrust(planOf(task('er-sakura')))
      vi.setSystemTime(NOW + H)
      expect(await look(id, { subject: '貸出 77', standing: { is, said: '戻った' } })).toEqual({ is: 'ended', why: is })
      expect(await look(id, seen('返却', '柏木 みのり'))).toBe(404)
      expect((await bell())[0]).toContain('戻った')
    }
    expect(sent()).toEqual([])
  })

  it('ほかの人は見た答えを出せず、形の違う答えや、番の人が多すぎる答えは受け取らない', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    vi.setSystemTime(NOW + H)
    expect(await look(id, seen('返却', '柏木 みのり'), 'er-owner')).toBe(404)
    expect(await look(id, { subject: '貸出 77', standing: { is: 'approved' } })).toBe(400)
    expect(await look(id, { subject: '貸出 77', standing: { is: 'waiting', turn: { is: 'read', now: [{ name: '柏木 みのり' }], route: null } } })).toBe(400)
    expect(await look(id, { subject: '貸出 77', standing: { is: 'waiting' } })).toBe(400)
    expect(sent()).toEqual([])
    await call('er-sakura', 'POST', `/entrusted-reminders/${id}/stop`)
    expect(await look(id, seen('返却', '柏木 みのり'))).toBe(404)
  })

  it.each([['催促した側', 'U0SAKURA'], ['返事をした側', 'U0KASHIWAGI']])('催促した相手から DM が来たら、Slack が%sだけを載せても、その人への催促だけが止まり、本人に知らせる。ほかの DM では止まらない', async (_, listed) => {
    const id = await entrust(planOf(task('er-sakura')))
    const quiet = async () => (await mine()).find(r => r.id === id).people.map((p: Json) => p.quiet?.why ?? null)
    vi.setSystemTime(NOW + H)
    await look(id, seen('返却', '柏木 みのり'))
    const conversation = 'D0KASHIWAGI'
    await writes('U0SAKURA', conversation, listed)
    await writes('U0MORISHITA', 'D0MORISHITA', 'U0SAKURA')
    await writes('U0KASHIWAGI', 'D0ELSEWHERE', 'U0KASHIWAGI')
    expect(await quiet()).toEqual([null, null])
    // 受信を読む is off for them: that this person wrote is all that is used, and nothing of it is kept.
    expect((await services.workSwitches.my(member('er-sakura'))).readIncoming.on).toBe(false)
    await writes('U0KASHIWAGI', conversation, listed)
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type LIKE '%interaction%'").get(CO)).toEqual({ n: 0 })
    expect(await quiet()).toEqual(['replied', null])
    expect((await bell())[0]).toBe('「貸し出したプロジェクター」：kashiwagiさんから連絡が来たので、kashiwagiさんへの催促だけを止めました。ほかの人への催促は続きます。')
    vi.setSystemTime(NOW + 25 * H)
    expect(await look(id, seen('返却', '柏木 みのり'))).toEqual({ is: 'held', why: 'quiet' })
    expect(sent()).toHaveLength(1)
  })

  it('一部だけ見える記録からは任せられず、任せたあとでそうなれば終わる', async () => {
    const recordId = task('er-sakura')
    const id = await entrust(planOf(recordId))
    const real = services.records.detailNow
    vi.spyOn(services.records, 'detailNow').mockImplementation((m, r) => { const d = real(m, r); return d.ok ? { ...d, value: { ...d.value, record: { ...d.value.record, reduced: true } } } : d })
    try {
      expect((await call('er-sakura', 'POST', '/entrusted-reminders-preview', planOf(recordId))).json.code).toBe('REMINDER_NO_RECORD')
      services.entrustedReminders.sweep(CO)
    } finally { vi.mocked(services.records.detailNow).mockRestore() }
    expect((await mine()).find(r => r.id === id).endReason).toBe('record_gone')
  })

  it('本人が送る許可を取り下げたら、送らずに終わる', async () => {
    const id = await entrust(planOf(task('er-sakura')))
    vi.setSystemTime(NOW + H)
    const off = await services.slackConnector.setFeature(member('er-sakura'), { feature: 'reply', on: false })
    expect(off.ok, JSON.stringify(off)).toBe(true)
    try { expect(await look(id, seen('返却', '柏木 みのり'))).toEqual({ is: 'ended', why: 'not_allowed' }) } finally { await services.slackConnector.setFeature(member('er-sakura'), { feature: 'reply', on: true }) }
    expect(sent()).toEqual([])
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
    expect((await mine()).find(r => r.id === id).rounds.map((t: Json) => t.state)).toEqual(['over', 'waiting'])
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
