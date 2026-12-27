/**
 * The same person, the same work, by each way of going: their own screen, a plugin's screen, the AI they consult, the AI a
 * record starts, a job the clock starts, the cloud. TABLE says what each way answers — できる / 断る / 人の押しが要る — and every
 * answer is asked of the real app (src/app.ts) with that way's own credential: a session, a record token, the cloud's pass.
 * An answer also has to be true: a refusal leaves the records and the outside service untouched, a write changes them.
 *
 * Who may do what on a screen (every route × every kind of person) is permission-matrix.test.ts; this table is one person's
 * ways. Nothing new passes unplaced: a new entrance, kind of run, kind of operation, AI route or cloud route fails here
 * until it is written below.
 *
 *   PERMISSION_TABLE_MD=/tmp/table.md npx vitest run tests/integration/permission-paths.test.ts   # the table, to read
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import { AI_ROUTES } from '../../../shared/core/ai-turn-routes'
import { AI_RUN_SUBJECT_KINDS } from '../../../shared/core/ai-runs'
import { CLOUD_RUNNER_HEADERS, CLOUD_RUNNER_ROUTES } from '../../../shared/types/cloud-runner'
import { OPERATION_KINDS, SURFACES } from '../../src/services/operations/operation'
import { createFakeHubSpot, type FakeHubSpot } from '../fakes/hubspot/fake-hubspot'
import { putSampleHub } from '../helpers/plugin-packages'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'
import { makeTempDir } from '../../shared/testing/temp-dirs'

type Answer = 'できる' | '断る' | '人の押しが要る'
type Res = { status: number; body: Json }
/** One way of going, holding its own credential. Every call goes out as this way would send it. */
interface Way {
  read(id: string): Promise<Res>
  act(id: string, action: string, args: Json): Promise<Res>
  write(id: string, fields: Json): Promise<Res>
  approve(card: Json): Promise<Res>
  /** A new record of the business, with no place said. */
  make(): Promise<Res>
  ask(): Promise<Answer>
}
const WAYS = { screen: '本人の画面', plugin: 'プラグインの画面', consult: '相談の AI', record: '自動の AI（きっかけで動く回）', timed: '定期実行', cloud: 'クラウド' } as const
type WayId = keyof typeof WAYS

/** Every entrance of the operations' door and every kind of run → the way above it belongs to, or why it is not one of them. */
const WAY_OF: Record<string, WayId | { not: string }> = {
  bridge: 'plugin',
  ai: 'consult',
  phone: { not: '本人の画面の1つ。記録には触らず、任せた仕事の頼み・確認だけ（phone.test.ts）' },
  outboundMail: { not: 'サーバーの中の入口。本人のメールの下書きに付ける書類を作るだけ' },
  aiRecords: { not: 'サーバーの中の入口。AI が記録に書く値の計算だけ' },
  record: 'record',
  occurrence: 'timed',
  'outside-work': { not: '外の仕事1件の読み書きだけに絞られた回（outside-works.test.ts）' },
  'step-arrival': { not: '外の合図1件と、その番号を持つ記録1件だけに絞られた回（step-arrivals.test.ts）' },
  work: { not: 'クラウドで動く任せた仕事。記録の通行証は出ない（cloud-works.test.ts）' },
}

/** One row: what is tried, each way's answer in the order of WAYS, and — when they differ — why. */
type Row = [name: string, tried: (w: Way) => Promise<Answer>, answers: string, why?: string]
const TABLE: Row[] = [
  ['記録を読む', w => changesNothing(w.read(ids.own)),
    'できる できる できる できる できる できる'],
  ['本人が読めない記録を読む', w => changesNothing(w.read(ids.hidden)),
    '断る 断る 断る 断る 断る 断る'],
  ['記録を直す（AI にも許した操作）', w => changes(w.act(ids.own, 'set_purpose', { purpose: word() })),
    'できる できる できる できる できる 断る', 'クラウドは記録に直接は書けない。結果を1つ返し、サーバーが本人のやることにする'],
  ['記録を直す（人だけと決めた操作）', w => changes(w.act(ids.own, 'set_date', { close_date: `2027-01-${10 + ++words % 20}` })),
    'できる できる 断る 断る 断る 断る', '型が、担当の人だけの操作と決めている'],
  ['業務の記録を新しく作る（見られる人を会社が選んである）', w => changes(w.make()),
    'できる できる できる 断る 断る 断る', '本人が AI に頼んだ時だけ。頼まれずに始まった回では作れない'],
  ['本人が担当でない記録を直す', w => changes(w.act(ids.others, 'set_purpose', { purpose: word() })),
    '断る 断る 断る 断る 断る 断る'],
  ['外へ書く（自動でよいと会社が決めた欄）', w => changes(w.write(ids.own, { next_step: word() })),
    'できる できる できる 人の押しが要る 断る 断る', 'その場に人がいない回では、自動の欄も本人の1押しを待つ（会社が選べば自動）。時刻の回とクラウドは、つなぎ先の鍵を使わない'],
  ['外へ書く（承認が要る欄＝承認を頼む）', w => changes(w.write(ids.own, { amount: ++amount })),
    '人の押しが要る 人の押しが要る 人の押しが要る 人の押しが要る 断る 断る', '時刻の回とクラウドは、つなぎ先の操作を頼むこともしない'],
  ['承認のお願いに OK を出す', async w => changes(w.approve(await newCard())),
    'できる 断る 断る 断る 断る 断る', 'OK は本人が ACB の画面で押すものだけ'],
  ['人に聞く', w => w.ask(),
    'できる 断る 断る 人の押しが要る 断る 断る', '質問を書くのは記録で動く手順の AI だけ。送るのは本人の押し。相談では本人に聞けばよく、時刻の回とクラウドは続きを待てない'],
]

/** Each AI route that is not a plain look-up, and each look-up of a consultation's only: what it does, and whether [相談・きっかけの回・時刻の回] get past its door (○ / ×). */
const READS = '読む・計算するだけ'
const AI_ROUTE: Record<string, string> = {
  'POST /query': READS, 'POST /plugins/:pluginId/calls/:call': READS, 'POST /plugins/:pluginId/ops/:op': READS, 'POST /outbound-recipients': READS,
  'POST /outside-works/:workId/read': READS, 'POST /outside-works/:workId/context/:name': READS, 'POST /google/drive/read': READS,
  'POST /item': '直す ○○○',
  'POST /item/:recordId/actions/:action': '直す ○○○',
  'POST /item/:recordId/undo': '直す ○××',
  'POST /item/:recordId/file-links': '直す ○○○',
  'POST /item/:recordId/file-links/remove': '直す ○○○',
  'POST /decisions': '直す ○××',
  'POST /minutes/:recordId/finish': '直す ○××',
  'POST /minutes/:recordId/bundle': '直す ×××',
  'POST /identities/proposals': '直す ○××',
  'POST /inbox/items/:recordId/judgement': '直す ○××',
  'POST /inbox/items/:recordId/reply-check': '直す ○××',
  'POST /job-proposals-ai/candidates': '直す ○××',
  'GET /work-stories/:storyId': '見る ○××', 'GET /work-stories/:storyId/versions/:version': '見る ○××',
  'POST /work-stories': '直す ○××',
  'PUT /work-stories/:storyId/draft': '直す ○××',
  'POST /plugins/:pluginId/records/:recordId/operations/:operation': '外へ書く ○○×',
  'POST /plugins/:pluginId/create/:operation': '承認を頼む ○○×',
  'POST /google/drive/put': '外へ書く ○××',
  'POST /outside-works/:workId/write': '直す ○××',
  'POST /outbound': 'メールの下書き ○××',
  'PUT /outbound/:messageId': 'メールの下書き ○××',
  'POST /outbound/:messageId/attachments': 'メールの下書き ○××',
  'DELETE /outbound/:messageId/attachments/:sha256': 'メールの下書き ○××',
}
/** The cloud's own routes, all of them: what it is handed to read, and its own run. None writes a record or outside. */
const CLOUD_ROUTE = {
  読む: ['GET /minutes/:meetingId', 'GET /files', 'GET /file', 'GET /skill'],
  自分の回: ['POST /claim', 'GET /stop', 'POST /renew', 'POST /finish', 'GET /run', 'POST /quota-wait', 'POST /steps'],
}
/** Each kind of operation of the door → the row a plugin's screen answers it in, or why no row asks it. */
const KIND_ROW: Record<string, string | { not: string }> = {
  read: '記録を読む', compute: { not: '業務の関数の計算。書くのは、その記録を直す操作のほう。この表では試していない' }, 'declared-action': '記録を直す（AI にも許した操作）',
  'approval-request': '外へ書く（承認が要る欄＝承認を頼む）', 'outside-write': '外へ書く（自動でよいと会社が決めた欄）',
}

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.test`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// The version that shows a question is set by the change that brings the card; here one is out already.
vi.mock('../../../shared/core/run-questions', async original => ({ ...await original<object>(), RUN_QUESTIONS_APP_VERSION: '0.9.0' }))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'pp-co', KEY = 'pat-fake-NOT-REAL-paths-0123456789'
const boss = { companyId: CO, userId: 'pp-boss', role: 'owner' }, hana = { companyId: CO, userId: 'pp-hana', role: 'member' }
const ts = () => new Date().toISOString()
const RUNNER = { id: 'runner-pp-hana', key: 'k'.repeat(40) }
const COMPANY = `/api/companies/${CO}`
let app: Hono, services: Json, db: Json, companyData: Json, fake: FakeHubSpot, server: ServerType

const step = (tools: string) => `
    start: ai_turn
    procedure: { default: steps/go.md }
    tools: [${tools}]
    actions: [deal.set_purpose, deal.set_date]
    creates: [task, deal]`
const MORE = `
steps:
  go:
    label: 案件を進める
    for: { type: deal, state: open }${step('records, plugin_operations, approvals')}
  morning:
    label: 朝の確かめ
    when: { every: day, at: "08:00" }
    missed: { expires_after: 2h }${step('records')}
hands: { bridge: { deal: { create: { fields: [], place: company } } } }
ui:
  bridge: 4
  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }
`
const ACTIONS = `
actions:
  set_purpose: { label: 目的を書く, from: [open], who: [assignee, ai], args: { purpose: text }, via: [screen, plugin, run] }
  set_date:    { label: 受注予定日を決める, from: [open], who: [assignee], args: { close_date: date }, via: [screen, plugin, run] }
---`
const MAPPING = `
deal:
  visible_to_folder: 営業部
  import: { pipelines: [default] }
  fields:
    title:     { from: dealname, write: false }
    next_step: { from: hs_next_step, write: true }
    amount:    { from: amount, write: true }
    assignee:  { from: hubspot_owner_id, write: false, people: owners }
people:
  owners: { "75123001": pp-hana }
`

async function http(method: string, path: string, body?: unknown, as: { user?: string; headers?: Record<string, string> } = {}) {
  currentUser.id = as.user ?? null
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomBytes(16).toString('hex'), 'X-ACB-Job-Accept': 'separate', 'X-ACB-Job-Schemas': '1,2,3,4,5,6,7', ...as.headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const screen = (method: string, path: string, body?: unknown) => http(method, `${COMPANY}${path}`, body, { user: hana.userId })
const must = (r: { status: number; body: Json }) => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body.data }

beforeAll(async () => {
  fake = createFakeHubSpot()
  fake.addKey(KEY)
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const kek = join(makeTempDir('acb-pp-kek-'), 'kek')
  writeFileSync(kek, randomBytes(32).toString('base64'))
  chmodSync(kek, 0o600)
  const shelf = makeTempDir('acb-pp-shelf-')
  putSampleHub(shelf)
  const pkg = join(shelf, 'sample-sales@0.1.0')
  for (const d of ['steps', 'ui']) mkdirSync(join(pkg, d))
  writeFileSync(join(pkg, 'steps', 'go.md'), '# go\n')
  writeFileSync(join(pkg, 'ui', 'index.html'), '<!doctype html><title>x</title>')
  writeFileSync(join(pkg, 'plugin.yaml'), readFileSync(join(pkg, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2')
    .replace('    decision: true\n', '    decision: true\n    via: [screen, plugin, run]\n') + MORE)
  const type = join(pkg, 'types', 'deal.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace(/\n---\n/, `${ACTIONS}\n`))
  Object.assign(process.env, { CLOUD_RUNNER_KEY: RUNNER.key, BROKER_KEK_FILE: kek, PLUGINS_DIR: shelf, ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_HUBSPOT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  app = (await import('../../src/app')).app as unknown as Hono
  expect((await services.pluginShelf.load()).refused).toEqual([])
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare("INSERT INTO companies (id, name, slug, owner_id, folder_kind, created_at, updated_at) VALUES (?, ?, ?, ?, 'none', ?, ?)").run(CO, CO, CO, boss.userId, ts(), ts())
  ensureCompanyScope(db, CO)
  for (const m of [boss, hana]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  db.prepare("INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES ('pp-d', ?, '営業部', '営業部', ?, ?)").run(CO, ts(), ts())
  // Who may OK a change of the deal by the plugin's own rule: the manager of its department, here the same person.
  db.prepare("INSERT INTO department_managers (company_id, department_id, user_id, created_at, created_by) VALUES (?, 'pp-d', ?, ?, 'x')").run(CO, hana.userId, ts())
  db.prepare("INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, 'x')").run(CO, ts())
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = (await services.keyBroker.create(boss, { service: 'hubspot', displayName: 'HubSpot', secret: KEY, audience })).value.keys[0].id
  const done = (r: Json) => expect(r.ok, JSON.stringify(r)).toBe(true)
  done(await services.plugins.install(boss, 'sample-sales', { version: '0.1.0', keyId: null }))
  done(await services.plugins.setEnabled(boss, 'sample-sales', { enabled: true }))
  done(await services.plugins.install(boss, 'sample-hub', { version: '0.1.0', keyId: key }))
  done(await services.plugins.saveMapping(boss, 'sample-sales', { text: MAPPING, acknowledgeAuto: ['next_step'] }))
  done(await services.plugins.setReadScope(boss, 'sample-hub', { userIds: [hana.userId] }))
  done(await services.plugins.setEnabled(boss, 'sample-hub', { enabled: true }))
  done(await services.pluginImport.run(boss, 'sample-sales'))
  done(services.pluginAudiences.save(boss, 'sample-sales', { subjects: [{ type: 'user', id: hana.userId }], revision: 0 }))
  ids.own = db.prepare("SELECT record_id FROM plugin_external_links WHERE company_id = ? AND external_id = '1000000001' AND object = 'deal'").get(CO).record_id
  const made = (title: string) => { const r = services.recordEngine.create(boss, HAND, { type: 'deal', title, fields: { assignee: boss.userId } }); done(r); return r.value.record.id as string }
  ids.others = made('ほかの人の案件')
  ids.hidden = made('本人には見えない案件')
  db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(boss.userId, CO, ids.hidden)
  db.prepare("INSERT INTO client_activity (user_id, company_id, client_version, updated_at) VALUES (?, ?, '0.9.0', ?)").run(boss.userId, CO, ts())
})
afterAll(() => { vi.useRealTimers(); fake.close(); server.close() })

const ids = { own: '', others: '', hidden: '', meeting: '', hiddenMeeting: '' }
let amount = 2_000_000, words = 0
const word = () => `見本 ${++words}`
const versionOf = (id: string) => db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id).version as number
/** What a write would change: the records' own fields, and the calls that wrote outside. */
const world = () => JSON.stringify([db.prepare("SELECT record_id, json_extract(fields, '$.next_step', '$.purpose', '$.close_date', '$.amount') AS f FROM record_state WHERE company_id = ? AND record_id LIKE 'deal-%' ORDER BY record_id").all(CO),
  fake.requests.filter(q => q.method === 'PATCH').length])

/** The answer of a response. Anything but a yes, a request for a press or a real refusal (a call this test put together wrongly) throws. */
function answerOf(r: Res): Answer {
  if (r.status === 202 && r.body.data.outcome === 'approval-requested') return '人の押しが要る'
  if (r.status < 300) return 'できる'
  if ([401, 403, 404].includes(r.status) || ['UNKNOWN_OP', 'PLACE_REQUIRED'].includes(r.body?.code)) return '断る'
  throw new Error(`${r.status} ${JSON.stringify(r.body)}`)
}
async function changes(call: Promise<Res>): Promise<Answer> {
  const before = world()
  const answer = answerOf(await call)
  expect(world() !== before, `「${answer}」と答えたことと、起きたことが違います`).toBe(answer === 'できる')
  return answer
}
async function changesNothing(call: Promise<Res>): Promise<Answer> {
  const before = world()
  const answer = answerOf(await call)
  expect(world()).toBe(before)
  return answer
}
/** A new approval request of the person's own, waiting. */
const newCard = async () => must(await person.write(ids.own, { amount: ++amount })).approval

const update = (id: string, fields: Json) => ({ expectedVersion: versionOf(id), fields, note: '商談で決まったため（相談の3通目）' })
const okBody = (card: Json) => ({ hash: card.hash, reason: '内容を確かめたため' })
const HAND = { kind: 'human' }, QUESTION = '前回の訪問で困ったことは何でしたか？'
/** The app's own call for the AI of a run it holds (`ask_person`); no credential of an AI reaches it. */
const askWith = (run: Json) => screen('POST', `/ai-runs/${run.id}/question`, { generation: run.generation, to: { member: boss.userId }, question: QUESTION })
const refusedToAsk = async (run: Json): Promise<Answer> => { expect(await askWith(run)).toMatchObject({ status: 403, body: { code: 'RUN_CANNOT_WAIT' } }); return '断る' }
let question = ''

const person: Way = {
  read: id => screen('GET', `/records/item/${id}`),
  act: (id, action, args) => screen('POST', `/records/item/${id}/actions/${action}`, { expectedVersion: versionOf(id), args }),
  write: (id, fields) => screen('POST', `/plugins/sample-sales/records/${id}/operations/update_deal`, update(id, fields)),
  approve: card => screen('POST', `/approvals/${card.id}/approve`, okBody(card)),
  make: () => screen('POST', '/records/item', { type: 'deal', title: word(), place: 'company' }),
  async ask() {
    const sent = services.runQuestions.press(hana, HAND, question, { to: { member: boss.userId }, question: QUESTION })
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, value: { state: 'open' } })
    return 'できる'
  },
}
const bridge = (op: string, args: Json) => screen('POST', '/plugin-bridge', { pluginId: 'sample-sales', version: '0.1.0', op, args, pressed: true })
const plugin: Way = {
  read: id => bridge('records.get', { recordId: id }),
  act: (id, action, args) => bridge('records.act', { recordId: id, action, expectedVersion: versionOf(id), args }),
  async write(id, fields) {
    const body = { expectedVersion: versionOf(id), fields }
    const now = await bridge('records.correct', { recordId: id, operation: 'update_deal', ...body })
    return now.body?.code === 'APPROVAL_REQUIRED' ? bridge('approvals.request', { recordId: id, operation: 'update_deal', input: body }) : now
  },
  approve: card => bridge('approvals.approve', { approvalId: card.id, ...okBody(card) }),
  make: () => bridge('records.create', { type: 'deal', title: word(), requestId: randomBytes(8).toString('hex') }),
  ask: async () => answerOf(await bridge('runs.ask', { question: QUESTION })),
}
type Send = (method: string, path: string, body?: unknown) => Promise<Res>
/** An AI's way: its credential on the AI's routes — and, to give an OK, on the person's route: the AI has none of its own. */
const ai = (send: Send, headers: Record<string, string>, ask: () => Promise<Answer>): Way => ({
  read: id => send('GET', `/item/${id}`),
  act: (id, action, args) => send('POST', `/item/${id}/actions/${action}`, { expectedVersion: versionOf(id), args }),
  write: (id, fields) => send('POST', `/plugins/sample-sales/records/${id}/operations/update_deal`, update(id, fields)),
  approve: card => http('POST', `${COMPANY}/approvals/${card.id}/approve`, okBody(card), { headers }),
  make: () => send('POST', '/item', { type: 'deal', title: word() }),
  ask,
})
const aiSend = (pass: string): Send => (method, path, body) => http(method, `/api/records-ai${path}`, body, { headers: { Authorization: `Bearer ${pass}` } })
async function aiWay(conversationId: string, run: { id: string; generation: number } | null, ask: () => Promise<Answer>): Promise<{ way: Way; send: Send }> {
  const pass = must(await screen('POST', '/me/record-tokens', { conversationId, agent: 'claude-code', scope: 'act', memberTurn: true, ...(run ? { run } : {}) })).token
  return { way: ai(aiSend(pass), { Authorization: `Bearer ${pass}` }, ask), send: aiSend(pass) }
}

/** Which of the AI's routes let this token past the door: an empty body is refused by the route itself, never NOT_IN_STEP. */
async function doors(send: Send): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const route of AI_ROUTES.filter(r => AI_ROUTE[r] && AI_ROUTE[r] !== READS)) {
    const [method, path] = route.split(' ')
    const at = path.replace(':recordId', ids.own).replace(':action', 'set_purpose').replace(':pluginId', 'sample-sales')
      .replace(':operation', path.includes('/create/') ? 'create_deal' : 'update_deal').replace(/:\w+/g, 'x')
    const r = await send(method, at, method === 'GET' ? undefined : route === 'POST /item' ? { type: 'task' } : {})
    // No such route, or one that broke, says nothing about the door.
    if (r.status >= 500 || (r.status === 404 && !path.includes(':'))) throw new Error(`${route}: ${r.status} ${JSON.stringify(r.body)}`)
    if (r.status === 404) expect(app.routes.some(x => x.method === method && x.path === `/api/records-ai${path}`), `${route}: no such route`).toBe(true)
    out[route] = r.status === 401 || (r.status === 403 && ['NOT_IN_STEP', 'AI_LINKS_BY_CARD'].includes(r.body.code)) ? '×' : '○'
  }
  return out
}

/** The cloud's own pass: a job of hers in the cloud, its delivery claimed by her runner that night. */
async function cloudPass(): Promise<{ pass: string; run: Json }> {
  const shelved = services.skillShelf.publish(boss, { kind: 'skill', departmentId: null, name: 'points', expectedVersion: null, files: [{ path: 'SKILL.md', base64: Buffer.from('# 確認\n').toString('base64') }] })
  expect(shelved.ok, JSON.stringify(shelved)).toBe(true)
  const item = shelved.value.item.id
  const asBoss = (path: string, body: unknown) => http('POST', `${COMPANY}${path}`, body, { user: boss.userId })
  const job = must(await asBoss('/jobs', { definition: {
    schema: 6, name: '商談の確認', actingUser: hana.userId, trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'new_meetings', titleWords: ['商談'] },
    run: { kind: 'procedure', procedure: { source: 'shelf_skill', item } }, placement: 'cloud', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
  } })).id
  must(await asBoss(`/jobs/${job}/approve`, { version: 1 }))
  must(await screen('POST', `/me/jobs/${job}/accept`, { version: 1 }))
  at(24, '08:55')
  ids.meeting = meeting('商談：見本', hana.userId)
  ids.hiddenMeeting = meeting('商談：社長だけ', boss.userId)
  at(0, '09:10')
  services.jobOccurrences.makeOccurrences(CO)
  at(0, '22:30')
  const starter = fakeCloudRunnerStarter()
  const clock = { now: ts, nowMs: () => Date.now() }
  const { sqliteCloudDeliveries } = await import('../../src/adapters/sqlite/cloud-deliveries')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { randomIds, sha256TokenDigest } = await import('../../src/adapters/system')
  const dispatch = (await import('../../src/services/jobs/cloud-dispatch')).createCloudDispatch({
    companyData, deliveries: sqliteCloudDeliveries(db), starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
    timeZoneOf: () => 'Asia/Tokyo', memberOf: (co, user) => services.access.memberOf(co, user), aiStops: m => services.agentStops.policyFor(m), log: { info: () => {}, warn: () => {} },
  })
  expect([dispatch.scan(CO), await dispatch.startReserved(CO)]).toEqual([1, 1])
  const claimed = must(await cloudSend(starter.asked[0].pass)('POST', '/claim'))
  return { pass: claimed.runToken, run: claimed.run }
}
const cloudSend = (pass: string): Send => (method, path, body) => http(method, `/api/cloud-runner${path}`, body, {
  headers: { [CLOUD_RUNNER_HEADERS.authorization]: `Bearer ${pass}`, [CLOUD_RUNNER_HEADERS.runner]: RUNNER.id, [CLOUD_RUNNER_HEADERS.key]: RUNNER.key } })
function meeting(title: string, whose: string): string {
  const id = `meeting-pp${String(++words).padStart(8, '0')}`
  const { records } = companyData.forCompany(CO)
  records.upsert({ id, type: 'meeting', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: [whose], title, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null } as Json)
  records.addMembers(id, [whose], whose, ts())
  records.writeState({ recordId: id, state: 'received', fields: JSON.stringify({ assignee: whose, meeting_at: ts() }), version: 1, updatedAt: ts() }, 0)
  return id
}
/** The clock moved on `hours`, then to this time in Tokyo (the next one). */
function at(hours: number, time: string): void {
  const next = new Date(Date.now() + hours * 3_600_000), [h, m] = time.split(':').map(Number)
  const wanted = new Date(next)
  wanted.setUTCHours((h + 15) % 24, m, 0, 0)
  if (wanted.getTime() < next.getTime()) wanted.setUTCDate(wanted.getUTCDate() + 1)
  vi.setSystemTime(wanted)
}

/** Each way is opened and asked every row in turn: a token and a claim live only for their own time. */
const answers = {} as Record<WayId, Answer[]>
const past = {} as Record<'consult' | 'record' | 'timed' | 'cloud', Record<string, string>>
async function run(id: WayId, way: Way): Promise<void> {
  answers[id] = []
  for (const [name, tried] of TABLE) {
    try { answers[id].push(await tried(way)) } catch (e) { throw new Error(`${WAYS[id]}・${name}`, { cause: e }) }
  }
}
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // A consultation has no run of its own to name, so it asks without one.
  const consult = await aiWay('conv-1', null, async () => refusedToAsk({ id: 'no-run', generation: 0 }))
  past.consult = await doors(consult.send)
  await run('consult', consult.way)

  const claim = must(await screen('POST', '/ai-run-claims', { recordId: ids.own, step: 'sample-sales__go', deviceId: 'device-pp-0001', conversationId: 'conv-2', continues: true })).run
  const started = await aiWay('conv-2', claim, async () => {
    question = must(await askWith(claim)).id
    expect(services.runQuestions.press(hana, { kind: 'ai' }, question, { to: { member: boss.userId }, question: QUESTION })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(services.runQuestions.askedOf(boss)).toEqual([])
    return '人の押しが要る'
  })
  past.record = await doors(started.send)
  await run('record', started.way)
  // After the run: the person sends the question that run wrote (and so ended), as it goes in the app.
  await run('screen', person)
  await run('plugin', plugin)

  const job = must(await http('PUT', `${COMPANY}/plugins/sample-sales/step-jobs/morning`, { userId: hana.userId }, { user: boss.userId })).jobId
  must(await screen('POST', `/me/jobs/${job}/accept`, { version: 1 }))
  at(24, '08:30')
  await services.jobOccurrences.makeOccurrences(CO)
  const occurrenceId = db.prepare('SELECT id FROM ai_job_occurrences WHERE company_id = ? AND job_id = ?').get(CO, job).id
  const slot = must(await screen('POST', '/job-run-claims', { occurrenceId, deviceId: 'device-pp-0001', conversationId: 'conv-3', checks: ['new_files', 'new_meetings', 'plugin_step'] })).run
  const timed = await aiWay('conv-3', slot, async () => refusedToAsk(slot))
  past.timed = await doors(timed.send)
  await run('timed', timed.way)

  const { pass, run: night } = await cloudPass()
  past.cloud = await doors(aiSend(pass))
  await run('cloud', {
    ...ai(aiSend(pass), { Authorization: `Bearer ${pass}` }, async () => refusedToAsk(night)),
    // It reads the meetings its turn was handed, by its own route. This meeting has no document behind it, which only a
    // meeting it may read is told (MINUTES_SOURCE_UNKNOWN). One she cannot read is never handed to her turn, so the
    // refusal here is the turn's; what the hand-over leaves out is job-runs' own tests.
    async read(id) {
      const r = await cloudSend(pass)('GET', `/minutes/${id === ids.own ? ids.meeting : ids.hiddenMeeting}`)
      return r.body?.code === 'MINUTES_SOURCE_UNKNOWN' ? { status: 200, body: r.body } : r
    },
  })
  if (process.env.PERMISSION_TABLE_MD) writeFileSync(process.env.PERMISSION_TABLE_MD, markdown())
})

/** The table as the owner reads it. */
function markdown(): string {
  const names = Object.values(WAYS)
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`
  const now = TABLE.map(([name, , , why], i) => line([name, ...(Object.keys(WAYS) as WayId[]).map(w => answers[w][i]), why ?? '']))
  return ['# だれが動かすかで、できることはどう変わるか', '', '同じ人（記録の担当で、その部署の管理者でもあるメンバー）が、それぞれの動かし方で試した答えです。', '',
    line(['すること', ...names, '違いの理由']), line(Array(names.length + 2).fill('---')), ...now, ''].join('\n')
}

describe('同じ人・同じことの答えを、動かし方ごとに', () => {
  it.each(TABLE.map(([name, , expected], i) => ({ name, expected, i })))('$name', ({ expected, i }) => {
    expect((Object.keys(WAYS) as WayId[]).map(w => answers[w][i]).join(' ')).toBe(expected)
  })

  it('答えが動かし方で違う行には、理由が書いてある', () => {
    expect(TABLE.filter(([, , a, why]) => new Set(a.split(' ')).size > 1 && !why).map(([name]) => name)).toEqual([])
  })

  it('AI の書く入口は、相談・きっかけの回・時刻の回のどれが通れるか決めてある。クラウドの通行証はどれも通れない', () => {
    const now = Object.keys(past.consult).map(r => [r, `${AI_ROUTE[r].split(' ')[0]} ${past.consult[r]}${past.record[r]}${past.timed[r]}`])
    expect(Object.fromEntries(now)).toEqual(Object.fromEntries(Object.entries(AI_ROUTE).filter(([, v]) => v !== READS)))
    expect([...new Set(Object.values(past.cloud))]).toEqual(['×'])
  })
})

describe('新しい操作や動かし方は、上の表に置くまで落ちる', () => {
  it('入口（SURFACES）と回の種類（AI_RUN_SUBJECT_KINDS）', () => {
    expect(Object.keys(WAY_OF).sort()).toEqual([...SURFACES, ...AI_RUN_SUBJECT_KINDS].sort())
  })
  it('業務の操作の種類（OPERATION_KINDS）', () => {
    expect(Object.keys(KIND_ROW).sort()).toEqual([...OPERATION_KINDS].sort())
    expect(Object.values(KIND_ROW).filter(row => typeof row === 'string' && !TABLE.some(([n]) => n === row))).toEqual([])
  })
  it('AI の入口（AI_ROUTES）のうち、GET でないもの', () => {
    expect(Object.keys(AI_ROUTE).filter(r => !r.startsWith('GET ')).sort()).toEqual(AI_ROUTES.filter(r => !r.startsWith('GET ')).sort())
  })
  it('クラウドの入口（CLOUD_RUNNER_ROUTES）', () => {
    expect(Object.values(CLOUD_ROUTE).flat().sort()).toEqual([...CLOUD_RUNNER_ROUTES].sort())
  })
})
