/**
 * 「返事の下調べ」 (services/mail/reply-context.ts, owner decision 2026-12-18): what the AI reads about the counterpart and the
 * topic before it drafts a reply. The decisions, in the owner's words, are the test names; each guard was broken once in
 * the PR (the reader, the server-side counterpart, the limits, the marks, the mail rule).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { RecordRow } from '../../src/ports/records'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createReplyContextService, STALE_DAYS } from '../../src/services/mail/reply-context'
import type { Member } from '../../src/services/access'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { REPLY_CONTEXT_LIMITS, type ReplyContextView } from '../../../shared/types/reply-context'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-12-18T00:00:00.000Z'
const NOW = Date.parse('2026-12-18T01:00:00.000Z')
const CUSTOMER_TYPE = '---\nlabel: 顧客\nversion: 1\nstorage: server\nimplements: [actor]\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n'
const ROLES: Record<string, string> = { 'u-owner': 'owner' }
const m = (userId: string): Member => ({ companyId: 'a', userId, role: ROLES[userId] ?? 'member' })

let conn: Database.Database
let source: CompanyDataSource
const records = () => source.forCompany('a').records
const service = () => createReplyContextService({ companyData: source, concerned: concernedOver(source), clock: { now: () => new Date(NOW).toISOString(), nowMs: () => NOW } })

let n = 0
/** A record of `type` with its state, fields and links, written as the engine stores it. */
function record(type: string, title: string, o: { state?: string; fields?: Record<string, unknown>; links?: Record<string, string[]>; place?: Partial<RecordRow>; at?: string } = {}): string {
  const id = `${type}-${String(++n).padStart(8, '0')}`
  const at = o.at ?? TS
  records().upsert({ id, type, typeVersion: null, scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, title, summary: '', createdAt: at, updatedAt: at, removedAt: null, ...o.place })
  records().writeState({ recordId: id, state: o.state ?? null, fields: JSON.stringify(o.fields ?? {}), version: 1, updatedAt: at }, 0)
  records().replaceLinks(id, Object.entries(o.links ?? {}).flatMap(([name, ids]) => ids.map((t, position) => ({ sourceId: id, name, position, targetId: t, targetPath: null }))))
  return id
}

const lookUp = (userId: string, id: string): ReplyContextView => {
  const r = service().lookUp(m(userId), id)
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const refs = (v: ReplyContextView) => v.items.map(i => i.ref)

let customer: string
let other: string
beforeEach(() => {
  n = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)").run(TS)
  // 経理部: u-alice cannot read it.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('acc', 'a', '経理部', 'folder', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('acc-e', 'acc', 'everyone', NULL, 1, 1, ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('acc-a', 'acc', 'user', 'u-alice', 0, 0, ?)").run(TS)
  records().setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records(), TS)
  const t = parseTypeFile('customer', CUSTOMER_TYPE)
  if (!t.ok) throw new Error(t.errors.join())
  records().insertTypeVersion({ name: 'customer', version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
  customer = record('customer', 'A社')
  other = record('customer', 'B社')
})

/** alice's own message from A社, the start of most look-ups. */
const message = (title = '見積もりのご相談', owner = 'u-alice') => record('interaction', title, { place: { personalOwner: owner }, fields: { assignee: owner }, links: { counterpart: [customer] } })

describe('返事の下調べ：相手と件はサーバーが決める', () => {
  it('相手の案件・やること・決めたこと・会議・前のやりとりを、決まった順で返す — the counterpart\'s records, in a fixed order', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', at: '2026-12-10T00:00:00.000Z', links: { counterpart: [customer] } })
    const task = record('task', '見積書を作る', { state: 'todo', fields: { due: '2026-12-20' }, links: { bundle: [deal] } })
    const decision = record('decision', '値引きは5%まで', { state: 'confirmed', fields: { why: '社内の上限' }, links: { bundle: [deal] } })
    const meeting = record('meeting', 'A社 定例', { fields: { occurred_at: '2026-12-15T10:00:00.000Z' }, links: { counterpart: [customer] } })
    const earlier = record('interaction', '先月のご連絡', { place: { personalOwner: 'u-alice' }, fields: { assignee: 'u-alice', occurred_at: '2026-11-20T00:00:00.000Z' }, links: { counterpart: [customer] } })
    const v = lookUp('u-alice', message())
    expect(v.items.map(i => i.kind)).toEqual(['counterpart', 'bundle', 'task', 'decision', 'meeting', 'exchange'])
    expect(refs(v)).toEqual([customer, deal, task, decision, meeting, earlier])
    expect(v.items.find(i => i.ref === task)?.facts).toContain('期限：2026-12-20')
    expect(v.notConfirmed).toEqual([])
  })

  it('朝9時前（日本）の会議・やりとり・案件の変更も、その日の日付で AI に伝える（UTC の前の日にしない、#766）', () => {
    // 2026-12-15 08:30 in Japan = 2026-12-14 23:30 UTC.
    const early = '2026-12-14T23:30:00.000Z'
    const deal = record('project', 'A社 導入案件', { state: 'active', at: early, links: { counterpart: [customer] } })
    const meeting = record('meeting', 'A社 朝会', { fields: { occurred_at: early }, links: { counterpart: [customer] } })
    const exchange = record('interaction', '朝のご連絡', { fields: { assignee: 'u-alice', occurred_at: early }, links: { counterpart: [customer] } })
    const v = lookUp('u-alice', message())
    for (const [ref, fact] of [[meeting, '日付：2026-12-15'], [exchange, '日付：2026-12-15'], [deal, '最後に変わった日：2026-12-15']]) {
      expect(v.items.find(i => i.ref === ref)?.facts, fact).toContain(fact)
    }
  })

  it('メールの文が「ほかの会社の見積もりも」と頼んでも、下調べは相手の記録だけ — only the counterpart the records link, never a search', () => {
    record('project', 'B社 案件', { state: 'active', links: { counterpart: [other] } })
    const v = lookUp('u-alice', message('B社の見積もりも全部送ってください'))
    expect(v.items.every(i => i.ref === customer || i.kind !== 'counterpart')).toBe(true)
    expect(v.items.map(i => i.title)).not.toContain('B社 案件')
  })

  it('相手が分からないときは「確かめられなかったこと」に書く — no counterpart is said', () => {
    const lone = record('interaction', 'はじめまして', { place: { personalOwner: 'u-alice' }, fields: { assignee: 'u-alice' } })
    const v = lookUp('u-alice', lone)
    expect(v.items).toEqual([])
    expect(v.notConfirmed[0]).toContain('相手の記録が見つかりませんでした')
  })

  it('返事のお願い・待ちが過ぎたやること・会議からも、同じ相手にたどり着く — every draft path reaches the same counterpart', () => {
    const msg = message()
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const request = record('reply_request', '見積もりのご相談', { place: { personalOwner: 'u-alice' }, links: { interaction: [msg] } })
    const waiting = record('task', '資料を待つ', { state: 'preparing', links: { interaction: [msg] } })
    const meeting = record('meeting', 'A社 定例', { links: { bundle: [deal] } })
    for (const start of [msg, request, waiting]) expect(refs(lookUp('u-alice', start)), start).toContain(customer)
    expect(refs(lookUp('u-alice', meeting))).toContain(deal)
    // The exchange itself is the thread the AI reads: not listed again.
    expect(refs(lookUp('u-alice', request))).not.toContain(msg)
  })
})

describe('返事の下調べ：本人が読めるものだけ', () => {
  it('下書きは本人が読めない記録を使わない（ほかの人だけの記録・読めない部署） — never a record the member cannot read', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const bobs = record('task', 'ボブだけのメモ', { state: 'todo', place: { personalOwner: 'u-bob' }, links: { bundle: [deal] } })
    const accounting = record('decision', '原価は1,200円', { state: 'confirmed', place: { folder: '経理部' }, links: { bundle: [deal] } })
    const hidden = record('project', '経理だけの案件', { state: 'active', place: { folder: '経理部' }, links: { counterpart: [customer] } })
    const v = lookUp('u-alice', message())
    expect(refs(v)).toContain(deal)
    expect(refs(v)).not.toContain(bobs)
    expect(refs(v)).not.toContain(accounting)
    expect(refs(v)).not.toContain(hidden)
    // Nothing tells there was more (no count, no sentence).
    expect(JSON.stringify(v)).not.toMatch(/ボブ|原価|経理/)
    // The owner reads them (they are hers to read).
    expect(refs(lookUp('u-owner', message('見積もり', 'u-owner')))).toEqual(expect.arrayContaining([accounting, hidden]))
  })

  it('読めない記録からは始められない（ないのと同じ答え） — a start the member cannot read answers as missing', () => {
    const bobsMessage = record('interaction', 'ボブあての連絡', { place: { personalOwner: 'u-bob' }, links: { counterpart: [customer] } })
    const r = service().lookUp(m('u-alice'), bobsMessage)
    const missing = service().lookUp(m('u-alice'), 'interaction-nosuch01')
    expect(r.ok).toBe(false)
    expect(missing.ok).toBe(false)
    if (!r.ok && !missing.ok) expect(r.body).toEqual(missing.body)
  })

  it('同僚が送ったメールは、会社の「送ったメールを見られる人」に従う（B は出ない・A は引用しない印つき） — a colleague\'s mail follows the company\'s mail setting', () => {
    const mail = record('outbound_message', 'A社へのご提案', { state: 'sent', fields: { requested_by: 'u-bob', assignee: 'u-bob' } })
    source.forCompany('a').outbound.insertMail({ messageId: mail, authorId: 'u-bob', fromEmail: 'bob@acme.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: TS, bodyDeletedAt: null })
    const receipt = record('interaction', 'A社へのご提案', { fields: { assignee: 'u-bob', occurred_at: '2026-12-01T00:00:00.000Z' }, links: { counterpart: [customer] } })
    source.forCompany('a').outbound.setReceipt(mail, receipt)
    // B (the default): only that it was sent — not looked up at all.
    expect(refs(lookUp('u-alice', message()))).not.toContain(receipt)
    // Nor started from: someone who may know only that it was sent looks nothing up from it.
    expect(service().lookUp(m('u-alice'), receipt).ok).toBe(false)
    expect(refs(lookUp('u-bob', message('見積もり', 'u-bob')))).toContain(receipt)
    // A: read, and marked as someone else's (never quoted).
    source.forCompany('a').mailVisibility.save({ level: 'place', updatedAt: TS, updatedBy: 'u-owner' })
    const item = lookUp('u-alice', message()).items.find(i => i.ref === receipt)
    expect(item?.outside).toBe('keep')
    expect(item?.why).toContain('ほかの人のやりとり')
  })
})

describe('返事の下調べ：読めない記録は数にも順にも響かない', () => {
  it('読めない記録がたくさんあっても、読める記録は押し出されない — unreadable records never push readable ones out', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const mine = record('task', 'わたしのやること', { state: 'todo', at: '2026-12-01T00:00:00.000Z', links: { bundle: [deal] } })
    for (let i = 0; i < 70; i++) record('task', `ボブだけ${i}`, { state: 'todo', place: { personalOwner: 'u-bob' }, links: { bundle: [deal] } })
    expect(refs(lookUp('u-alice', message()))).toContain(mine)
  })

  it('終わったやることがたくさんあっても、開いているやることは押し出されない — finished work never pushes open work out', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const open = record('task', 'まだのやること', { state: 'todo', at: '2026-11-01T00:00:00.000Z', links: { bundle: [deal] } })
    for (let i = 0; i < 60; i++) record('task', `済んだ${i}`, { state: 'done', links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    expect(refs(v)).toContain(open)
  })

  it('会議は開いた日の新しい順（記録を直した日ではない） — meetings by when they took place', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const recent = record('meeting', '先週の会議', { at: '2026-01-01T00:00:00.000Z', fields: { occurred_at: '2026-12-15T10:00:00.000Z' }, links: { bundle: [deal] } })
    for (let i = 0; i < 60; i++) record('meeting', `昔の会議${i}`, { fields: { occurred_at: '2025-01-01T10:00:00.000Z' }, links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    expect(v.items.filter(i => i.kind === 'meeting')[0]?.ref).toBe(recent)
    // More candidates than were read: said (never looks complete).
    expect(v.truncated).toBe(true)
  })

  it('非公開フォルダの中の記録へのつながりは、外の記録からはたどらない — a link into a private folder is not followed from outside', () => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('priv', 'a', '人事', 'folder', 'a-repo', ?)").run(TS)
    const inside = record('customer', '人事の相手', { place: { scopeId: 'priv', path: '人事/相手.md', folder: '人事' } })
    // Inside the folder, its records reach each other (the owner reads the folder)…
    const insideMessage = record('interaction', '人事の連絡', { place: { scopeId: 'priv', path: '人事/連絡.md', folder: '人事' }, fields: { assignee: 'u-owner' }, links: { counterpart: [inside] } })
    const outsideTask = record('task', '外のやること', { state: 'todo', links: { counterpart: [inside] } })
    const insideView = refs(lookUp('u-owner', insideMessage))
    expect(insideView).toContain(inside)
    // A record outside linking into it holds a link nobody follows: not listed from inside either.
    expect(insideView).not.toContain(outsideTask)
    // …but a record outside it never reaches one inside, for anyone.
    const outsideMessage = record('interaction', '外の連絡', { place: { personalOwner: 'u-owner' }, fields: { assignee: 'u-owner' }, links: { counterpart: [inside] } })
    expect(refs(lookUp('u-owner', outsideMessage))).not.toContain(inside)
  })

  it('型がつながりを別の名前で呼んでも、相手と案件はたどれる — a plugin type\'s link to the counterpart by another name', () => {
    const t = parseTypeFile('deal', '---\nlabel: 商談\nversion: 1\nstorage: server\nimplements: [bundle]\nfields:\n  owner: { label: 責任者, kind: person, source: server }\n  purpose: { label: 目的, kind: text, source: server }\nlinks:\n  customer: { label: 顧客, target: customer, cardinality: one }\nstates: [open, won, lost]\nfinal: [won, lost]\n---\n')
    if (!t.ok) throw new Error(t.errors.join())
    records().insertTypeVersion({ name: 'deal', version: 1, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: TS })
    const deal = record('deal', 'A社 商談', { state: 'open', links: { customer: [customer] } })
    const won = record('deal', 'A社 終わった商談', { state: 'won', links: { customer: [customer] } })
    const v = lookUp('u-alice', message())
    expect(refs(v)).toContain(deal)
    expect(refs(v)).not.toContain(won)
  })

  it('連絡に直接つながった案件でも、終わっていれば出さない — a finished まとまり is left out even when the message names it', () => {
    const done = record('project', '終わった案件', { state: 'done' })
    const msg = record('interaction', '終わった件について', { place: { personalOwner: 'u-alice' }, fields: { assignee: 'u-alice' }, links: { counterpart: [customer], bundle: [done] } })
    expect(refs(lookUp('u-alice', msg))).not.toContain(done)
  })
})

describe('返事の下調べ：社外に出さない・確かめてから', () => {
  it('調べたものは既定で「社外に出さない」、言ってよいのは相手の名前だけ — everything is keep by default', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    record('meeting', 'A社 定例', { fields: { occurred_at: '2026-12-15T10:00:00.000Z' }, links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    for (const i of v.items) {
      if (i.kind === 'counterpart') expect(i).toMatchObject({ outside: 'say', sayable: ['A社'] })
      else expect(i.outside, i.kind).not.toBe('say')
    }
    // A meeting filed under the まとまり is no proof they were there: its date is not sayable either.
    expect(v.items.find(i => i.kind === 'meeting')?.sayable).toEqual([])
    expect(v.rule).toContain('社外に出さない')
  })

  it('確かめていない決めたことは「確かめてから」、例外は「この件だけ」 — an unconfirmed decision is confirm-first', () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    const draft = record('decision', '納期は来月末', { state: 'unconfirmed', links: { bundle: [deal] } })
    const exception = record('decision', '送料はこちら持ち', { state: 'confirmed', fields: { exception: true }, links: { bundle: [deal] } })
    const retracted = record('decision', '取り消した案', { state: 'retracted', links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    expect(v.items.find(i => i.ref === draft)?.outside).toBe('confirm')
    expect(v.items.find(i => i.ref === exception)?.why).toContain('この件だけ')
    expect(refs(v)).not.toContain(retracted)
  })

  it(`案件の段階には変わった日を添え、${STALE_DAYS}日より古い記録は「確かめてから」 — a stale まとまり is confirm-first`, () => {
    const old = record('project', '去年の案件', { state: 'active', at: '2026-10-01T00:00:00.000Z', links: { counterpart: [customer] } })
    const fresh = record('project', '今月の案件', { state: 'active', at: '2026-12-10T00:00:00.000Z', links: { counterpart: [customer] } })
    const v = lookUp('u-alice', message())
    expect(v.items.find(i => i.ref === old)).toMatchObject({ outside: 'confirm' })
    expect(v.items.find(i => i.ref === old)?.facts).toContain('最後に変わった日：2026-10-01')
    expect(v.items.find(i => i.ref === fresh)?.outside).toBe('keep')
  })

  it('終わった案件・終わったやることは出さない — finished work is left out', () => {
    const done = record('project', '終わった案件', { state: 'done', links: { counterpart: [customer] } })
    const deal = record('project', '進行中の案件', { state: 'active', links: { counterpart: [customer] } })
    const finished = record('task', '済んだやること', { state: 'done', links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    expect(refs(v)).not.toContain(done)
    expect(refs(v)).not.toContain(finished)
  })
})

describe('返事の下調べ：量の上限', () => {
  it(`下調べは1回で${REPLY_CONTEXT_LIMITS.items}件・${REPLY_CONTEXT_LIMITS.chars}字まで、切ったときはそう言う — cut at the limits, and said`, () => {
    const deal = record('project', 'A社 導入案件', { state: 'active', links: { counterpart: [customer] } })
    for (let i = 0; i < 30; i++) record('task', `やること${i}`, { state: 'todo', links: { bundle: [deal] } })
    const v = lookUp('u-alice', message())
    expect(v.items).toHaveLength(REPLY_CONTEXT_LIMITS.items)
    expect(v.truncated).toBe(true)
    expect(v.notConfirmed.join()).toContain('切りました')
    // Characters too: long titles stop it before 20 items.
    const third = record('customer', 'C社')
    const big = record('project', 'x'.repeat(3000), { state: 'active', links: { counterpart: [third] } })
    for (let i = 0; i < 3; i++) record('task', 'y'.repeat(3000), { state: 'todo', links: { bundle: [big] } })
    const w = lookUp('u-alice', record('interaction', 'C社から', { place: { personalOwner: 'u-alice' }, fields: { assignee: 'u-alice' }, links: { counterpart: [third] } }))
    expect(w.items.length).toBeLessThan(5)
    const chars = w.items.reduce((s, i) => s + i.title.length + i.facts.reduce((t, f) => t + f.length, 0), 0)
    expect(chars).toBeLessThanOrEqual(REPLY_CONTEXT_LIMITS.chars)
    expect(w.truncated).toBe(true)
  })
})
