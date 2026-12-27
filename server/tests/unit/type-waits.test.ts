/**
 * A business type's `waits` (shared/core/type-waits.ts, services/type-waits.ts): a record that stays in a state longer
 * than its type says is told to the people the type names — on the real schema, state engine and notices, by the server
 * clock's sweep. Two business types with nothing in common (an application for supplies; a lent machine that is no
 * 「仕事」) go through by their declaration alone. Fictional data only.
 *
 * Guards (each fails without its code):
 * - told only once the time has passed, counted in working time, and only in working hours;
 * - once per entry into the state, person and wait — whatever a restart, a second run or a long stop does; a record that
 *   comes back into the state is a new wait;
 * - counted from a date: from that day whatever the entry was, again by a day put in later; every business day: one notice
 *   a person a day with how many they read;
 * - a record that moved on is told of no more, and its notice is settled;
 * - only people who read the record now; nothing for a plugin turned off, a kind of record in 「見るだけ」, or a wait dropped;
 * - what had passed already when the type began to have the wait is one notice a person, not one each;
 * - every waiting record is reached, however many were told already;
 * - the declaration: refused where it could not be held or would show a state's id; dropped or changed later is fine; a
 *   parser that does not hold it (an older server, a company's own file) refuses it.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { NotificationRow, ToldOutside } from '../../src/ports/notifications'
import type { Member } from '../../src/services/access'
import { createNotificationService, NOTIFICATION_KEEP_DAYS, type NotificationService } from '../../src/services/notifications'
import { createSlackNotices } from '../../src/services/slack-notices'
import { storeBusinessTypes } from '../../src/services/plugins/plugin-service-common'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { applyRecordChanges, currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { compareTypeDefinitions, parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import { companyExtensionConflicts } from '../../../shared/core/plugin-type-upgrade'
import { WAIT_DAYS_MAX, WAIT_LOOK_BACK_DAYS, waitPassed, waitStands } from '../../../shared/core/type-waits'

const CO = 'a'
const TS = '2026-12-01T00:00:00.000Z'
const USERS = ['u-owner', 'u-sakura', 'u-kashiwa', 'u-morita']
const roleOf = (_c: string, u: string) => (USERS.includes(u) ? (u === 'u-owner' ? 'owner' : 'member') : null)
const m = (userId: string): Member => ({ companyId: CO, userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' as const }

const SUPPLIES = (version = 1, waits = `waits:
  no_answer: { state: applying, after: { working_hours: 4 }, notify: [requested_by], say: 承認する人の返事を待っています }`) => `---
label: 備品の申請
version: ${version}
implements: [work]
storage: server
fields:
  requested_by: { label: 頼んだ人, kind: person }
  assignee: { label: 承認する人, kind: person }
  next_actor: { label: 次の人, kind: person }
  waiting_on: { label: 待っている相手, kind: text }
  due: { label: 期限, kind: date }
states: [draft, applying, sent_back, approved]
state_labels: { draft: 下書き, applying: 申請中 }
initial: draft
final: [approved]
actions:
  apply: { label: 申請する, from: [draft, sent_back], to: applying, who: [anyone] }
  send_back: { label: 差し戻す, from: [applying], to: sent_back, who: [anyone] }
  approve: { label: 承認する, from: [applying], to: approved, who: [anyone] }
  hand_over: { label: 頼んだ人を替える, who: [anyone], args: { requested_by: person } }
${waits}
---
`
const LENDING = `---
label: 機材の貸し出し
version: 1
storage: server
fields:
  keeper: { label: 機材の係, kind: person }
  borrower: { label: 借りた人, kind: person }
states: [lent, returned]
state_labels: { lent: 貸し出し中 }
initial: lent
final: [returned]
actions:
  bring_back: { label: 返す, from: [lent], to: returned, who: [anyone] }
waits:
  not_back: { state: lent, after: { business_days: 2 }, notify: [keeper, borrower], say: 機材が戻るのを待っています }
---
`
/** A quote asked of a supplier by a day, and a contract that runs out: nothing in common but a date somebody has to keep. */
const QUOTE = (every = ', every: business_day') => `---
label: 見積もりの依頼
version: 1
storage: server
fields:
  keeper: { label: 担当, kind: person }
  reply_by: { label: 返事の期限, kind: date }
  memo: { label: 覚え書き, kind: text }
states: [asked, got]
state_labels: { asked: 返事待ち }
initial: asked
final: [got]
actions:
  take: { label: 受け取る, from: [asked], to: got, who: [anyone] }
  set_day: { label: 期限を直す, who: [anyone], args: { reply_by: date } }
  note: { label: 覚え書きを書く, who: [anyone], args: { memo: text } }
waits:
  no_reply: { state: asked, after: { past: reply_by, business_days: 1 }, notify: [keeper], say: 返事が来ていなければ、聞き直す番です${every} }
---
`
const parse = (text: string, rules = true) => parseTypeFile('t', text, { rules })
const typeOf = (name: string, text: string): TypeDefinition => {
  const r = parseTypeFile(name, text, { rules: true })
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}

let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let notices: NotificationService
let nowMs: number
let outside: NotificationRow[]
let how: ToldOutside | undefined
let off: Set<string>
const run = (sql: string, ...args: unknown[]) => conn.prepare(sql).run(...args)
/** Japan time. 2026-12-25 is a Friday. */
const at = (local: string) => { nowMs = Date.parse(`${local}:00+09:00`) }
const store = (plugin: string, types: Record<string, TypeDefinition>) => storeBusinessTypes(source, CO, plugin, types, new Date(nowMs).toISOString())
const sweep = (limit = 500) => notices.sweep(CO, limit)
const waitsOf = (userId: string) => {
  const r = notices.list(m(userId))
  if (!r.ok) throw new Error('list')
  return r.value.items.filter(i => i.kind === 'state_waiting')
}
function make(type: string, title: string, fields: Record<string, unknown>, by = 'u-sakura', extra: Record<string, unknown> = {}): string {
  const r = engine.create(m(by), HUMAN, { type, title, fields, ...extra })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value.record.id
}
async function act(id: string, action: string, args?: Record<string, unknown>) {
  const version = source.forCompany(CO).records.states([id])[0].version
  const r = await engine.act(m('u-sakura'), HUMAN, id, action, { expectedVersion: version, ...(args ? { args } : {}) })
  if (!r.ok) throw new Error(JSON.stringify(r.body))
}
async function applied(title = '会議室のモニター', by = 'u-sakura') {
  const id = make('supplies', title, { requested_by: by, assignee: 'u-kashiwa' })
  await act(id, 'apply')
  return id
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  outside = []
  off = new Set()
  at('2026-12-25T17:00')
  const shared = {
    companyData: source, transactions: sqliteTransactions(conn), roleOf,
    clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
  }
  engine = createRecordEngine({ ...shared, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember: (_c, u) => USERS.includes(u), notify: () => {} })
  notices = createNotificationService({
    ...shared, push: () => {}, accounts: { byIds: ids => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }])) },
    outside: (_co, rows, told) => { outside.push(...rows); how = told }, noticeOff: (_co, _kind, type) => type !== null && off.has(type), holidaysOf: () => ['2026-12-29'],
  })
  run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', CO, CO, CO, 'u-owner', TS, TS)
  run("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)", CO, TS)
  run("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('root-r', 'root', 'everyone', NULL, 1, 1, ?)", TS)
  const handle = source.forCompany(CO)
  handle.records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(handle.records, TS)
  for (const p of ['office', 'studio']) {
    run('INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, enabled, mapping_version, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?)', CO, p, '1.0.0', 'f', '', p, TS, 'u-owner')
  }
  store('office', { supplies: typeOf('supplies', SUPPLIES()) })
  store('studio', { lending: typeOf('lending', LENDING) })
})

describe('two businesses with nothing in common, by their declaration alone', () => {
  it('an application nobody answered in four working hours: told to who asked, on the next business day', async () => {
    await applied()
    // Friday 17:00 + one hour that day + three on Monday.
    for (const t of ['2026-12-25T17:55', '2026-12-26T12:00', '2026-12-28T11:59']) { at(t); expect(sweep(), t).toBe(0) }
    at('2026-12-28T12:00')
    expect(sweep()).toBe(1)
    expect(waitsOf('u-sakura').map(i => i.text)).toEqual(['「会議室のモニター」は、12月25日 17:00 から「申請中」のままです。承認する人の返事を待っています'])
    expect(waitsOf('u-kashiwa')).toEqual([])
    expect(outside.map(r => [r.userId, r.kind])).toEqual([['u-sakura', 'state_waiting']])
  })

  it('a machine not brought back in two business days, its type no 「仕事」: told to both people the type names', () => {
    make('lending', '撮影用カメラ', { keeper: 'u-morita', borrower: 'u-sakura' })
    // Mon 28, (29 the company's own day off), Wed 30.
    at('2026-12-30T16:59'); expect(sweep()).toBe(0)
    at('2026-12-30T17:00'); expect(sweep()).toBe(2)
    expect(waitsOf('u-morita')[0].text).toBe('「撮影用カメラ」は、12月25日 17:00 から「貸し出し中」のままです。機材が戻るのを待っています')
    expect(waitsOf('u-sakura')).toHaveLength(1)
  })
})

describe('once, and only while it stands', () => {
  it('a server back after days, in the night: nothing until working hours, then once; run again: nothing more', async () => {
    await applied()
    at('2027-01-13T03:00'); expect(sweep()).toBe(0)
    at('2027-01-13T09:00'); expect(sweep()).toBe(1)
    for (const t of ['2027-01-13T09:05', '2027-01-14T10:00']) { at(t); expect(sweep(), t).toBe(0) }
  })

  it('moved on before the time: nothing; moved on after it: the notice is settled and says so', async () => {
    const early = await applied('先に承認')
    const late = await applied('後で承認')
    at('2026-12-28T10:00'); await act(early, 'approve')
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    expect(waitsOf('u-sakura')[0].settled).toBeUndefined()
    await act(late, 'approve')
    expect(waitsOf('u-sakura')).toMatchObject([{ recordId: late, settled: true, text: '「後で承認」は、しばらく「申請中」で止まっていましたが、そのあと動きました' }])
  })

  it('sent back and applied again: a new wait from the new time, told once more', async () => {
    const id = await applied()
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    await act(id, 'send_back'); await act(id, 'apply')
    at('2026-12-28T15:59'); expect(sweep()).toBe(0)
    at('2026-12-28T16:00'); expect(sweep()).toBe(1)
    expect(waitsOf('u-sakura').map(i => i.settled ?? false).sort()).toEqual([false, true])
  })

  it('a change that leaves the state (another person asked) does not begin it again', async () => {
    const id = await applied()
    at('2026-12-28T11:00'); await act(id, 'hand_over', { requested_by: 'u-morita' })
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    expect(waitsOf('u-morita')).toHaveLength(1)
    expect(waitsOf('u-sakura')).toEqual([])
  })

  it('a notice already forgotten never brings the wait back', async () => {
    await applied()
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    nowMs += (NOTIFICATION_KEEP_DAYS + 1) * 86_400_000
    expect(waitsOf('u-sakura')).toEqual([])
    at('2027-04-01T10:00'); expect(sweep()).toBe(0)
    expect(WAIT_LOOK_BACK_DAYS).toBeLessThan(NOTIFICATION_KEEP_DAYS)
    // …and the longest wait there can be still passes inside the look back.
    expect(waitPassed({ businessDays: WAIT_DAYS_MAX }, { entered: '2027-04-15T10:00', due: null }, '2027-05-28T10:00')).toBe(true)
  })

  it('two waits of one type: each only in its own state, and two in one state each once', async () => {
    store('office', { supplies: typeOf('supplies', SUPPLIES(2, `waits:
  no_answer: { state: applying, after: { working_hours: 2 }, notify: [requested_by], say: 返事を待っています }
  still_none: { state: applying, after: { working_hours: 4 }, notify: [assignee], say: まだ返事がありません }
  not_sent: { state: draft, after: { working_hours: 1 }, notify: [requested_by], say: 申請を待っています }`)) })
    await applied()
    at('2026-12-28T10:00'); expect(sweep()).toBe(1)
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    expect(waitsOf('u-sakura').map(i => i.text)).toEqual([expect.stringContaining('「申請中」のままです。返事を待っています')])
    expect(waitsOf('u-kashiwa').map(i => i.text)).toEqual([expect.stringContaining('まだ返事がありません')])
  })

  it('every waiting record is reached past those told already, a page at a time', async () => {
    for (let i = 0; i < 5; i++) await applied(`申請${i}`)
    at('2026-12-28T12:00')
    const told = [sweep(2), sweep(2), sweep(2), sweep(2)]
    expect(told.reduce((a, b) => a + b)).toBe(5)
    expect(waitsOf('u-sakura')).toHaveLength(5)
  })
})

describe('counted from a date', () => {
  beforeEach(() => store('studio', { quote: typeOf('quote', QUOTE('')) }))
  const quote = (title: string, reply_by: string | null, extra: Record<string, unknown> = {}) => make('quote', title, { keeper: 'u-sakura', ...(reply_by ? { reply_by } : {}) }, 'u-sakura', extra)
  const texts = () => waitsOf('u-sakura').map(i => i.text)
  const LATE = '「棚の見積もり」は、返事の期限（12月25日）を過ぎましたが、「返事待ち」のままです。返事が来ていなければ、聞き直す番です'

  it('the morning of the first business day after that day, once; none without a date', async () => {
    quote('棚の見積もり', '2026-12-25'); quote('日付なし', null); quote('先の日', '2026-12-28')
    for (const t of ['2026-12-25T17:59', '2026-12-26T12:00', '2026-12-28T08:59']) { at(t); expect(sweep(), t).toBe(0) }
    at('2026-12-28T09:00'); expect(sweep()).toBe(1)
    expect(texts()).toEqual([LATE])
    at('2026-12-28T15:00'); expect(sweep()).toBe(0)
  })

  it('another day put in: the notice is settled and says so, and that day is told of in its turn', async () => {
    const id = quote('棚の見積もり', '2026-12-25')
    at('2026-12-28T09:00'); expect(sweep()).toBe(1)
    await act(id, 'note', { memo: '電話した' })
    expect(waitsOf('u-sakura')[0].settled).toBeUndefined()
    await act(id, 'set_day', { reply_by: '2027-01-05' })
    expect(waitsOf('u-sakura')).toMatchObject([{ settled: true, text: '「棚の見積もり」は、返事の期限（12月25日）を過ぎていましたが、そのあと日付が変わりました' }])
    at('2027-01-05T17:00'); expect(sweep()).toBe(0)
    at('2027-01-06T09:00'); expect(sweep()).toBe(1)
    expect(texts()).toContain('「棚の見積もり」は、返事の期限（1月5日）を過ぎましたが、「返事待ち」のままです。返事が来ていなければ、聞き直す番です')
  })

  it('a record long in its state is told of by its date; a date long gone is not', () => {
    quote('長い付き合い', '2027-06-01'); quote('昔の日付', '2026-12-28')
    at('2027-06-02T09:00'); expect(sweep()).toBe(1)
    expect(texts()[0]).toContain('長い付き合い')
  })

  it('past already when the type began to have it: one notice with how many; a day put in afterwards is told as itself', async () => {
    store('studio', { quote: { ...typeOf('quote', QUOTE('')), waits: undefined, version: 2 } })
    for (let i = 0; i < 30; i++) quote(`古い見積もり${i}`, '2026-12-24')
    const id = quote('棚の見積もり', '2027-01-20')
    at('2026-12-28T10:00'); store('studio', { quote: { ...typeOf('quote', QUOTE('')), version: 3 } })
    expect(sweep()).toBe(1)
    expect(texts()).toEqual([expect.stringContaining('「見積もりの依頼」が30件あります')])
    at('2026-12-28T11:00'); await act(id, 'set_day', { reply_by: '2026-12-25' })
    expect(sweep()).toBe(1)
    expect(texts()).toContain(LATE)
  })
})

describe('told again each business day', () => {
  beforeEach(() => store('studio', { quote: typeOf('quote', QUOTE()) }))
  const quote = (title: string, keeper = 'u-sakura') => make('quote', title, { keeper, reply_by: '2026-12-25' })
  const open = (u = 'u-sakura') => waitsOf(u).filter(i => !i.settled).map(i => i.text)

  it('one notice a person a day with how many, whatever runs; the day before is settled; nothing once all moved on', async () => {
    const ids = ['棚', '机', '椅子'].map(t => quote(t)); quote('窓', 'u-morita')
    at('2026-12-28T09:00'); expect(sweep(2)).toBe(2)
    expect(open()).toEqual([expect.stringMatching(/^「.+」など、待ったまま止まっている記録が3件あります（朝の時点）$/)])
    expect(open('u-morita')).toEqual(['「窓」は、返事の期限（12月25日）を過ぎましたが、「返事待ち」のままです。返事が来ていなければ、聞き直す番です'])
    expect(outside).toHaveLength(2)
    at('2026-12-28T16:00'); expect(sweep()).toBe(0)
    await act(ids[0], 'take')
    // The 29th is the company's day off.
    at('2026-12-29T10:00'); expect(sweep()).toBe(0)
    expect(open()).toHaveLength(1)
    at('2026-12-30T10:00'); expect(sweep()).toBe(2)
    expect(open()).toEqual([expect.stringContaining('2件')])
    await act(ids[1], 'take'); await act(ids[2], 'take')
    at('2026-12-31T10:00'); expect(sweep()).toBe(1)
    expect(waitsOf('u-sakura').filter(i => i.settled)).toHaveLength(2)
  })

  it('what passes during the day is in the next morning\'s, so that a day tells once', async () => {
    store('office', { supplies: typeOf('supplies', SUPPLIES(2, `waits:
  no_answer: { state: applying, after: { working_hours: 4 }, every: business_day, notify: [requested_by], say: 返事を待っています }`)) })
    await applied()
    at('2026-12-28T13:00'); expect(sweep()).toBe(0)
    at('2026-12-30T09:00'); expect(sweep()).toBe(1)
    expect(open()).toEqual(['「会議室のモニター」は、12月25日 17:00 から「申請中」のままです。返事を待っています'])
  })

  it('of one record: another day put in settles it, and it is told no more until that day is past', async () => {
    const id = quote('棚')
    at('2026-12-28T09:00'); expect(sweep()).toBe(1)
    await act(id, 'set_day', { reply_by: '2026-12-30' })
    expect(waitsOf('u-sakura')).toMatchObject([{ settled: true, text: '「棚」は、返事の期限を過ぎていましたが、そのあと日付が変わりました' }])
    at('2026-12-30T10:00'); expect(sweep()).toBe(0)
    at('2026-12-31T10:00'); expect(sweep()).toBe(1)
  })

  it('neither counts nor names a record its person does not read, or of a kind not shown to them', () => {
    const hidden = quote('見えない棚'); quote('机')
    run('UPDATE records SET personal_owner = ? WHERE id = ?', 'u-morita', hidden)
    store('office', { supplies: typeOf('supplies', SUPPLIES(2, `waits:
  no_answer: { state: applying, after: { working_hours: 1 }, every: business_day, notify: [requested_by], say: 返事を待っています }`)) })
    make('supplies', '見るだけの種類', { requested_by: 'u-sakura' }, 'u-sakura')
    run("UPDATE record_state SET state = 'applying' WHERE record_id LIKE 'supplies-%'")
    run("UPDATE record_ledger SET to_state = 'applying' WHERE record_id LIKE 'supplies-%'")
    off.add('supplies')
    at('2026-12-28T09:00'); expect(sweep()).toBe(1)
    expect(open()).toEqual([expect.stringContaining('「机」は、返事の期限（12月25日）を過ぎました')])
  })

  it('outside: one message with the count', async () => {
    quote('棚'); quote('机')
    at('2026-12-28T09:00'); sweep()
    const sent: string[] = []
    const slack = createSlackNotices({ companyData: source, sendNoticeDm: async (_co, _u, text) => { sent.push(text); return { ok: true, json: {} } as never }, pause: async () => {} })
    expect(await slack.deliver(CO, outside, how)).toBe(1)
    expect(sent[0]).toContain('待ったまま止まっている記録が2件あります')
  })
})

it('no more than 60 days are looked back, from the entry or from the date it is counted from', () => {
  const wait = (over: object) => ({ state: 'asked', after: { businessDays: 1 }, notify: ['keeper'], say: 'x', every: 'business_day' as const, ...over })
  const told = (w: ReturnType<typeof wait>, entered: string, day: string) => waitStands(w, { state: 'asked', entered, values: { day } }, '2027-03-01T10:00') !== null
  expect([told(wait({}), '2026-12-31T10:00', ''), told(wait({}), '2026-12-30T10:00', '')]).toEqual([true, false])
  const dated = wait({ after: { past: 'day', businessDays: 1 } })
  expect([told(dated, '2025-01-01T10:00', '2026-12-31'), told(dated, '2026-12-31T10:00', '2026-12-30')]).toEqual([true, false])
})

it('repeating no more: what had passed is one notice with how many, not one each', () => {
  store('studio', { quote: typeOf('quote', QUOTE()) })
  for (const t of ['棚', '机', '窓']) make('quote', t, { keeper: 'u-sakura', reply_by: '2026-12-25' })
  at('2026-12-28T09:00'); expect(sweep()).toBe(1)
  store('studio', { quote: { ...typeOf('quote', QUOTE('')), version: 2 } })
  at('2026-12-28T10:00'); expect(sweep()).toBe(1)
  expect(waitsOf('u-sakura')[0].text).toContain('「見積もりの依頼」が3件あります')
})

describe('a type that begins to have a wait', () => {
  const REVISED = (version: number, name = 'no_answer', hours = 4, say = '返事を待っています') =>
    typeOf('supplies', SUPPLIES(version, `waits:\n  ${name}: { state: applying, after: { working_hours: ${hours} }, notify: [requested_by], say: ${say} }`))
  const texts = () => waitsOf('u-sakura').map(i => i.text)

  it('300 records past it already: one notice with how many, never one each; what passes later is told as ever', async () => {
    store('office', { supplies: typeOf('supplies', SUPPLIES(2, '')) })
    for (let i = 0; i < 300; i++) await applied(`古い申請${i}`)
    at('2026-12-28T13:00')
    const later = await applied('入れる少し前')
    at('2026-12-28T15:00'); store('office', { supplies: REVISED(3) })
    expect(sweep(100)).toBe(1)
    expect(texts()).toEqual([expect.stringMatching(/^「古い申請\d+」など、知らせを始めた時点でもう時間が過ぎていた「備品の申請」が300件あります$/)])
    expect(outside).toHaveLength(1)
    expect(sweep(100)).toBe(0)
    at('2026-12-28T17:00'); expect(sweep(100)).toBe(1)
    expect(waitsOf('u-sakura').map(i => i.recordId)).toContain(later)
    // Another name, or another length, is a wait it begins to have: again one line, not 301.
    at('2026-12-30T10:00'); store('office', { supplies: REVISED(4, 'other_name') })
    expect(sweep(100)).toBe(1)
    expect(texts()[0]).toContain('301件')
  }, 60_000)

  it('only one: said as itself, and settled once it moves on', async () => {
    store('office', { supplies: typeOf('supplies', SUPPLIES(2, '')) })
    const id = await applied()
    at('2026-12-28T15:00'); store('office', { supplies: REVISED(3) })
    expect(sweep()).toBe(1)
    expect(texts()).toEqual(['「会議室のモニター」は、12月25日 17:00 から「申請中」のままです'])
    await act(id, 'approve')
    expect(waitsOf('u-sakura')[0].settled).toBe(true)
  })

  it('an update that leaves the wait as it was, or only rewords it, begins nothing: what passed in the night is told as itself', async () => {
    await applied('一つ目'); await applied('二つ目')
    at('2027-01-03T12:00'); store('office', { supplies: REVISED(2, 'no_answer', 4, '言い方を変えました') })
    at('2027-01-04T09:00'); expect(sweep()).toBe(2)
    expect(texts().every(t => t.endsWith('言い方を変えました'))).toBe(true)
  })
})

it('a failure in the waits never holds up the company\'s other notices', () => {
  make('supplies', '期限の過ぎた申請', { requested_by: 'u-sakura', assignee: 'u-kashiwa', due: '2026-12-22' })
  run('DROP TABLE plugin_installs')
  at('2026-12-28T12:00')
  expect(sweep()).toBe(1)
  expect(conn.prepare('SELECT kind FROM notifications').all()).toEqual([{ kind: 'overdue' }])
})

it('counted in business days, what came in outside working hours counts from when they next begin: never told before what came in earlier', () => {
  const passed = (since: string, now: string) => waitPassed({ businessDays: 1 }, { entered: since, due: null }, now)
  // Friday 17:00 → Monday 17:00; Friday 20:00, Saturday and Monday 07:00 → Monday 09:00 → Tuesday 09:00.
  expect([passed('2026-12-25T17:00', '2026-12-28T16:59'), passed('2026-12-25T17:00', '2026-12-28T17:00')]).toEqual([false, true])
  for (const since of ['2026-12-25T20:00', '2026-12-26T10:00', '2026-12-28T07:00']) {
    expect([passed(since, '2026-12-28T20:00'), passed(since, '2026-12-29T08:59'), passed(since, '2026-12-29T09:00')], since).toEqual([false, false, true])
  }
})

it('a record\'s own entries are read for when it entered its state, never the company\'s whole ledger for each (20,000 records: 23 s a run)', async () => {
  await applied()
  const asked: string[] = []
  const seen = new Database(conn.serialize(), { verbose: sql => { asked.push(String(sql)) } })
  sqliteCompanyData(seen).forCompany(CO).records.candidatePage({ types: ['supplies'], finishedSince: { since: TS, finals: [{ type: 'supplies', state: 'applying' }] } }, null, 10)
  const sql = asked.find(q => q.includes('record_ledger l')) as string
  const plan = (seen.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(p => p.detail).filter(d => / l /.test(d))
  expect(plan).toEqual([expect.stringContaining('company_id=? AND record_id=?')])
})

it('25 people whose waits pass at the same time: a Slack message to each, one by one, none dropped for being past the twentieth', async () => {
  const people = Array.from({ length: 25 }, (_, i) => `u-many${i}`)
  USERS.push(...people)
  try {
    for (const p of people) await applied(`${p} の申請`, p)
    at('2026-12-28T12:00'); expect(sweep()).toBe(25)
    const sent: string[] = []
    const pauses: number[] = []
    const slack = createSlackNotices({
      companyData: source, sendNoticeDm: async (_co, userId) => { sent.push(userId); return { ok: true, json: {} } as never },
      pause: async ms => { pauses.push(ms) },
    })
    expect(await slack.deliver(CO, outside)).toBe(25)
    expect([...sent].sort()).toEqual([...people].sort())
    expect(pauses).toHaveLength(24)
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(1_000)
  } finally { USERS.splice(-people.length) }
})

it('told one after another: each message is made right before it goes, of what still waits and is still read then', async () => {
  const ids: Record<string, string> = {}
  for (const p of ['u-sakura', 'u-morita', 'u-kashiwa']) ids[p] = await applied(`${p} の申請`, p)
  at('2026-12-28T12:00'); expect(sweep()).toBe(3)
  const order = outside.map(r => r.userId)
  const sent: string[] = []
  let pauses = 0
  const slack = createSlackNotices({
    companyData: source, sendNoticeDm: async (_co, userId) => { sent.push(userId); return { ok: true, json: {} } as never },
    pause: async () => {
      if (pauses++ > 0) return
      // After the first one's: the second one's is approved, the third one's is no longer theirs to read.
      await act(ids[order[1]], 'approve')
      run('UPDATE records SET personal_owner = ? WHERE id = ?', order[0], ids[order[2]])
    },
  })
  expect(await slack.deliver(CO, outside, how)).toBe(1)
  expect(sent).toEqual([order[0]])
})

describe('who is told', () => {
  it('only a person who reads the record now', async () => {
    const id = make('supplies', '本人だけの申請', { requested_by: 'u-sakura', assignee: 'u-kashiwa' })
    await act(id, 'apply')
    run('UPDATE records SET personal_owner = ? WHERE id = ?', 'u-morita', id)
    at('2026-12-28T12:00')
    expect(sweep()).toBe(0)
  })

  it('a plugin turned off, or a type in 「見るだけ」: nobody', async () => {
    await applied()
    at('2026-12-28T12:00')
    run("UPDATE plugin_installs SET enabled = 0 WHERE plugin_id = 'office'")
    expect(sweep()).toBe(0)
    run("UPDATE plugin_installs SET enabled = 1 WHERE plugin_id = 'office'")
    off.add('supplies')
    expect(sweep()).toBe(0)
    off.clear()
    expect(sweep()).toBe(1)
  })

  it('the kind turned off by the member: no message outside', async () => {
    await applied()
    notices.setSettings(m('u-sakura'), { kinds: { state_waiting: false } })
    at('2026-12-28T12:00')
    sweep()
    expect(outside).toEqual([])
    expect(waitsOf('u-sakura')).toEqual([])
  })
})

describe('the declaration', () => {
  it('a wait dropped: what was being waited for is told of no more; a notice already there keeps true words', async () => {
    await applied('知らせた物')
    at('2026-12-28T12:00'); expect(sweep()).toBe(1)
    await applied('これから')
    const without = typeOf('supplies', SUPPLIES(2, ''))
    expect(compareTypeDefinitions(typeOf('supplies', SUPPLIES()), without)).toMatchObject({ breaking: [], changed: true, versionProblem: null })
    store('office', { supplies: without })
    at('2027-01-05T10:00'); expect(sweep()).toBe(0)
    expect(waitsOf('u-sakura').map(i => i.text)).toEqual(['「知らせた物」は、12月25日 17:00 から「申請中」のままです'])
  })

  it('refused where it could not be held', () => {
    const wait = (over: string) => parse(SUPPLIES(1, `waits:\n  w: ${over}`))
    const good = { state: 'applying', after: '{ working_hours: 4 }', notify: '[requested_by]', say: '返事を待っています' }
    const of = (over: Partial<typeof good>) => { const w = { ...good, ...over }; return wait(`{ state: ${w.state}, after: ${w.after}, notify: ${w.notify}, say: ${w.say} }`) }
    expect(of({}).ok).toBe(true)
    const bad: Array<[Partial<typeof good>, RegExp]> = [
      [{ state: 'approved' }, /終わり/], [{ state: 'nowhere' }, /終わり/], [{ state: 'sent_back' }, /state_labels/],
      [{ after: '{ hours: 4 }' }, /after/], [{ after: '{ working_hours: 0 }' }, /after/], [{ after: '{ working_hours: 1.5 }' }, /after/],
      [{ after: '{ working_hours: 4, business_days: 1 }' }, /after/], [{ after: `{ business_days: ${WAIT_DAYS_MAX + 1} }` }, /after/],
      [{ after: '{ past: due }' }, /after/], [{ after: '{ past: requested_by, business_days: 1 }' }, /past/], [{ after: '{ past: constructor, business_days: 1 }' }, /past/],
      [{ after: '{ past: due, working_hours: 1 }' }, /after/], [{ say: 'x, every: hour' }, /every/],
      [{ notify: '[due]' }, /notify/], [{ notify: '[]' }, /notify/], [{ notify: '["role:boss"]' }, /notify/], [{ say: '""' }, /say/],
    ]
    for (const [over, words] of bad) {
      const r = of(over)
      expect(r.ok, JSON.stringify(over)).toBe(false)
      if (!r.ok) expect(r.errors.join('\n')).toMatch(words)
    }
    expect(wait('{ state: applying, after: { working_hours: 4 }, notify: [requested_by], say: x, send_to: assignee }').ok).toBe(false)
  })

  it('a company\'s file for the type is not taken over it (its file could not hold the waits)', () => {
    const { records, scopes } = source.forCompany(CO)
    sqliteTransactions(conn).run(() => applyRecordChanges(records, {
      repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS, scopes: scopes.listWithRules(),
      changes: [{ path: '.acb/types/supplies.md', text: SUPPLIES(2, '') }],
    }))
    expect(records.problems(10).map(x => x.kind)).toEqual(['type_has_rules'])
    expect(currentTypes(records).get('supplies')?.definition.waits).toBeDefined()
  })

  it('a parser that does not hold it refuses the type; a company\'s widened type without it is said', () => {
    const r = parse(SUPPLIES(), false)
    expect(!r.ok && r.errors.join('\n')).toContain('waits')
    const company = { ...typeOf('supplies', SUPPLIES(1, '')), version: 100 }
    expect(companyExtensionConflicts(company, typeOf('supplies', SUPPLIES())).join('\n')).toContain('waits')
    expect(companyExtensionConflicts(company, typeOf('supplies', SUPPLIES(1, '')))).toEqual([])
  })
})
