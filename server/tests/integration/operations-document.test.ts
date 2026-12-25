/**
 * Integration Test: `compute.document` through the operations door, on the real shelf, services and database — a
 * screen names a record and a document, and gets the approved version's page filled with what the member reads now.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'od-co'
const ts = () => new Date().toISOString()
const FIXTURE = join(__dirname, '../fixtures/plugins/sample-flow')
const FLOW = `
compute:
  quote_total:
    label: 見積もりの金額
    input: { seats: { kind: number } }
    output:
      total: { kind: number }
      lines: { kind: list, of: { name: text, price: number } }
    function: functions/quote.js
documents:
  quote: { label: 見積書, type: deal, template: ui/quote.html, compute: quote_total, input: { seats: seats } }
`
const FN = 'function compute(input) {\n  return { total: input.seats === 999 ? null : input.seats * 1000, lines: [{ name: "基本", price: input.seats * 1000 }] }\n}\n'
const PAGE = '<!doctype html><html><head><title>見積書</title></head><body><p data-acb-value="field.next_step"></p><template data-acb-each="answer.lines"><p data-acb-value="item.name"></p></template><b data-acb-value="answer.total"></b></body></html>'

let services: Json
let db: Json
let shelfDir: string
let deal: string
let hidden: string
const owner = { companyId: CO, userId: 'od-owner', role: 'owner' }
const member = { companyId: CO, userId: 'od-member', role: 'member' }
const colleague = { companyId: CO, userId: 'od-colleague', role: 'member' }

const ask = (args: Json, who: Json = member) => services.operationsDoor.bridge(who, { pluginId: 'sample-flow', version: '0.6.0', op: 'compute.document', args })
const make = (who: Json, title: string, fields: Json, folder?: string): string => {
  const r = services.recordEngine.create(who, { kind: 'human' }, { type: 'deal', title, ...(folder ? { folder } : {}), fields: { assignee: who.userId, ...fields } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-od-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.6.0')
  cpSync(FIXTURE, dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.6.0').replace('\nupgrade:', `${FLOW}\nupgrade:`).replace('  bridge: 1\n', '  bridge: 4\n'))
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8').replace('\nlinks:\n', '\n  seats: { label: 席数, kind: number, source: server }\nlinks:\n'))
  mkdirSync(join(dir, 'functions'))
  writeFileSync(join(dir, 'functions', 'quote.js'), FN)
  writeFileSync(join(dir, 'ui', 'quote.html'), PAGE)
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(['sample-flow@0.6.0'])

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.6.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('od-d', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('od-s', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'od-r1', 'od-s', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'od-r2', 'od-s', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  deal = make(member, '見本の案件A', { seats: 12, next_step: '株式会社みほん 御中' })
  hidden = make(colleague, '見えない案件', { seats: 5, next_step: 'x' }, '営業部')
}, 60_000)

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('compute.document：記録から資料を1つ作る', () => {
  it('記録の欄と、サーバーが計算した金額が入ったページを返し、何から作ったかを添える', async () => {
    const r = await ask({ recordId: deal, document: 'quote' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const value = r.value.value
    expect(value.html).toContain('<p>株式会社みほん 御中</p><p>基本</p><b>12,000</b>')
    expect(value).toMatchObject({ name: '見積書_見本の案件A', from: { recordId: deal, pluginVersion: '0.6.0', compute: 'quote_total' } })
  })
  it('値を渡すことはできない', async () => {
    const r = await ask({ recordId: deal, document: 'quote', values: { total: 1 } })
    expect(r.ok).toBe(false)
  })
  it('読めない記録・無い資料は、同じ一つの断り', async () => {
    const unseen = await ask({ recordId: hidden, document: 'quote' })
    expect(unseen).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(await ask({ recordId: deal, document: 'other' })).toEqual(unseen)
    expect((await ask({ recordId: hidden, document: 'quote' }, colleague)).ok).toBe(true)
  })
  it('空の欄があれば作らず、どの欄かを言う', async () => {
    const r = await ask({ recordId: make(member, '席数なし', { next_step: 'x' }), document: 'quote' })
    expect(r).toMatchObject({ ok: false, body: { code: 'DOCUMENT_EMPTY' } })
    expect(r.body.error).toContain('「席数」')
  })
  it('関数が答えられない時（当たる行が無くて null）は、作らない', async () => {
    const r = await ask({ recordId: make(member, '単価なし', { seats: 999, next_step: 'x' }), document: 'quote' })
    expect(r).toMatchObject({ ok: false, body: { code: 'DOCUMENT_EMPTY' } })
  })
  it('計算している間に記録が変わったら、古い金額の資料を渡さない', async () => {
    const id = make(member, '途中で変わる', { seats: 1, next_step: 'x' })
    // The function runs in a process of its own: written over and over, the record is another one by its answer.
    const bump = db.prepare('UPDATE record_state SET version = version + 1 WHERE company_id = ? AND record_id = ?')
    const writing = setInterval(() => { bump.run(CO, id) }, 1)
    const answer = await ask({ recordId: id, document: 'quote' })
    clearInterval(writing)
    expect(answer).toMatchObject({ ok: false, body: { code: 'DOCUMENT_CHANGED' } })
  })
})

describe('記録から作った資料をメールに付ける（添付の ask と record）', () => {
  const sent: string[] = []
  let mail: Json
  let n = 0
  const pdf = () => Buffer.from(`%PDF-1.7\n${++n}\n`)
  const human = { kind: 'human' }
  const byAi = { kind: 'ai', source: 'claude-code' }
  let asking: Json
  const page = async (recordId: string, over: Json = {}) => {
    const r = await mail.askDocument(member, asking.id, { recordId, document: '見積書', ...over })
    return r.ok ? { ok: true, value: r.value.page } : r
  }
  const newDraft = async (recordId: string) => {
    const to = (await mail.recipients(member, { bundleId: recordId })).value.recipients.find((r: Json) => r.email.startsWith(colleague.userId)).ref
    const made = await mail.create(member, byAi, { bundleId: recordId, toRefs: [to], subject: `見積書 ${++n}`, body: '合計は 1,800,000 円です。' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    return made.value.draft
  }
  const change = (id: string, fields: Json) => db.prepare('UPDATE record_state SET fields = json_patch(fields, ?), version = version + 1 WHERE company_id = ? AND record_id = ?').run(JSON.stringify(fields), CO, id)
  const attach = (d: Json, doc: Json, replaces?: string) => mail.attach(member, replaces ? human : byAi, d.id, { expectedVersion: d.version, name: doc.name, contentBase64: pdf().toString('base64'), record: doc.record, ...(replaces ? { replaces } : {}) })
  const send = (d: Json) => mail.send(member, d.id, { hash: d.hash, attachmentsShown: d.attachments.map((a: Json) => a.sha256) })
  /** The AI's draft with the record's quote attached, as the app makes it. */
  async function drafted(recordId: string): Promise<Json> {
    const r = attach(await newDraft(recordId), (await page(recordId)).value)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value.draft
  }

  beforeAll(async () => {
    const { createOutboundMailService } = await import('../../src/services/mail/outbound-mail')
    const { createFixedPayloads } = await import('../../src/services/fixed-payloads')
    const { createServiceRecordWriter } = await import('../../src/services/record-engine')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    const { systemClock, randomIds, sha256Bytes, sha256TokenDigest } = await import('../../src/adapters/system')
    const companyData = sqliteCompanyData(db)
    const base = { companyData, transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds, roleOf: () => 'member' as const }
    mail = createOutboundMailService({
      corrections: { sendRefusal: () => null, standsFor: (_co, id) => id, chainOf: (_co, runId) => [runId] },
      ...base, dailySendLimit: 300, writer: createServiceRecordWriter({ ...base, isMember: () => true, notify: () => {} }), payloads: createFixedPayloads({ companyData, clock: systemClock }),
      digest: text => sha256TokenDigest.digest(text), digestBytes: sha256Bytes, companyIds: () => [CO], meetingAttendees: async () => null,
      members: () => [member, colleague].map(m => ({ userId: m.userId, email: `${m.userId}@example.com`, name: m.userId })), bundleContacts: async () => ({ ok: false, reason: 'x' }),
      mail: { senderAccount: async () => ({ ok: true, account: `${member.userId}@example.com` }), send: async (_c, _u, m) => { sent.push(JSON.stringify(m)); return { ok: true, json: { id: `gm-${sent.length}` } } } },
      documents: {
        typeOf: (m, id) => { const r = services.records.detailNow(m, id); return r.ok ? r.value.record.type : null },
        plugins: async () => [{ id: 'sample-flow', version: '0.6.0', manifest: services.pluginShelf.find(CO, 'sample-flow', '0.6.0').pkg.manifest }],
        make: (m, p, args) => services.operationsDoor.outboundMail(m, { pluginId: p.id, version: p.version, args }),
      },
    })
    asking = await newDraft(deal)
  })

  it('記録と資料の名前だけで、いまの記録のページがもらえる。名前は画面の名前でも、1つだけなら無しでもよい', async () => {
    const r = await page(deal)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value).toMatchObject({ name: '見積書_見本の案件A.pdf', record: { id: deal, plugin: 'sample-flow', document: 'quote', digest: expect.stringMatching(/^[0-9a-f]{64}$/) } })
    expect(r.value.html).toContain('<b>12,000</b>')
    expect(await page(deal, { document: undefined })).toEqual(r)
    expect(await page(deal, { document: 'quote' })).toEqual(r)
    expect(await page(deal, { document: '注文書' })).toMatchObject({ ok: false, body: { error: expect.stringContaining('「見積書」') } })
  })

  it('読めない記録と、無い記録は、同じ断り', async () => {
    const unseen = await page(hidden)
    expect(unseen).toMatchObject({ ok: false, body: { code: 'DOCUMENT_NOT_FOUND' } })
    expect(await page('deal-000000000000')).toEqual(unseen)
  })

  it('ほかの人の下書きからは、頼めない', async () => {
    expect(await mail.askDocument(colleague, asking.id, { recordId: deal })).toMatchObject({ ok: false, body: { code: 'MAIL_NOT_FOUND' } })
  })

  it('アプリの本番の配線でも、同じページがもらえる', async () => {
    expect((await services.outboundMail.askDocument(member, asking.id, { recordId: deal })).value.page).toEqual((await page(deal)).value)
  })

  it('名前に / のある記録でも、名前は切れない', async () => {
    expect((await page(make(member, 'みほん/東京', { seats: 1, next_step: 'x' }))).value.name).toBe('見積書_みほん_東京.pdf')
  })

  it('記録が付けた時のままなら、1回押せば送れる', async () => {
    const d = await drafted(make(member, 'そのまま', { seats: 2, next_step: 'x' }))
    expect(d.attachments[0].record).toMatchObject({ document: 'quote' })
    expect(d.attachments[0].record.changed).toBeUndefined()
    const before = sent.length
    const r = await send(d)
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, value: { outcome: 'sent' } })
    expect(sent.length).toBe(before + 1)
  })

  it('付けたあとに記録が変わったら、送らない。新しい PDF に入れ替えれば送れ、本文が古いままだと言う', async () => {
    const id = make(member, '金額が変わる', { seats: 1800, next_step: 'x' })
    const d = await drafted(id)
    change(id, { seats: 1230 })
    const before = sent.length
    expect(await send(d)).toMatchObject({ ok: false, body: { code: 'DOCUMENT_CHANGED', error: expect.stringContaining('ファイルを外すと') } })
    // The press of a set asks this first.
    expect(await mail.filesRefusal(member, d.id)).toMatchObject({ ok: false, body: { code: 'DOCUMENT_CHANGED' } })
    expect(sent.length).toBe(before)
    const now = (await page(id)).value
    expect(now.html).toContain('<b>1,230,000</b>')
    const renewed = attach(d, now, d.attachments[0].sha256).value.draft
    expect(renewed).toMatchObject({ lastChangedBy: 'ai', attachments: [{ record: { digest: now.record.digest, changed: true } }] })
    expect(await mail.filesRefusal(member, d.id)).toBeNull()
    const after = await send(renewed)
    expect(after).toMatchObject({ ok: true })
    expect(after.value.draft.attachments[0].record.changed).toBeUndefined()
    expect(sent.length).toBe(before + 1)
  })

  /** 180万円の本文のまま、記録だけが 123万円になった下書き。 */
  async function moved(title: string) {
    const id = make(member, title, { seats: 1800, next_step: 'x' })
    const d = await drafted(id)
    change(id, { seats: 1230 })
    return { d, now: (await page(id)).value }
  }
  const reword = async (who: Json, d: Json, over: Json) => (await mail.update(member, who, d.id, { expectedVersion: d.version, ...over })).value.draft
  const POLITE = { body: 'お世話になっております。合計は 1,800,000 円でございます。' }

  it('AI が言い回しだけ直しても「変わった」は残る：PDF の作り直しが、直しの後でも前でも', async () => {
    const after = await moved('直しの後に作り直す')
    const polite = await reword(byAi, after.d, POLITE)
    // Told at once, before any card renewed the PDF, with the digest to name.
    expect(polite.attachments[0].record).toMatchObject({ now: after.now.record.digest })
    expect(attach(polite, after.now, after.d.attachments[0].sha256).value.draft.attachments[0].record.changed).toBe(true)

    const before = await moved('直しの前に作り直す')
    const renewed = attach(before.d, before.now, before.d.attachments[0].sha256).value.draft
    expect((await reword(byAi, renewed, POLITE)).attachments[0].record).toMatchObject({ changed: true, now: before.now.record.digest })
  })

  it('AI が、読み直した資料を名指しして本文を直したら「変わった」は消える。前の資料の名指しでは消えない', async () => {
    const { d, now } = await moved('読み直す')
    const old = await reword(byAi, d, { ...POLITE, documentsRead: [d.attachments[0].record.digest] })
    expect(old.attachments[0].record.now).toBe(now.record.digest)
    const right = await reword(byAi, old, { body: '合計は 1,230,000 円です。', documentsRead: [now.record.digest] })
    expect(right.attachments[0].record.now).toBeUndefined()
    expect(attach(right, now, d.attachments[0].sha256).value.draft.attachments[0].record.changed).toBeUndefined()
  })

  it('本人がカードを見て本文を直したら「変わった」は消え、宛先だけの直しでは消えない（カードは件名と本文もいっしょに送る）', async () => {
    const { d, now } = await moved('本人が直す')
    const renewed = attach(d, now, d.attachments[0].sha256).value.draft
    const cc = await reword(human, renewed, { subject: renewed.subject, body: renewed.body, ccRefs: [] })
    expect(cc.attachments[0].record.changed).toBe(true)
    expect((await reword(human, cc, { body: '合計は 1,230,000 円です。' })).attachments[0].record.changed).toBeUndefined()
  })

  it('ページが変わっても PDF が同じ中身なら、元の情報だけが新しくなり、送れる', async () => {
    const id = make(member, '同じ見た目', { seats: 1800, next_step: 'x' })
    const d = await drafted(id)
    change(id, { seats: 1230 })
    const { sha256 } = d.attachments[0]
    const { bytes } = mail.attachmentFile(member, d.id, sha256).value
    const now = (await page(id)).value
    const r = mail.attach(member, human, d.id, { expectedVersion: d.version, name: d.attachments[0].name, contentBase64: Buffer.from(bytes).toString('base64'), record: now.record, replaces: sha256 })
    expect(r.value.draft.attachments).toMatchObject([{ sha256, record: { digest: now.record.digest, changed: true } }])
    expect((await send(r.value.draft)).ok).toBe(true)
  })

  it('記録を読めなくなったら、送らずに、どうすればよいかを言う', async () => {
    const id = make(member, '消える', { seats: 3, next_step: 'x' })
    const d = await drafted(id)
    change(id, { seats: null })
    const before = sent.length
    const r = await send(d)
    expect(r).toMatchObject({ ok: false, body: { code: 'DOCUMENT_NOT_MADE', error: expect.stringMatching(/「席数」.*ファイルを外すと/) } })
    expect(sent.length).toBe(before)
    const off = mail.detach(member, human, d.id, d.attachments[0].sha256, d.version).value.draft
    expect((await send(off)).ok).toBe(true)
  })

  it('何から作ったかの形が違う添付は受け取らない', async () => {
    const d = await drafted(make(member, '形', { seats: 3, next_step: 'x' }))
    expect(attach(d, { name: 'a.pdf', record: { id: deal, plugin: '../x', document: 'quote', digest: 'a'.repeat(64) } })).toMatchObject({ ok: false, body: { code: 'ATTACHMENT_INVALID' } })
  })

  // Last: the plugin moves on to a newer version here, for good.
  it('プラグインを新しくしても、前の版で進行中の仕事があるために「どちらか選んで」にならない。付け終えた見積書は、今の版で確かめ直す', async () => {
    const id = make(member, '版が上がる', { seats: 2, next_step: 'x' })
    const d = await drafted(id)
    const older = join(shelfDir, 'sample-flow@0.6.0')
    const newer = join(shelfDir, 'sample-flow@0.7.0')
    cpSync(older, newer, { recursive: true })
    writeFileSync(join(newer, 'plugin.yaml'), readFileSync(join(newer, 'plugin.yaml'), 'utf8').replace('version: 0.6.0', 'version: 0.7.0'))
    writeFileSync(join(newer, 'ui', 'quote.html'), PAGE.replace('<body>', '<body><h1>新しい見積書</h1>'))
    expect((await services.pluginShelf.load()).refused).toEqual([])
    // A step of another deal's work goes on with the version it began with.
    db.prepare(`INSERT INTO plugin_step_pins (company_id, record_id, plugin_id, step, source, version, skill, fingerprint, pinned_at, updated_at) VALUES (?, ?, 'sample-flow', 'x', 'plugin', '0.6.0', NULL, ?, ?, ?)`)
      .run(CO, deal, services.pluginShelf.find(CO, 'sample-flow', '0.6.0').fingerprint, ts(), ts())
    const moved = await services.plugins.install(owner, 'sample-flow', { version: '0.7.0', keyId: null })
    expect(moved.ok, JSON.stringify(moved)).toBe(true)
    const listed = async () => (await services.pluginDistribution.pluginsFor(CO)).map((p: Json) => `${p.version} ${p.use}`)
    expect(await listed()).toEqual(['0.6.0 pinned', '0.7.0 current'])

    const asked = await services.outboundMail.askDocument(member, asking.id, { recordId: id, document: '見積書' })
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true })
    expect(asked.value.page.html).toContain('新しい見積書')
    // The one attached before is made again the way its send makes it (its record, plugin and document): by the version of
    // now. It looks different, so it is renewed and sent, not stuck.
    const { plugin, document } = asked.value.page.record
    const again = await services.outboundMail.askDocument(member, asking.id, { recordId: id, plugin, document })
    expect(again.value.page).toEqual(asked.value.page)
    expect(asked.value.page.record.digest).not.toBe((await page(id)).value.record.digest)
    const renewed = attach(d, asked.value.page, d.attachments[0].sha256).value.draft
    expect(renewed.attachments[0].record).toMatchObject({ digest: asked.value.page.record.digest })
  })
})
