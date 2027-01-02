/**
 * Integration Test: what a business plugin's steps say about sending on a site, over HTTP with the real composition — records,
 * the plugin shelf, the company Skill read from git and approved, this PC's registration, the write ledger. Only the clock is
 * moved by hand. The site, the company and the people are fictional. Guards (owner decisions 2027-01-01):
 * - one record, one step, one destination: one work sends, whoever asks, until a person moves the record back or answers
 *   that it was not done; an AI's move opens nothing; a step with `many_sends` is left out;
 * - a Skill a step names sends only from a consultation of that step;
 * - a write in doubt is answered from any of its member's PCs, and by nobody else.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, rmSync, writeFileSync, renameSync } from 'fs'
import { randomBytes } from 'crypto'
import { dirname, join } from 'path'
import { Hono } from 'hono'
import { performance } from 'perf_hooks'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { AI_ROUTES } from '../../../shared/core/ai-turn-routes'
import { BROWSER_PRESS_HOLD_MS } from '../../../shared/core/browser-press'

const currentUser = vi.hoisted(() => ({ id: 'os-owner' }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () => ({ id: currentUser.id, email: `${currentUser.id}@example.test`, name: currentUser.id, image: null, emailVerified: true })),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.test`, name: id }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'os-co', BASE = `/api/companies/${CO}`, HOST = 'request.example.test'
const PLUGIN = 'sample-goods', SKILL = 'goods-apply', OTHER_SKILL = 'goods-look', MANY_SKILL = 'goods-rows', PRESS_SKILL = 'goods-order'
const member = (userId: string, role = 'member') => ({ companyId: CO, userId, role: role as 'member' })
/** Two members of their own for each test: a member's write in doubt holds that site's target for them on every record. */
let sato = member('os-sato'), mori = member('os-mori')
const keys: Record<string, string> = {}
/** A write its member sends themselves (`confirm: person`), to a place of its own. */
const PRESS_YAML = `domain: ${HOST}\nwrites:\n  - { method: POST, path: /orders, max: 1, confirm: person, show: all }\n`
const newKey = () => `v1.${randomBytes(32).toString('base64url')}`

const YAML = `domain: ${HOST}\nwrites:\n  - { method: POST, path: /requests, max: 2 }\n  - { method: POST, path: "/requests/{n}/file", max: 2 }\n`
const MANIFEST = `id: ${PLUGIN}
label: 備品の申請（見本）
version: 0.1.0
kind: official
contract: 2
description: 見本
types: [supply]
steps:
  apply:
    label: 申請を入れる
    for: { type: supply, state: preparing }
    start: person
    procedure: { default: steps/apply.md }
    tools: [records]
    browser_skills: [${SKILL}]
  rows:
    label: 明細を入れる
    for: { type: supply, state: preparing }
    start: person
    procedure: { default: steps/apply.md }
    tools: [records]
    browser_skills: [${MANY_SKILL}]
    many_sends: true
  order:
    label: 注文を送る
    for: { type: supply, state: preparing }
    start: person
    procedure: { default: steps/apply.md }
    tools: [records]
    browser_skills: [${PRESS_SKILL}]
  note:
    label: 覚え書きを作る
    for: { type: supply, state: preparing }
    start: person
    procedure: { default: steps/apply.md }
    tools: [records]
`
const TYPE = `---
label: 備品の申請
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
states: [preparing, confirming]
state_labels: { preparing: 準備中, confirming: 届いたか確かめ中 }
initial: preparing
final: []
actions:
  start_sending: { label: サイトに入れ始める, from: [preparing], to: confirming, who: [assignee, ai] }
  not_arrived: { label: 届いていなかった, from: [confirming], to: preparing, who: [assignee], ai_on_request: [assignee] }
  put_back: { label: 準備に戻す, from: [confirming], to: preparing, who: [assignee, ai] }
  memo: { label: 覚え書き, from: [preparing], to: preparing, who: [assignee] }
---
# 備品の申請
`

let skew = 0
function later(ms: number) {
  skew += ms
  vi.setSystemTime(Date.now() + ms)
}
let services: Json, db: Json, app: Hono, dirs: string[] = []

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(keys[user] ? { 'X-ACB-Browser-Device': keys[user] } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const json = await res.json().catch(() => null) as Json
  return { status: res.status, code: json?.code as string | undefined, data: json?.data as Json, json }
}
const ok = async (user: string, method: string, path: string, body?: unknown) => {
  const r = await call(user, method, path, body)
  expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBeLessThan(300)
  return r.data
}

function enrol(userId: string, role: string) {
  const at = new Date(Date.now() - 60_000).toISOString()
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${userId}`, userId, CO, role, at, at)
}

/** A PC of `user`, registered and enabled: its key. */
async function pc(user: string): Promise<string> {
  const key = newKey()
  keys[user] = key
  const asked = await ok(user, 'POST', '/browser-devices', { label: `${user} の PC` })
  delete keys['os-owner']
  await ok('os-owner', 'POST', `/browser-devices/${asked.id}/enable`)
  return key
}

beforeAll(async () => {
  // The server's two clocks, moved together by `later`.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const real = performance.now.bind(performance)
  for (const p of new Set([performance, globalThis.performance])) vi.spyOn(p, 'now').mockImplementation(() => real() + skew)
  const shelf = makeTempDir('acb-one-send-shelf-'), work = makeTempDir('acb-one-send-work-')
  dirs = [shelf, work]
  const dir = join(shelf, `${PLUGIN}@0.1.0`)
  const put = (root: string, rel: string, text: string) => { const full = join(root, rel); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text) }
  put(dir, 'plugin.yaml', MANIFEST)
  put(dir, 'types/supply.md', TYPE)
  put(dir, 'steps/apply.md', '# 見本\n')
  process.env.PLUGINS_DIR = shelf
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  await services.pluginShelf.load()
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/agent-browser')).agentBrowserRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-devices')).browserDevicesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-lines')).browserLinesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-skills')).browserSkillsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-frames')).browserFramesRoute)

  const now = new Date(Date.now() - 60_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'os-owner', now, now)
  ;(await import('../../src/adapters/sqlite/permission-store')).ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, now, 'x')
  enrol('os-owner', 'owner')

  // The company repository with the Skills, as a push would leave it.
  const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  const bare = join(process.env.REPOS_DIR!, `${CO}.git`), clone = join(work, 'clone')
  companyClone = clone
  git(['init', '-q', '--bare', '--initial-branch=main', bare], work)
  git(['init', '-q', '--initial-branch=main', clone], work)
  for (const name of [SKILL, OTHER_SKILL, MANY_SKILL, PRESS_SKILL]) {
    put(clone, `.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: 見本\n---\n申請する\n`)
    put(clone, `.claude/skills/${name}/browser.yaml`, name === PRESS_SKILL ? PRESS_YAML : YAML)
  }
  git(['add', '-A'], clone)
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--no-verify', '-m', 'skills'], clone)
  git(['push', '-q', bare, 'HEAD:main'], clone)

  await ok('os-owner', 'PUT', '/agent-browser', { mode: 'on', sites: [{ host: HOST, level: 'write', assetHosts: [] }] })
  for (const item of (await ok('os-owner', 'GET', '/browser-skill-approvals')).items) {
    await ok('os-owner', 'POST', '/browser-skill-approvals', { skill: item.path, declarationHash: item.declarationHash, files: item.files, mode: 'pre_approved' })
  }

  for (const r of [await services.plugins.install(member('os-owner', 'owner'), PLUGIN, { version: '0.1.0', keyId: null }), await services.plugins.setEnabled(member('os-owner', 'owner'), PLUGIN, { enabled: true })]) {
    expect(r.ok, JSON.stringify(r)).toBe(true)
  }
})
let people = 0
beforeEach(async () => {
  people++
  const fresh = async (userId: string) => {
    enrol(userId, 'member')
    delete keys['os-owner']
    await ok('os-owner', 'PUT', `/browser-site-grants/${userId}`, { host: HOST, level: 'write' })
    await pc(userId)
    return member(userId)
  }
  sato = await fresh(`os-sato-${people}`)
  mori = await fresh(`os-mori-${people}`)
})
afterAll(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete process.env.PLUGINS_DIR
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

let n = 0
function record(): string {
  const made = services.recordEngine.create(sato, { kind: 'human' }, { type: 'supply', title: `架空の椅子 ${++n}`, fields: { assignee: sato.userId } })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.value.record.id
}
/** A consultation the member began from the record's step. */
async function begun(who: typeof sato, id: string, step = 'apply'): Promise<string> {
  const conv = `conv-os-${++n}`
  expect((await services.pluginSteps.startPerson(who, id, PLUGIN, step)).ok).toBe(true)
  expect(services.pluginSteps.bindConsultation(who, { conversationId: conv, recordId: id, pluginId: PLUGIN, step }).ok).toBe(true)
  return conv
}
async function act(id: string, action: string, by: 'person' | 'ai' | 'site-result') {
  later(10)
  const version = db.prepare('SELECT MAX(version) AS v FROM record_ledger WHERE company_id = ? AND record_id = ?').get(CO, id).v
  // `site-result`: the server's own move from how a work on a site ended (`on_result`), in the person's name.
  const actor = by === 'person' ? { kind: 'human' } : by === 'site-result' ? { kind: 'human', siteRunId: 'bf_x' } : { kind: 'ai', source: 'claude-code', conversationId: 'conv-ai', runId: null }
  const r = await services.recordEngine.act(sato, actor, id, action, { expectedVersion: version })
  expect(r.ok, `${action} ${JSON.stringify(r)}`).toBe(true)
  later(10)
}

interface Run { user: string; id: string; send: (path?: string, application?: object) => Promise<{ code: string; write: number }>; report: (write: number, result: string, more?: object) => Promise<unknown>; end: () => Promise<unknown> }
/** Runs of the test under way: ended after it, so one failure does not hold the site's one lock for the next. */
const started: Array<[string, string]> = []
afterEach(async () => {
  for (const [user, id] of started.splice(0)) await call(user, 'POST', `/browser-frame-runs/${id}/end`, {})
  later(40_000) // A write left on its way holds the site until its time is past.
})
/** A frames run of `skill` (null: what `more` says instead, a one-off plan) in `conversationId`, or the start's refusal code. */
async function start(user: string, conversationId: string | undefined, skill: string | null = SKILL, more: object = {}): Promise<Run | string> {
  const r = await call(user, 'POST', '/browser-frame-runs', { ...(skill ? { skill } : {}), ...(conversationId ? { conversationId } : {}), ...more })
  if (r.status !== 201) return r.code ?? `${r.status} ${JSON.stringify(r.json)}`
  const id = r.data.runId as string
  started.push([user, id])
  if (r.data.state === 'waiting') await ok(user, 'POST', `/browser-frame-runs/${id}/approve`, { planHash: r.data.planHash, approvalToken: r.data.approvalToken })
  return {
    user, id,
    send: async (path = '/requests', application?: object) => {
      const frame = path === '/requests' || skill === null ? 1 : 2
      const p = await call(user, 'POST', `/browser-frame-runs/${id}/permit`, { frame, request: { method: 'POST', path, fields: {} }, ...(application ? { application } : {}) })
      return { code: p.status < 300 ? 'ok' : p.code!, write: p.data?.write as number }
    },
    report: (write, result, extra = {}) => ok(user, 'POST', `/browser-frame-runs/${id}/report`, { write, result, ...extra }),
    end: () => ok(user, 'POST', `/browser-frame-runs/${id}/end`, {}),
  }
}
const run = async (user: string, conversationId: string, skill = SKILL): Promise<Run> => {
  const r = await start(user, conversationId, skill)
  expect(typeof r, String(r)).toBe('object')
  return r as Run
}
let companyClone = ''
/** A file changed in the company repository, as a push that approves nothing would leave it. */
function commit(file: string, text: string | null) {
  // A name's spelling is kept as written (a Mac's git would otherwise compose it).
  const git = (args: string[]) => execFileSync('git', ['-c', 'core.precomposeunicode=false', ...args], { cwd: companyClone, stdio: 'pipe' })
  const full = join(companyClone, file)
  if (text === null) rmSync(full)
  else {
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text)
  }
  git(['add', '-A'])
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--no-verify', '-m', 'change'])
  git(['push', '-q', join(process.env.REPOS_DIR!, `${CO}.git`), 'HEAD:main'])
}
const plan = (path: string) => ({ plan: { domain: HOST, writes: [{ method: 'POST', path, max: 1 }] } })
/** A list's row as the app sends it: its digests drafted under the list's `origin`, pressed by the member, admitted to the run. */
async function row(who: typeof sato, conv: string, origin: string, item: string, report = true): Promise<string> {
  const part = `hmac:${randomBytes(32).toString('hex')}`
  const drafted = await ok(who.userId, 'POST', '/browser-requests', { origin, capability: 'list-row', item, host: HOST, pages: 1, payload: part, parts: [part] })
  const requests = [{ id: drafted.id, version: drafted.version }]
  const card = await ok(who.userId, 'POST', '/browser-request-presses', { requests })
  await ok(who.userId, 'POST', '/browser-request-presses/press', { pressToken: card.pressToken, requests })
  const r = await run(who.userId, conv)
  await ok(who.userId, 'POST', `/browser-frame-runs/${r.id}/requests/${drafted.id}/admit`, {})
  const sent = await r.send('/requests', { id: drafted.id, page: 1, part })
  if (sent.code === 'ok' && report) {
    await r.report(sent.write, 'done')
    // What the app tells once the site's page was read again: the application is done, and no longer in doubt.
    await ok(who.userId, 'POST', `/browser-requests/${drafted.id}/settle`, { result: 'done' })
  }
  await r.end()
  return sent.code
}
/** One whole work: start, send once, report, end. Answers the permit's code. */
async function work(who: typeof sato, conv: string, result = 'done', path = '/requests', skill = SKILL, more: object = {}): Promise<string> {
  const r = await run(who.userId, conv, skill)
  const sent = await r.send(path)
  if (sent.code === 'ok') await r.report(sent.write, result, more)
  await r.end()
  return sent.code
}

describe('one record, one step, one destination: one work sends', () => {
  it.each([['the same member again', () => sato], ['another member', () => mori]])('after a send that went in, %s is refused, with nothing taken', async (_name, whose) => {
    const who = whose(), id = record(), first = await begun(sato, id), second = await begun(who, id)
    expect(await work(sato, first)).toBe('ok')
    const r = await run(who.userId, second)
    expect((await r.send()).code).toBe('BROWSER_ALREADY_SENT')
    const seen = await ok(who.userId, 'GET', `/browser-frame-runs/${r.id}`)
    expect([seen.state, seen.frames[0].used, seen.writes.length]).toEqual(['open', 0, 0])
    await r.end()
  })

  it.each(['unknown', 'refused'])('a send reported `%s` closes it for another member too', async (result) => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a, result)).toBe('ok')
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('a send still on its way closes it (the first work ended without a report)', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    const r = await run(sato.userId, a)
    expect((await r.send()).code).toBe('ok')
    // While it is on its way (the site's one lock keeps another work's permit from meeting it: the ledger says it all the same).
    const repo = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO).browserFrames
    const target = db.prepare('SELECT target FROM browser_write_ledger WHERE company_id = ? AND run_id = ?').get(CO, r.id).target
    expect(repo.sendsForStep({ recordId: id, pluginId: PLUGIN, step: 'apply' }, HOST, target, 'bf_another', null)).toHaveLength(1)
    await r.end()
    later(60_000)
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('what is known not to be there closes nothing: not sent, and a refusal read again and found unchanged', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a, 'not_sent')).toBe('ok')
    expect(await work(sato, a, 'refused', '/requests', SKILL, { checked: 'unchanged' })).toBe('ok')
    expect(await work(mori, b)).toBe('ok')
  })

  it('the run that sent goes on up to its frame\'s count; another record is its own', async () => {
    const id = record(), a = await begun(sato, id)
    const r = await run(sato.userId, a)
    for (let i = 0; i < 2; i++) {
      const sent = await r.send()
      expect(sent.code).toBe('ok')
      await r.report(sent.write, 'done')
    }
    await r.end()
    expect(await work(mori, await begun(mori, record()))).toBe('ok')
  })

  it('a work that got part of the way leaves the rest to be sent, and only the rest', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a)).toBe('ok')
    expect(await work(mori, b, 'done', '/requests')).toBe('BROWSER_ALREADY_SENT')
    expect(await work(mori, b, 'done', '/requests/7/file')).toBe('ok')
    expect(await work(sato, a, 'done', '/requests/7/file')).toBe('BROWSER_ALREADY_SENT')
  })

  it('a person moving the record back to the step\'s state opens it once; an AI moving it back opens nothing', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    await act(id, 'start_sending', 'ai')
    expect(await work(sato, a, 'unknown')).toBe('ok')
    await act(id, 'put_back', 'ai')
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
    await act(id, 'start_sending', 'ai')
    await act(id, 'not_arrived', 'person')
    expect(await work(mori, b)).toBe('ok')
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('the server\'s own move from a work\'s result is no person\'s move back', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a)).toBe('ok')
    await act(id, 'start_sending', 'ai')
    await act(id, 'not_arrived', 'site-result')
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('a person\'s answer that a send in doubt was not done opens it; 「done」 does not', async () => {
    for (const [answer, then] of [['not_done', 'ok'], ['done', 'BROWSER_ALREADY_SENT']]) {
      const id = record(), a = await begun(sato, id), b = await begun(mori, id)
      const r = await run(sato.userId, a)
      const sent = await r.send()
      await r.report(sent.write, 'unknown')
      await r.end()
      later(40_000)
      await ok(sato.userId, 'POST', `/browser-frame-runs/${r.id}/confirm`, { write: sent.write, answer })
      expect(await work(mori, b), answer).toBe(then)
    }
  })

  it('each row of a list is sent, one run a row; another list, and a send that is no row, are closed by them', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await row(sato, a, 'list-1', 'row-1')).toBe('ok')
    expect(await row(sato, a, 'list-1', 'row-2')).toBe('ok')
    expect(await row(sato, a, 'list-2', 'row-3')).toBe('BROWSER_ALREADY_SENT')
    expect(await row(mori, b, 'list-1', 'row-9')).toBe('BROWSER_ALREADY_SENT')
    expect(await work(sato, a)).toBe('BROWSER_ALREADY_SENT')
  })

  it('a list after a send that was no row is closed by it', async () => {
    const id = record(), a = await begun(sato, id)
    expect(await work(sato, a)).toBe('ok')
    expect(await row(sato, a, 'list-3', 'row-1')).toBe('BROWSER_ALREADY_SENT')
  })

  it('a move made while the write may still be leaving opens nothing', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    await act(id, 'start_sending', 'ai')
    const r = await run(sato.userId, a)
    const sent = await r.send()
    await act(id, 'not_arrived', 'person')
    await r.report(sent.write, 'done')
    await r.end()
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it.each([[0, 'BROWSER_ALREADY_SENT'], [60_000, 'ok']] as const)('no report ever comes (the app closed): a move %d ms after the permit, then the old run closed far later, gives %s', async (wait, then) => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    await act(id, 'start_sending', 'ai')
    expect((await (await run(sato.userId, a)).send()).code).toBe('ok')
    later(wait)
    await act(id, 'not_arrived', 'person')
    // Past the run's own time: the next start closes it, and only then writes down that nobody answered.
    later(41 * 60_000)
    expect(await work(mori, b)).toBe(then)
  })

  it('a report that comes after a person moved the record back still counts: its time is when the send was over', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    await act(id, 'start_sending', 'ai')
    const r = await run(sato.userId, a)
    const sent = await r.send()
    expect(sent.code).toBe('ok')
    later(60_000)
    await act(id, 'not_arrived', 'person')
    await r.report(sent.write, 'done')
    await r.end()
    later(40_000)
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('a step whose plugin is turned off sends as before, also from its consultation', async () => {
    const boss = member('os-owner', 'owner')
    const id = record(), a = await begun(sato, id)
    expect(await work(sato, a)).toBe('ok')
    expect((await services.plugins.setEnabled(boss, PLUGIN, { enabled: false })).ok).toBe(true)
    try {
      expect(await work(sato, a)).toBe('ok')
    } finally {
      expect((await services.plugins.setEnabled(boss, PLUGIN, { enabled: true })).ok).toBe(true)
    }
  })

  it.each([['to another state', 'start_sending'], ['within the step\'s state', 'memo']])('a person\'s move %s is no move back', async (_name, action) => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a)).toBe('ok')
    await act(id, action, 'person')
    expect(await work(mori, b)).toBe('BROWSER_ALREADY_SENT')
  })

  it('a step whose installed files changed keeps what was sent closed, whatever they now say', async () => {
    const id = record(), a = await begun(sato, id, 'rows'), b = await begun(mori, id, 'rows')
    expect(await work(sato, a, 'done', '/requests', MANY_SKILL)).toBe('ok')
    const was = db.prepare('SELECT fingerprint FROM plugin_installs WHERE company_id = ?').get(CO).fingerprint
    const set = (v: string) => db.prepare('UPDATE plugin_installs SET fingerprint = ? WHERE company_id = ?').run(v, CO)
    set('0'.repeat(was.length))
    try {
      expect(await work(mori, b, 'done', '/requests', MANY_SKILL)).toBe('BROWSER_ALREADY_SENT')
      // The Skill is still its steps'.
      expect(await start(sato.userId, 'conv-ordinary')).toBe('BROWSER_SKILL_STEP_ONLY')
    } finally {
      set(was)
    }
  })

  it('a test run of the step says it would be refused, and no card for the person\'s press is made', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a)).toBe('ok')
    const trial = await start(mori.userId, b, SKILL, { trial: 1 }) as Run
    const said = await ok(mori.userId, 'POST', `/browser-frame-runs/${trial.id}/trial-check`, { frame: 1, request: { method: 'POST', path: '/requests', fields: {} } })
    expect([said.outcome, said.code]).toEqual(['refused', 'BROWSER_ALREADY_SENT'])

    const c = await begun(sato, id, 'order'), d = await begun(mori, id, 'order')
    const press = (r: Run) => call(r.user, 'POST', `/browser-frame-runs/${r.id}/presses`, { frame: 1, fingerprint: 'a'.repeat(64) })
    const first = await start(sato.userId, c, PRESS_SKILL, { press: 2 }) as Run
    await ok(sato.userId, 'POST', `/browser-frame-runs/${first.id}/promise`, { values: [], binds: [], decisions: [] })
    const registered = await press(first)
    expect(registered.status).toBeLessThan(300)
    await ok(sato.userId, 'POST', `/browser-frame-runs/${first.id}/presses/${registered.data.press}/press`, { pressToken: registered.data.pressToken, fingerprint: 'a'.repeat(64) })
    const sent = await call(sato.userId, 'POST', `/browser-frame-runs/${first.id}/permit`, { frame: 1, request: { method: 'POST', path: '/orders', fields: {} }, press: { seq: registered.data.press, fingerprint: 'a'.repeat(64) }, check: { fields: {}, segments: [null] } })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    await first.report(sent.data.write, 'done')
    await first.end()
    const second = await start(mori.userId, d, PRESS_SKILL, { press: 2 }) as Run
    expect((await press(second)).code).toBe('BROWSER_ALREADY_SENT')
  })

  it('a step that says `many_sends` sends again and again', async () => {
    const id = record(), a = await begun(sato, id, 'rows'), b = await begun(mori, id, 'rows')
    expect(await work(sato, a, 'done', '/requests', MANY_SKILL)).toBe('ok')
    expect(await work(mori, b, 'done', '/requests', MANY_SKILL)).toBe('ok')
  })
})

describe('a Skill a step names sends only from that step\'s consultation', () => {
  it('refuses an ordinary consultation, a start with none, and another step\'s; the step\'s own starts', async () => {
    const id = record()
    expect(await start(sato.userId, 'conv-ordinary')).toBe('BROWSER_SKILL_STEP_ONLY')
    expect(await start(sato.userId, undefined)).toBe('BROWSER_SKILL_STEP_ONLY')
    expect(await start(sato.userId, await begun(sato, id, 'note'))).toBe('BROWSER_SKILL_STEP_ONLY')
    expect(await start(sato.userId, await begun(sato, id, 'rows'))).toBe('BROWSER_SKILL_STEP_ONLY')
    // Another member's bound consultation is not this member's.
    const theirs = await begun(mori, id)
    expect(await start(sato.userId, theirs)).toBe('BROWSER_SKILL_STEP_ONLY')
    await (await run(sato.userId, await begun(sato, id))).end()
  })

  it('refuses a one-off plan that may write where such a Skill writes, from an ordinary consultation; elsewhere as before', async () => {
    for (const path of ['/requests', '/Requests/', '/requests/7/file']) {
      expect(await start(sato.userId, 'conv-ordinary', null, plan(path)), path).toBe('BROWSER_SKILL_STEP_ONLY')
      expect(await start(sato.userId, undefined, null, plan(path)), path).toBe('BROWSER_SKILL_STEP_ONLY')
    }
    await (await start(sato.userId, 'conv-ordinary', null, plan('/comments')) as Run).end()
  })

  it.each([['is broken', ': not yaml [', []], ['waits for approval with another path', PRESS_YAML.replace('/orders', '/orders-new'), ['/orders-new']]] as const)(
    'while a step Skill\'s browser.yaml %s, closes where the approved one writes', async (_name, yaml, also) => {
      commit(`.claude/skills/${PRESS_SKILL}/browser.yaml`, yaml)
      try {
        for (const path of ['/orders', ...also]) expect(await start(sato.userId, 'conv-ordinary', null, plan(path)), path).toBe('BROWSER_SKILL_STEP_ONLY')
      } finally {
        commit(`.claude/skills/${PRESS_SKILL}/browser.yaml`, PRESS_YAML)
      }
    })

  it('a folder whose name is not looked into closes only when it holds a Skill a step names', async () => {
    const folder = 'が部'.normalize('NFD')
    for (const [file, then] of [['memo.md', 'ok'], [`.claude/skills/${PRESS_SKILL}/SKILL.md`, 'BROWSER_SKILL_STEP_UNREAD']] as const) {
      commit(`${folder}/${file}`, 'x')
      try {
        const r = await start(sato.userId, 'conv-ordinary', null, plan('/comments'))
        expect(typeof r === 'string' ? r : 'ok', file).toBe(then)
        if (typeof r !== 'string') await r.end()
      } finally {
        commit(`${folder}/${file}`, null)
      }
    }
  })

  it('while the company\'s Skills cannot be read, a one-off plan writes nowhere', async () => {
    const bare = join(process.env.REPOS_DIR!, `${CO}.git`)
    renameSync(bare, `${bare}.away`)
    try {
      expect(await start(sato.userId, 'conv-ordinary', null, plan('/comments'))).toBe('BROWSER_SKILL_STEP_UNREAD')
    } finally {
      renameSync(`${bare}.away`, bare)
    }
    await (await start(sato.userId, 'conv-ordinary', null, plan('/comments')) as Run).end()
  })

  it('a step\'s own consultation writes where its Skill does, not where only another step\'s does', async () => {
    const id = record()
    const apply = await begun(sato, id)
    expect(await start(sato.userId, apply, null, plan('/orders'))).toBe('BROWSER_SKILL_STEP_ONLY')
    await (await start(sato.userId, apply, null, plan('/requests')) as Run).end()
    expect(await start(sato.userId, await begun(sato, id, 'note'), null, plan('/requests'))).toBe('BROWSER_SKILL_STEP_ONLY')
  })

  it('a broad one-off plan sends to its own step\'s addresses and to nobody\'s, never to the one only another step\'s Skill writes', async () => {
    commit(`.claude/skills/${PRESS_SKILL}/browser.yaml`, `domain: ${HOST}\nwrites:\n  - { method: POST, path: /requests/7/close, max: 1, confirm: person, show: all }\n`)
    try {
      const r = await start(sato.userId, await begun(sato, record()), null, { plan: { domain: HOST, writes: [{ method: 'POST', path: '/requests/{n}/{x}', max: 3 }] } }) as Run
      const send = async (path: string) => {
        const p = await call(sato.userId, 'POST', `/browser-frame-runs/${r.id}/permit`, { frame: 1, request: { method: 'POST', path, fields: {} } })
        if (p.status < 300) await r.report(p.data.write, 'done')
        return p.status < 300 ? 'ok' : p.code
      }
      expect(await send('/requests/7/close')).toBe('BROWSER_SKILL_STEP_ONLY')
      expect(await send('/requests/7/clos%65')).toBe('BROWSER_SKILL_STEP_ONLY')
      expect(await send('/requests/8/file')).toBe('ok')
      expect(await send('/requests/8/memo')).toBe('ok')
      await r.end()
    } finally {
      commit(`.claude/skills/${PRESS_SKILL}/browser.yaml`, PRESS_YAML)
    }
  })

  it('a one-off plan already open when a step comes to name the destination sends nothing', async () => {
    const boss = member('os-owner', 'owner')
    const enabled = (on: boolean) => services.plugins.setEnabled(boss, PLUGIN, { enabled: on })
    expect((await enabled(false)).ok).toBe(true)
    let r: Run
    try {
      r = await start(sato.userId, 'conv-ordinary', null, plan('/requests')) as Run
    } finally {
      expect((await enabled(true)).ok).toBe(true)
    }
    expect((await r.send()).code).toBe('BROWSER_SKILL_STEP_ONLY')
    await r.end()
  })

  it('leaves a Skill no step names, and a test run (which sends nothing), as they were', async () => {
    await (await run(sato.userId, 'conv-ordinary', OTHER_SKILL)).end()
    const trial = await start(sato.userId, 'conv-ordinary', SKILL, { trial: 1 })
    expect(typeof trial, String(trial)).toBe('object')
    await (trial as Run).end()
  })

  it('a run already open when a step comes to name its Skill sends nothing', async () => {
    const boss = member('os-owner', 'owner')
    const enabled = (on: boolean) => services.plugins.setEnabled(boss, PLUGIN, { enabled: on })
    expect((await enabled(false)).ok).toBe(true)
    let r: Run
    try {
      r = await run(sato.userId, 'conv-ordinary')
    } finally {
      expect((await enabled(true)).ok).toBe(true)
    }
    expect((await r.send()).code).toBe('BROWSER_SKILL_STEP_ONLY')
    await r.end()
  })

  it('a company with the plugin turned off sends as before', async () => {
    const boss = member('os-owner', 'owner')
    expect((await services.plugins.setEnabled(boss, PLUGIN, { enabled: false })).ok).toBe(true)
    try {
      await (await run(sato.userId, 'conv-ordinary')).end()
    } finally {
      expect((await services.plugins.setEnabled(boss, PLUGIN, { enabled: true })).ok).toBe(true)
    }
  })
})

describe('a write in doubt is answered from any of its member\'s PCs', () => {
  it('their other PC answers; another member does not, and an unregistered PC does not', async () => {
    const id = record(), a = await begun(sato, id)
    const r = await run(sato.userId, a)
    const sent = await r.send()
    await r.report(sent.write, 'unknown')
    await r.end()
    later(40_000)
    const answer = (user: string) => call(user, 'POST', `/browser-frame-runs/${r.id}/confirm`, { write: sent.write, answer: 'not_done' })
    expect((await answer(mori.userId)).code).toBe('BROWSER_FRAME_RUN_NOT_FOUND')
    const firstPc = keys[sato.userId]
    keys[sato.userId] = newKey()
    expect((await answer(sato.userId)).code).toBe('BROWSER_DEVICE_NOT_REGISTERED')
    await pc(sato.userId)
    expect(keys[sato.userId]).not.toBe(firstPc)
    expect((await answer(sato.userId)).status).toBe(200)
  })
})

describe('sending again takes the member\'s own press, for one write, once', () => {
  const FP = 'b'.repeat(64)
  const request = { method: 'POST', path: '/requests', fields: {} }
  /** Sato's work sent; Mori's is refused and stands ready to ask. */
  async function refused(result = 'done') {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a, result)).toBe('ok')
    const theirs = await run(mori.userId, b)
    expect((await theirs.send()).code).toBe('BROWSER_ALREADY_SENT')
    return theirs
  }
  const at = (r: Run) => `/browser-frame-runs/${r.id}`
  const register = (r: Run, more: object = {}) => call(r.user, 'POST', `${at(r)}/presses`, { frame: 1, fingerprint: FP, resend: { request }, ...more })
  const press = (r: Run, reg: Json, user = r.user) => call(user, 'POST', `${at(r)}/presses/${reg.press}/press`, { pressToken: reg.pressToken, fingerprint: FP })
  const permit = (r: Run, reg: Json | null, more: object = {}) => call(r.user, 'POST', `${at(r)}/permit`, { frame: 1, request, ...(reg ? { press: { seq: reg.press, fingerprint: FP } } : {}), ...more })
  const pressed = async (r: Run) => {
    const reg = (await register(r)).data
    expect((await press(r, reg)).status).toBe(200)
    return reg
  }

  it('says who sent and when, lets nothing go before the press, and one write after it, once', async () => {
    const r = await refused()
    const reg = await register(r)
    expect(reg.data.resend, JSON.stringify(reg.json)).toEqual({ at: expect.any(String), by: sato.userId, unsure: false, later: false, count: 1 })
    expect((await permit(r, reg.data)).code).toBe('BROWSER_PRESS_REQUIRED')
    expect((await press(r, reg.data)).status).toBe(200)
    expect((await permit(r, null)).code).toBe('BROWSER_ALREADY_SENT')
    const sent = await permit(r, reg.data)
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    await r.report(sent.data.write, 'done')
    expect((await permit(r, reg.data)).code).toBe('BROWSER_PRESS_USED')
    expect((await permit(r, null)).code).toBe('BROWSER_ALREADY_SENT')
  })

  it('a send that may not have arrived is told as unsure', async () => {
    const r = await refused('unknown')
    const reg = await register(r)
    expect(reg.data.resend.unsure).toBe(true)
  })

  it('one send known to have gone in is told as sent, and a later one not known is told beside it', async () => {
    const r = await refused()
    const reg = await pressed(r)
    const sent = await permit(r, reg)
    await r.report(sent.data.write, 'unknown')
    await r.end()
    later(40_000)
    const third = await run(sato.userId, await begun(sato, db.prepare('SELECT record_id FROM plugin_step_consultations WHERE company_id = ? AND user_id = ? ORDER BY rowid DESC LIMIT 1').get(CO, mori.userId).record_id))
    expect((await register(third)).data.resend).toMatchObject({ by: sato.userId, unsure: false, later: true, count: 2 })
  })

  it('the run that sent again and writes once more is told of its own send too', async () => {
    const r = await refused()
    const reg = await pressed(r)
    const sent = await permit(r, reg)
    await r.report(sent.data.write, 'done')
    expect((await permit(r, null)).code).toBe('BROWSER_ALREADY_SENT')
    expect((await register(r)).data.resend).toEqual({ at: expect.any(String), by: mori.userId, unsure: false, later: false, count: 2 })
  })

  it('a send its member said did arrive is told as sent', async () => {
    const id = record(), a = await begun(sato, id)
    const first = await run(sato.userId, a)
    const sent = await first.send()
    await first.report(sent.write, 'unknown')
    await first.end()
    later(40_000)
    await ok(sato.userId, 'POST', `/browser-frame-runs/${first.id}/confirm`, { write: sent.write, answer: 'done' })
    const theirs = await run(mori.userId, await begun(mori, id))
    expect((await register(theirs)).data.resend.unsure).toBe(false)
  })

  it('an ordinary press does not send again, and a resend press sends nowhere else', async () => {
    const r = await refused()
    expect((await call(r.user, 'POST', `${at(r)}/presses`, { frame: 1, fingerprint: FP })).code).toBe('BROWSER_PRESS_NOT_PERSON')
    const reg = await pressed(r)
    expect((await permit(r, reg, { press: { seq: reg.press, fingerprint: 'c'.repeat(64) } })).code).toBe('BROWSER_PRESS_MISMATCH')
    expect((await permit(r, reg, { frame: 2, request: { method: 'POST', path: '/requests/7/file', fields: {} } })).code).toBe('BROWSER_PRESS_MISMATCH')
    expect((await permit(r, reg)).status).toBeLessThan(300)
  })

  it('a resend press never lets a list\'s row go', async () => {
    const r = await refused()
    const reg = await pressed(r)
    const part = `hmac:${randomBytes(32).toString('hex')}`
    const drafted = await ok(mori.userId, 'POST', '/browser-requests', { origin: 'conv-list', capability: 'list-row', item: 'row-1', host: HOST, pages: 1, payload: part, parts: [part] })
    const requests = [{ id: drafted.id, version: drafted.version }]
    const card = await ok(mori.userId, 'POST', '/browser-request-presses', { requests })
    await ok(mori.userId, 'POST', '/browser-request-presses/press', { pressToken: card.pressToken, requests })
    await ok(mori.userId, 'POST', `${at(r)}/requests/${drafted.id}/admit`, {})
    expect((await permit(r, reg, { application: { id: drafted.id, page: 1, part } })).code).toBe('BROWSER_PRESS_MISMATCH')
  })

  it('a press for one record\'s file sends to no other address of the same frame', async () => {
    const id = record(), a = await begun(sato, id), b = await begun(mori, id)
    expect(await work(sato, a, 'done', '/requests/7/file')).toBe('ok')
    const r = await run(mori.userId, b)
    const file = (n: number) => ({ frame: 2, request: { method: 'POST', path: `/requests/${n}/file`, fields: {} } })
    const reg = (await register(r, { frame: 2, resend: { request: file(7).request } })).data
    expect((await press(r, reg)).status).toBe(200)
    expect((await permit(r, reg, file(8))).code).toBe('BROWSER_PRESS_MISMATCH')
    expect((await permit(r, reg, file(7))).status).toBeLessThan(300)
  })

  it('only the run\'s own member presses, from the PC the run is on', async () => {
    const r = await refused()
    const reg = (await register(r)).data
    expect((await press(r, reg, sato.userId)).code).toBe('BROWSER_FRAME_RUN_NOT_FOUND')
    const own = keys[mori.userId]
    await pc(mori.userId)
    expect((await press(r, reg)).status).toBeGreaterThanOrEqual(400)
    keys[mori.userId] = own
    expect((await permit(r, reg)).status).toBeGreaterThanOrEqual(400)
  })

  it('a press left too long sends nothing', async () => {
    const r = await refused()
    const reg = await pressed(r)
    later(BROWSER_PRESS_HOLD_MS + 1000)
    expect((await permit(r, reg)).code).toBe('BROWSER_PRESS_EXPIRED')
  })

  it('a send made since the person was asked is not covered by their answer', async () => {
    const r = await refused()
    const reg = await pressed(r)
    // Another work's send, as the ledger would hold it: the same destination, once more.
    const copy = (table: string, set: Record<string, string>) => {
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name)
      db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) SELECT ${cols.map(c => set[c] ?? c).join(', ')} FROM ${table} WHERE company_id = ? AND run_id = (SELECT id FROM browser_frame_runs WHERE company_id = ? AND user_id = ?) AND seq = 1`).run(CO, CO, sato.userId)
    }
    copy('browser_frame_writes', { seq: '2', state: "'permitted'", settled_at: 'NULL' })
    copy('browser_write_ledger', { seq: '2' })
    expect((await permit(r, reg)).code).toBe('BROWSER_ALREADY_SENT')
    expect((await register(r)).status).toBeLessThan(300)
  })

  it('is not asked where nothing was sent, nor past a send its own member has not answered', async () => {
    const id = record(), a = await begun(sato, id)
    const first = await run(sato.userId, a)
    expect((await register(first)).code).toBe('BROWSER_RESEND_NOT_NEEDED')
    const sent = await first.send()
    await first.report(sent.write, 'unknown')
    await first.end()
    later(40_000)
    const again = await run(sato.userId, await begun(sato, id))
    expect((await register(again)).code).toBe('BROWSER_WRITE_IN_DOUBT')
  })

  it('no AI pass reaches a press', () => {
    expect(AI_ROUTES.filter(route => /browser-frame-runs/.test(route) && /press|permit/.test(route))).toEqual([])
  })
})
