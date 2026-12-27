/**
 * A business plugin's step started once all that belongs to a record is over (`when: { all_settled }`), from the records as
 * people change them to the run on its person's PC — the composition's own wiring, with two businesses that have nothing in
 * common (quotes asked of shops, one person's; the checks before a shop opens, each corner another person's): what differs
 * is the declaration in their fixture folders, no code.
 *
 * Guards (each mutation-checked):
 * - it starts when at least one belongs to the record, none is unfinished and the record waits for it: given up counts as
 *   over, more added or one reopened before it begins puts it back to waiting, one removed is not waited for;
 * - once each time an action brought the record there: two finished at once, two looks, a change taken back never start it
 *   twice; a person bringing the record back by an action does; what waited before the business was in never starts by itself;
 * - its run reads the record and what belongs to it, writes on the record alone and makes nothing;
 * - all who read the record read every one of those, or it does not start, and stops, also inside a write; who does not read
 *   them all hears nothing;
 * - an app that does not know this kind is never given one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpSync, readdirSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ss-co'
const FIXTURES = join(__dirname, '../fixtures/plugins-settled')
const owner = { companyId: CO, userId: 'ss-owner', role: 'owner' }
const mika = { companyId: CO, userId: 'ss-mika', role: 'member' }
const ren = { companyId: CO, userId: 'ss-ren', role: 'member' }
const HOUR = 3_600_000
const START = Date.UTC(2026, 11, 1, 1, 0, 0)

const QUOTES = { plugin: 'settled-quotes', step: 'compare', parent: 'request', child: 'quote', by: 'request', done: 'receive', off: 'give_up', write: 'write_comparison', field: 'comparison', enter: 'start_collecting' as string | null }
const OPENING = { plugin: 'settled-opening', step: 'gather', parent: 'opening', child: 'corner_check', by: 'opening_day', done: 'pass', off: 'skip', write: 'note_repairs', field: 'repairs', enter: null as string | null }
type Case = typeof QUOTES

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, app: any
let n = 0
const ts = () => new Date().toISOString()
const at = (ms: number) => vi.setSystemTime(ms)
const later = (ms = 60_000) => at(Date.now() + ms)
async function call(user: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  currentUser.id = user
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const co = (path: string) => `/api/companies/${CO}${path}`
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
const stateOf = (id: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).state as string
async function act(id: string, action: string, args: Json = {}, user = mika.userId) {
  later(1000)
  const r = await call(user, 'POST', co(`/records/item/${id}/actions/${action}`), { expectedVersion: versionOf(id), args })
  expect(r.status, `${action} ${JSON.stringify(r.body)}`).toBe(200)
}
async function undo(id: string, version: number, user = mika.userId) {
  later(1000)
  const r = await call(user, 'POST', co(`/records/item/${id}/undo`), { version, expectedVersion: versionOf(id) })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}
async function made(type: string, fields: Json) {
  later(1000)
  const r = await services.recordEngine.create(owner, { kind: 'human' }, { type, title: `見本 ${++n}`, fields })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id as string
}
const child = (x: Case, parent: string, assignee: string | null = mika.userId) => made(x.child, { [x.by]: parent, ...(assignee ? { assignee } : {}) })
/** A record waiting for `count` of its own. */
async function waiting(x: Case, count: number, assignee: string | null = mika.userId) {
  const parent = await made(x.parent, assignee ? { assignee } : {})
  const own: string[] = []
  for (let i = 0; i < count; i++) own.push(await child(x, parent))
  if (x.enter) await act(parent, x.enter, {}, assignee ?? owner.userId)
  return { parent, own }
}
const sweep = () => { later(); return services.stepArrivals.sweep(CO) as number }
const rows = () => db.prepare('SELECT * FROM step_arrivals WHERE company_id = ? ORDER BY rowid').all(CO) as Json[]
const waits = () => (rows()).map(r => [r.record_id, r.state])
const listed = async (user = mika.userId) => (await call(user, 'GET', co('/me/plugin-step-turns'))).body.data as Json
const settledOf = async (user = mika.userId) => (await listed(user)).settled as Json[]
const remove = (id: string) => db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(ts(), CO, id)
const alone = (id: string, user: string) => db.prepare('UPDATE records SET folder = NULL, personal_owner = ? WHERE company_id = ? AND id = ?').run(user, CO, id)
const noticesOf = (user: string) => (db.prepare("SELECT dedupe_key FROM notifications WHERE company_id = ? AND user_id = ? AND kind = 'step_not_started' ORDER BY rowid").all(CO, user) as Json[]).map(r => (r.dedupe_key as string).split(':')[1])
const claim = (user: string, arrivalId: string) => call(user, 'POST', co('/step-arrival-claims'), { arrivalId, deviceId: 'device-ss-0001', conversationId: `conv-ss-${arrivalId}` })
async function begin(parent: string) {
  sweep()
  const row = rows().find(r => r.record_id === parent && r.state === 'waiting')
  expect(row).toBeTruthy()
  const claimed = await claim(mika.userId, row.id)
  expect(claimed.status, JSON.stringify(claimed.body)).toBe(201)
  const run = claimed.body.data.run
  const token = await call(mika.userId, 'POST', co('/me/record-tokens'), { conversationId: `conv-ss-${row.id}`, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: run.generation } })
  expect(token.status, JSON.stringify(token.body)).toBe(201)
  const ai = (method: string, path: string, body?: unknown) => call('nobody', method, `/api/records-ai${path}`, body, { Authorization: `Bearer ${token.body.data.token}`, 'Idempotency-Key': `ss-${++n}` })
  const write = (x: Case, text = '3社のうち2社が受け取り、1社は辞退') => ai('POST', `/item/${parent}/actions/${x.write}`, { expectedVersion: versionOf(parent), args: { [x.field]: text } })
  return { id: row.id as string, run, ai, write }
}
const finish = (b: Json, outcome: Json = { outcome: 'done' }) => call(mika.userId, 'POST', co(`/ai-runs/${b.run.id}/finish`), { generation: b.run.generation, ...outcome })
const found = async (b: Json, body: Json = {}) => { const r = await b.ai('POST', '/query', body); return r.status === 200 ? (r.body.data.records as Json[]).map(x => x.id as string).sort() : r.body }

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  const shelfDir = makeTempDir('acb-ss-shelf-')
  for (const id of readdirSync(FIXTURES)) cpSync(join(FIXTURES, id), join(shelfDir, `${id}@1.0.0`), { recursive: true })
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded.sort(), JSON.stringify(loaded.refused)).toEqual(readdirSync(FIXTURES).map(id => `${id}@1.0.0`).sort())
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, ts(), ts())
  ensureCompanyScope(db, CO)
  for (const m of [owner, mika, ren]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const id of readdirSync(FIXTURES)) {
    const put = await services.plugins.install(owner, id, { version: '1.0.0', keyId: null })
    expect(put.ok, JSON.stringify(put)).toBe(true)
    expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok).toBe(true)
  }
})
let day = 0
beforeEach(() => {
  at(START + ++day * 24 * HOUR)
  db.prepare('DELETE FROM step_arrivals').run()
  db.prepare("UPDATE records SET removed_at = ? WHERE type IN ('request', 'quote', 'opening', 'corner_check')").run(ts())
  db.prepare("DELETE FROM notifications WHERE kind = 'step_not_started'").run()
})
afterEach(() => { currentUser.id = null })
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('when it starts', () => {
  for (const x of [QUOTES, OPENING] as Case[]) {
    it(`${x.plugin}: once the last of its own is over, for its assignee, once; the result is written on the record`, async () => {
      const { parent, own } = await waiting(x, 3)
      await act(own[0], x.done); await act(own[1], x.off)
      expect([sweep(), waits(), await settledOf()]).toEqual([0, [], []])
      await act(own[2], x.done)
      expect([sweep(), sweep(), waits()]).toEqual([1, 0, [[parent, 'waiting']]])
      const answer = await listed()
      // Under a key of its own: an app that knows only `arrivals` is given nothing.
      expect([answer.arrivals, answer.settled.map((t: Json) => [t.recordId, t.pluginId, t.step]), await settledOf(ren.userId)]).toEqual([[], [[parent, x.plugin, x.step]], []])
      const b = await begin(parent)
      const written = await b.write(x)
      expect(written.status, JSON.stringify(written.body)).toBe(200)
      expect((await finish(b)).status).toBe(200)
      expect([sweep(), waits(), await settledOf()]).toEqual([0, [[parent, 'done']], []])
    })
  }

  it('none of its own, or a record that does not wait: never', async () => {
    await waiting(QUOTES, 0)
    const early = await made('request', { assignee: mika.userId })
    await act(await child(QUOTES, early), 'receive')
    expect([sweep(), waits()]).toEqual([0, []])
    await act(early, 'start_collecting')
    expect([sweep(), waits()]).toEqual([1, [[early, 'waiting']]])
  })

  it('before it begins: one more, or one asked again, puts it back to waiting; one removed is not waited for; all given up starts it', async () => {
    const { parent, own } = await waiting(QUOTES, 2)
    for (const id of own) await act(id, 'give_up')
    expect([sweep(), waits()]).toEqual([1, [[parent, 'waiting']]])
    const more = await child(QUOTES, parent)
    // Not listed the moment it is not so, before any look.
    expect(await settledOf()).toEqual([])
    expect([sweep(), waits()]).toEqual([0, []])
    remove(more)
    expect([sweep(), waits()]).toEqual([1, [[parent, 'waiting']]])
    await act(own[0], 'reopen')
    expect([sweep(), waits()]).toEqual([0, []])
    await act(own[0], 'decline')
    expect([sweep(), waits()]).toEqual([1, [[parent, 'waiting']]])
    for (const id of own) remove(id)
    expect([sweep(), waits()]).toEqual([0, []])
  })

  it('the record leaves the state before it begins: nothing is left of it, and nobody is told', async () => {
    const { parent, own } = await waiting(QUOTES, 1)
    await act(own[0], 'receive')
    sweep()
    await act(parent, 'back')
    expect([sweep(), waits(), noticesOf(mika.userId)]).toEqual([0, [], []])
  })

  it('the claim asks again: one reopened since the list is not begun', async () => {
    const { own } = await waiting(QUOTES, 1)
    await act(own[0], 'receive')
    sweep()
    const id = rows()[0].id
    await act(own[0], 'reopen')
    expect((await claim(mika.userId, id)).status).toBe(404)
    expect(waits()).toEqual([])
  })

  it('no assignee waits for one; the record is found however many belong to it', async () => {
    const { parent, own } = await waiting(OPENING, 1, null)
    await act(own[0], 'pass')
    sweep()
    expect([waits(), await settledOf()]).toEqual([[[parent, 'waiting']], []])
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(mika.userId, CO, parent)
    expect((await settledOf()).map(t => t.recordId)).toEqual([parent])
    // One unfinished among 2,001 is seen.
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Json[]).map(c => c.name as string)
    const copy = (t: string, key: string) => db.prepare(`INSERT INTO ${t} (${cols(t).join(', ')}) SELECT ${cols(t).map(c => (c === key ? '?' : c)).join(', ')} FROM ${t} WHERE company_id = ? AND ${key} = ?`)
    const [record, state] = [copy('records', 'id'), copy('record_state', 'record_id')]
    db.transaction(() => { for (let i = 0; i < 2000; i++) { const id = `corner_check-${String(i).padStart(12, '0')}`; record.run(id, CO, own[0]); state.run(id, CO, own[0]) } })()
    expect((await settledOf()).length).toBe(1)
    db.prepare("UPDATE record_state SET state = 'open' WHERE record_id = 'corner_check-000000001234'").run()
    expect(await settledOf()).toEqual([])
  })
})

describe('once each time it comes to wait', () => {
  it('a change taken back is not a new time, begun or not; an action that brings it back is', async () => {
    const { parent, own } = await waiting(QUOTES, 1)
    await act(own[0], 'receive')
    // Before it begins: back to preparing, and that taken back. It starts, by the time it first came to wait.
    await act(parent, 'back')
    await undo(parent, versionOf(parent))
    const b = await begin(parent)
    expect((await b.write(QUOTES)).status).toBe(200)
    expect((await finish(b)).status).toBe(200)
    expect(stateOf(parent)).toBe('choosing')
    // What its AI wrote, taken back: it waits again, as it did — never once more.
    await undo(parent, versionOf(parent))
    expect([stateOf(parent), sweep(), rows().length]).toEqual(['collecting', 0, 1])
    await act(parent, 'back')
    await act(parent, 'start_collecting')
    expect([sweep(), rows().map(r => r.state)]).toEqual([1, ['done', 'waiting']])
  })

  it('what waited before the business was in never starts by itself: its assignee is told once, with how many they still have', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await waiting(OPENING, 1)
    await act(own[0], 'pass')
    later()
    for (const enabled of [false, true]) expect((await services.plugins.setEnabled(owner, OPENING.plugin, { enabled })).ok).toBe(true)
    expect([sweep(), sweep(), waits(), noticesOf(mika.userId), noticesOf(ren.userId)]).toEqual([0, 0, [], ['before'], []])
    const text = async () => ((await call(mika.userId, 'GET', co('/me/notifications'))).body.data.items as Json[]).filter(i => i.kind === 'step_not_started').map(i => i.text)
    expect((await text())[0]).toContain('2 件')
    await act(parent, 'open')
    expect((await text())[0]).toContain('1 件')
    // One that comes to wait from now on does.
    const next = await waiting(OPENING, 1)
    await act(next.own[0], 'pass')
    expect([sweep(), waits()]).toEqual([1, [[next.parent, 'waiting']]])
  })
})

describe('its run', () => {
  it('reads the record and what belongs to it, nothing else; writes on the record alone; makes nothing', async () => {
    const { parent, own } = await waiting(QUOTES, 2)
    const other = await waiting(QUOTES, 1)
    // Points at it, and does not belong to it.
    const next = await made('request', { assignee: mika.userId, last_time: parent })
    for (const id of own) await act(id, 'receive')
    const b = await begin(parent)
    expect(await found(b)).toEqual([parent, ...own].sort())
    expect(await found(b, { type: 'quote', ids: [...own, ...other.own] })).toEqual([...own].sort())
    for (const id of [parent, ...own]) expect((await b.ai('GET', `/item/${id}`)).status).toBe(200)
    const none = (await b.ai('GET', '/item/quote-000000000000')).body
    for (const id of [next, other.parent, ...other.own]) expect((await b.ai('GET', `/item/${id}`)).body).toEqual(none)
    expect((await b.ai('GET', '/arrival')).status).toBe(403)
    expect((await b.ai('POST', `/item/${own[0]}/actions/reopen`, { expectedVersion: versionOf(own[0]), args: {} })).status).toBe(403)
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n
    const before = count()
    for (const [path, body] of [['/item', { type: 'task', title: 'x' }], ['/item', { type: 'quote', title: 'x', fields: { request: parent } }], ['/decisions', { title: 'x', why: 'x' }], ['/outbound', { subject: 'x', body: 'x' }]] as const) {
      expect((await b.ai('POST', path, body)).status, path).toBe(403)
    }
    expect(count()).toBe(before)
    expect((await b.ai('POST', `/item/${parent}/file-links`, { path: '現場/x.md' })).body.code).toBe('NOT_IN_STEP')
  })

  it('begun, more that come or are asked again do not stop it, and it is not begun again', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    const b = await begin(parent)
    const more = await child(OPENING, parent)
    expect([sweep(), (await b.write(OPENING)).status]).toEqual([0, 200])
    expect((await finish(b)).status).toBe(200)
    await act(more, 'pass')
    expect([sweep(), rows().map(r => r.state)]).toEqual([0, ['done']])
  })

  for (const [what, change, reason] of [
    ['a person moved the record on', (p: string) => act(p, 'open'), 'RECORD_CHANGED'],
    ['the assignee changed', async (p: string) => { db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE record_id = ?").run(ren.userId, p) }, 'ASSIGNEE_CHANGED'],
    ['one it may have read was removed', async (_: string, own: string[]) => { later(1000); remove(own[0]) }, 'READERS_CHANGED'],
    ['one is not read by all who read the record any more', async (_: string, own: string[]) => { alone(own[0], mika.userId) }, 'READERS_CHANGED'],
  ] as Array<[string, (parent: string, own: string[]) => Promise<void>, string]>) {
    it(`stops, a write too, once ${what}`, async () => {
      const { parent, own } = await waiting(OPENING, 2)
      for (const id of own) await act(id, 'pass')
      const b = await begin(parent)
      await change(parent, own)
      const run = { id: b.run.id, subject: { kind: 'step-arrival', id: b.id } }
      expect(services.stepArrivals.runSubjects.writeRefusal(mika, run)).not.toBeNull()
      expect((await b.write(OPENING)).status).toBeGreaterThanOrEqual(400)
      expect(rows().map(r => [r.state, r.reason])).toEqual([['stopped', reason]])
      expect(JSON.parse((db.prepare('SELECT fields FROM record_state WHERE record_id = ?').get(parent) as Json).fields).repairs ?? null).toBeNull()
      expect([sweep(), rows().length]).toEqual([0, 1])
    })
  }
})

describe('who reads what it is made of', () => {
  it('one that not everyone who reads the record reads: it does not start, and only an assignee who reads them all is told', async () => {
    const { own } = await waiting(OPENING, 2)
    for (const id of own) await act(id, 'pass')
    alone(own[0], mika.userId)
    expect([sweep(), waits(), await settledOf(), noticesOf(mika.userId)]).toEqual([0, [], [], ['unread']])
    db.prepare("DELETE FROM notifications WHERE kind = 'step_not_started'").run()
    alone(own[0], ren.userId)
    expect([sweep(), waits(), noticesOf(mika.userId), noticesOf(ren.userId)]).toEqual([0, [], [], []])
    const counted = (await call(owner.userId, 'GET', co(`/plugins/${OPENING.plugin}/step-arrivals`))).body.data
    expect(counted.stopped).toEqual([])
  })

  it('that it did not start is asked again as it is read: said to who reads them all still, while there is something left to do', async () => {
    const { parent, own } = await waiting(OPENING, 2)
    for (const id of own) await act(id, 'pass')
    alone(own[0], mika.userId)
    sweep()
    const text = async () => ((await call(mika.userId, 'GET', co('/me/notifications'))).body.data.items as Json[]).filter(i => i.kind === 'step_not_started').map(i => i.text)
    expect((await text())[0]).toContain('見られない人がいる')
    // Read later, when she does not read one herself any more, or there is nothing left to do: not said.
    alone(own[1], ren.userId)
    expect((await text()).join()).not.toContain('見られない人がいる')
    alone(own[1], mika.userId)
    await act(parent, 'open')
    expect((await text()).join()).not.toContain('見られない人がいる')
  })

  it('put away after the look: not listed any more', async () => {
    const { own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    expect([sweep(), (await settledOf()).length]).toEqual([1, 1])
    alone(own[0], ren.userId)
    expect(await settledOf()).toEqual([])
  })

  it('all its person\'s alone: it starts', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    alone(own[0], mika.userId); alone(parent, mika.userId)
    expect([sweep(), (await settledOf()).map(t => t.recordId)]).toEqual([1, [parent]])
  })
})

it('a failing part for the outside does not keep it from starting', async () => {
  const { createServerClock } = await import('../../src/services/server-clock')
  const swept: string[] = []
  const clock = createServerClock({ companyIds: () => [CO], routeOutsideEvents: async () => { throw new Error('outside') }, sweepStepArrivals: (c: string) => { swept.push(c); return 0 }, yieldNow: async () => {}, log: () => {} } as never)
  // The failure itself is still said.
  expect([(await clock.runOnce()).failedCompanies, swept]).toEqual([1, [CO]])
})
