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
 * - an app that does not know this kind is never given one;
 * - one that does not begin is not left in silence: a day later its assignee, or with none those who may give it one, is told
 *   once, and only who reads all of it; nobody hears of it for being the assignee of what belongs to it;
 * - a person who does the step's work on the record themselves is not written over: not begun, or stopped, unless they take it back;
 * - what an older server ended because it did not know the kind is taken up again; a new version of the business that starts
 *   the step alike goes on with what waited, one that starts it otherwise does not;
 * - what belongs to the records is looked up once for all of a step's, however many wait.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { stepAsks } from '../helpers/step-asks'
import { CHILDREN_AT_MOST } from '../../src/services/plugins/step-settled'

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
const textsOf = async (user = mika.userId) => ((await call(user, 'GET', co('/me/notifications'))).body.data.items as Json[]).filter(i => i.kind === 'step_not_started').map(i => i.text as string)
const assign = (id: string, user: string | null) => db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(user, CO, id)
const countsOf = async (x: Case) => (await call(owner.userId, 'GET', co(`/plugins/${x.plugin}/step-arrivals`))).body.data as Json
/** How often what belongs to the records was looked up meanwhile. */
async function lookups(run: () => unknown): Promise<number> {
  const spy = vi.spyOn(db, 'prepare')
  try { await run(); return spy.mock.calls.filter(([sql]) => String(sql).includes('json_group_array(c.id)')).length } finally { spy.mockRestore() }
}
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
  // Two later versions of the quotes: one that starts its step alike, one that starts it in another state.
  for (const [version, from, to] of [['1.1.0', '見積もりを比べる', '見積もりを並べる'], ['1.2.0', 'state: collecting', 'state: preparing']]) {
    const dir = join(shelfDir, `${QUOTES.plugin}@${version}`)
    cpSync(join(FIXTURES, QUOTES.plugin), dir, { recursive: true })
    const manifest = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
    expect(manifest).toContain(from)
    writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('version: 1.0.0', `version: ${version}`).replace(from, to))
  }
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded.sort(), JSON.stringify(loaded.refused)).toEqual([...readdirSync(FIXTURES).map(id => `${id}@1.0.0`), `${QUOTES.plugin}@1.1.0`, `${QUOTES.plugin}@1.2.0`].sort())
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

  it('what the door found is not kept for what is asked later', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    const b = await begin(parent)
    const run = { id: b.run.id, step: `${OPENING.plugin}__${OPENING.step}`, subject: { kind: 'step-arrival', id: b.id } }
    const { runSubjects } = services.stepArrivals
    const asked = () => runSubjects.routeRefusal(mika, run, 'POST /query', {})
    expect([asked(), [...runSubjects.recordsWithin(mika, run)].sort()]).toEqual([null, [parent, own[0]].sort()])
    await Promise.resolve()
    const more = await child(OPENING, parent)
    expect([...runSubjects.recordsWithin(mika, run)]).toContain(more)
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
    // He reads them all and does one of the checks: the record is still not his to go on with.
    alone(own[0], ren.userId); assign(own[1], ren.userId)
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

describe('its AI asks a person', () => {
  it.each([['quotes', QUOTES], ['an opening', OPENING]] as const)('%s: it goes on once with the answer, from its own records as they are then; done by its person meanwhile, nobody is asked', async (_, x) => {
    const q = stepAsks({ call, db, company: CO, to: ren.userId })
    const { parent, own } = await waiting(x, 2)
    for (const id of own) await act(id, x.done)
    const b = await begin(parent)
    const asked = await q.ask(mika.userId, b.run)
    expect(asked.status).toBe(201)
    await q.press(mika.userId, asked.id)
    later(50 * HOUR)
    day += 3
    sweep()
    expect(await settledOf()).toEqual([])
    expect(await q.answer(asked.id, '去年と同じでよいです')).toBe(true)
    expect(await settledOf()).toMatchObject([{ arrivalId: b.id, recordId: parent, goesOnFrom: expect.any(String) }])
    const on = await q.claim(mika.userId, b.id)
    expect(on).toMatchObject({ status: 200, body: { data: { run: { id: b.run.id, generation: 2 }, continues: { answers: [{ answer: '去年と同じでよいです' }] } } } })
    // Asked once more, and its person writes it themselves.
    const again = await q.ask(mika.userId, on.body.data.run)
    await q.press(mika.userId, again.id)
    await act(parent, x.write, { [x.field]: '自分でまとめた' })
    expect([await q.withThem(), waits().find(w => w[0] === parent)?.[1], await settledOf()]).toEqual([[], 'stopped', []])
  })
})

describe('done by a person meanwhile', () => {
  const byHand = async (parent: string, text = '自分でまとめた') => act(parent, OPENING.write, { [OPENING.field]: text })
  const written = (parent: string) => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE record_id = ?').get(parent) as Json).fields).repairs

  it('told that it has not begun, its assignee writes it: it does not begin over that, whatever is turned on later; taken back, it may', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    sweep(); later(25 * HOUR); sweep()
    expect([noticesOf(mika.userId), (await textsOf()).length]).toEqual([['unbegun'], 1])
    const id = rows()[0].id
    await byHand(parent)
    // At once, before any look.
    expect([await textsOf(), await settledOf(), (await claim(mika.userId, id)).status]).toEqual([[], [], 404])
    expect([sweep(), waits(), written(parent)]).toEqual([0, [], '自分でまとめた'])
    await undo(parent, versionOf(parent))
    expect([sweep(), waits()]).toEqual([1, [[parent, 'waiting']]])
    await byHand(parent)
    expect([sweep(), waits()]).toEqual([0, []])
    // A new time it waits is a new one.
    await act(parent, 'open'); await act(parent, 'check_again')
    expect([sweep(), waits()]).toEqual([1, [[parent, 'waiting']]])
  })

  it('while its run is at work: the run stops, and does not write over it', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    const b = await begin(parent)
    await byHand(parent)
    expect((await b.write(OPENING, 'AI がまとめた')).status).toBeGreaterThanOrEqual(400)
    expect([written(parent), rows().map(x => [x.state, x.reason]), noticesOf(mika.userId)]).toEqual(['自分でまとめた', [['stopped', 'RECORD_CHANGED']], []])
  })

  it('its AI could not finish and its assignee did: nothing is left to say', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    expect((await finish(await begin(parent), { outcome: 'failed', failure: { class: 'bad-input' } })).status).toBe(200)
    expect((await textsOf()).length).toBe(1)
    await byHand(parent)
    expect(await textsOf()).toEqual([])
  })
})

describe('one that does not begin, or stops', () => {
  it('a day after it could have begun its assignee is told, once, by name; not any more once it is begun', async () => {
    const { parent, own } = await waiting(OPENING, 2)
    for (const id of own) await act(id, 'pass')
    assign(own[1], ren.userId)
    sweep()
    later(23 * HOUR)
    expect([sweep(), noticesOf(mika.userId)]).toEqual([0, []])
    later(2 * HOUR); sweep()
    later(48 * HOUR); sweep()
    // Never whoever has only one of its own.
    expect([noticesOf(mika.userId), noticesOf(ren.userId), noticesOf(owner.userId)]).toEqual([['unbegun'], [], []])
    const [text] = await textsOf()
    for (const said of [`「開店の準備：見本 ${n - 2}」`, 'まだ始まっていません', 'ご自分で進められます']) expect(text).toContain(said)
    await begin(parent)
    later(48 * HOUR); sweep()
    expect(noticesOf(mika.userId).length).toBe(1)
    expect((await textsOf()).join('')).toBe('')
  })

  for (const [what, assignee] of [['no assignee', null], ['an assignee who left', 'ss-gone']] as const) {
    it(`${what}: an owner or admin who reads all of it is told, once, to give it one; nobody when none of them does`, async () => {
      const { parent, own } = await waiting(OPENING, 1)
      const hidden = await waiting(OPENING, 1)
      for (const id of [...own, ...hidden.own]) await act(id, 'pass')
      assign(parent, assignee); assign(hidden.parent, assignee)
      alone(hidden.own[0], mika.userId); alone(hidden.parent, mika.userId)
      sweep()
      expect(noticesOf(owner.userId)).toEqual([])
      later(25 * HOUR); sweep()
      later(48 * HOUR); sweep()
      expect([noticesOf(owner.userId), noticesOf(mika.userId), noticesOf(ren.userId)]).toEqual([['unassigned'], [], []])
      // One she does not read is not counted for her either.
      expect(await countsOf(OPENING)).toEqual({ days: 7, stopped: [] })
      expect((await textsOf(owner.userId))[0]).toContain('担当を決めてください')
      assign(parent, mika.userId)
      expect((await textsOf(owner.userId)).join('')).toBe('')
      sweep()
      expect(noticesOf(mika.userId)).toEqual(['unbegun'])
    })
  }

  it('begun within the day: nobody is told that it is not', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    await begin(parent)
    later(25 * HOUR); sweep()
    expect([waits(), noticesOf(mika.userId)]).toEqual([[[parent, 'waiting']], []])
  })

  it('its AI could not finish: the assignee of the record hears of it, those of what belongs to it do not', async () => {
    const { parent, own } = await waiting(OPENING, 2)
    for (const id of own) await act(id, 'pass')
    assign(own[1], ren.userId)
    const b = await begin(parent)
    expect((await finish(b, { outcome: 'failed', failure: { class: 'bad-input' } })).status).toBe(200)
    sweep()
    expect([rows()[0].reason, noticesOf(mika.userId), noticesOf(ren.userId)]).toEqual(['RUN_STOPPED', ['left'], []])
    expect((await textsOf())[0]).toContain('終えられませんでした')
  })

  it('not read by all is said once for each time it waits, not each day; stopped for it, the numbers do not say so', async () => {
    const { parent, own } = await waiting(OPENING, 1)
    await act(own[0], 'pass')
    alone(own[0], mika.userId)
    for (let i = 0; i < 3; i++) { sweep(); later(24 * HOUR) }
    expect(noticesOf(mika.userId)).toEqual(['unread'])
    await act(parent, 'open'); await act(parent, 'check_again')
    sweep(); sweep()
    expect(noticesOf(mika.userId)).toEqual(['unread', 'unread'])
    db.prepare('UPDATE records SET personal_owner = NULL WHERE id = ?').run(own[0])
    const b = await begin(parent)
    alone(own[0], mika.userId)
    expect((await b.write(OPENING)).status).toBeGreaterThanOrEqual(400)
    expect([rows()[0].reason, (await countsOf(OPENING)).stopped]).toEqual(['READERS_CHANGED', [{ step: OPENING.step, reason: 'RUN_STOPPED', count: 1 }]])
  })
})

it('ended by an older server that did not know the kind: taken up again, unless a run was begun of it', async () => {
  const [one, two] = [await waiting(QUOTES, 1), await waiting(QUOTES, 1)]
  for (const id of [...one.own, ...two.own]) await act(id, 'receive')
  await begin(two.parent)
  // As the server before this one leaves what is a day old.
  db.prepare("UPDATE step_arrivals SET state = 'stopped', reason = 'STEP_OFF', ended_at = ?").run(ts())
  expect([sweep(), sweep(), waits().sort()]).toEqual([1, 0, [[one.parent, 'waiting'], [two.parent, 'stopped']].sort()])
  expect((await settledOf()).map(t => t.recordId)).toEqual([one.parent])
  // Ended for any other reason, it is over.
  db.prepare("UPDATE step_arrivals SET state = 'stopped', reason = 'RECORD_CHANGED', ended_at = ? WHERE state = 'waiting'").run(ts())
  expect(sweep()).toBe(0)
})

it('many: what belongs to them is looked up once for all, and more than one run can read is not begun', async () => {
  const parents = []
  for (let i = 0; i < 6; i++) { const w = await waiting(OPENING, 2); for (const id of w.own) await act(id, 'pass'); parents.push(w) }
  sweep()
  expect(waits().length).toBe(6)
  // One for those that may begin of each of the two steps, one for those that wait.
  expect(await lookups(sweep)).toBe(3)
  expect(await lookups(() => settledOf())).toBe(1)
  const b = await begin(parents[0].parent)
  // The door asks anew after each wait, once each time.
  expect(await lookups(() => b.ai('GET', `/item/${parents[0].own[0]}`))).toBe(3)
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Json[]).map(c => c.name as string)
  const copy = (t: string, key: string) => db.prepare(`INSERT INTO ${t} (${cols(t).join(', ')}) SELECT ${cols(t).map(c => (c === key ? '?' : c)).join(', ')} FROM ${t} WHERE company_id = ? AND ${key} = ?`)
  const [record, state] = [copy('records', 'id'), copy('record_state', 'record_id')]
  const add = (from: number, to: number) => db.transaction(() => { for (let i = from; i < to; i++) { const id = `corner_check-m${String(i).padStart(11, '0')}`; record.run(id, CO, parents[1].own[0]); state.run(id, CO, parents[1].own[0]) } })()
  const listed = async () => (await settledOf()).some(t => t.recordId === parents[1].parent)
  add(0, CHILDREN_AT_MOST - 2)
  expect(await listed()).toBe(true)
  add(CHILDREN_AT_MOST - 2, CHILDREN_AT_MOST - 1)
  expect(await listed()).toBe(false)
})

it('a new version that starts the step alike goes on with what waited; one that starts it otherwise begins with what comes after it', async () => {
  const upgrade = async (version: string) => { later(); const put = await services.plugins.install(owner, QUOTES.plugin, { version, keyId: null }); expect(put.ok, JSON.stringify(put)).toBe(true); later() }
  const old = await waiting(QUOTES, 1)
  const preparing = await made('request', { assignee: mika.userId })
  await act(await child(QUOTES, preparing), 'receive')
  await upgrade('1.1.0')
  await act(old.own[0], 'receive')
  expect([sweep(), waits()]).toEqual([1, [[old.parent, 'waiting']]])
  await upgrade('1.2.0')
  sweep()
  expect([waits(), noticesOf(mika.userId)]).toEqual([[], ['before']])
  const next = await made('request', { assignee: mika.userId })
  await act(await child(QUOTES, next), 'receive')
  sweep()
  expect(waits()).toEqual([[next, 'waiting']])
})

it('a failing part for the outside does not keep it from starting', async () => {
  const { createServerClock } = await import('../../src/services/server-clock')
  const swept: string[] = []
  const clock = createServerClock({ companyIds: () => [CO], routeOutsideEvents: async () => { throw new Error('outside') }, sweepStepArrivals: (c: string) => { swept.push(c); return 0 }, yieldNow: async () => {}, log: () => {} } as never)
  // The failure itself is still said.
  expect([(await clock.runOnce()).failedCompanies, swept]).toEqual([1, [CO]])
})
