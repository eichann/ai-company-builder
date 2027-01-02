/**
 * 見守り (shared/core/site-watches.ts, services/site-watches.ts) over a real database and the test's clock: a payment
 * waited for, and an evaluation still blank. It tells the member who asked and nobody else. Names are made up.
 */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { watchOutsideText, type SiteWatchPlan, type WatchSeen } from '../../../shared/core/site-watches'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { initDatabase } from '../../src/db'
import { createSiteWatches, type SiteWatches, type WatchAnswer } from '../../src/services/site-watches'

const DAY = 86_400_000
/** 2027-01-04 10:00 in Japan. */
const T0 = Date.parse('2027-01-04T01:00:00.000Z')
const CO = 'co-1'
const sakura = { companyId: CO, userId: 'u-sakura' }
const hayashi = { companyId: CO, userId: 'u-hayashi' }
const PAYMENT: SiteWatchPlan = { kind: 'watch', v: 1, recordId: 'task-1', title: 'A社の7月分の入金', until: '入金済になった', site: 'ledger.example', keys: ['A社', '7月'], due: null }
const done: WatchSeen = { is: 'done' }
const notYet: WatchSeen = { is: 'not_yet' }
const unsure: WatchSeen = { is: 'unsure' }

const empty = (() => {
  const db = new Database(':memory:')
  initDatabase(db)
  db.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, 'u-sakura', 'x', 'x')").run(CO, CO, CO)
  return db.serialize()
})()

let conn: Database.Database
let now: number
let members: string[]
let record: 'read' | 'gone' | 'unsure'
let told: Array<{ userId: string; key: string }>
let svc: SiteWatches
let n: number

beforeEach(() => {
  conn = new Database(empty)
  conn.pragma('foreign_keys = ON')
  now = T0
  members = ['u-sakura', 'u-hayashi']
  record = 'read'
  told = []
  n = 0
  svc = createSiteWatches({
    companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn), clock: { now: () => new Date(now).toISOString(), nowMs: () => now },
    ids: { newId: () => `id-${++n}`, newToken: () => `t-${++n}` },
    isMember: (_c, userId) => members.includes(userId), recordNow: () => record, timeZoneOf: () => 'Asia/Tokyo',
    tell: (_c, userId, key) => { told.push({ userId, key }); return undefined },
  })
})

function value<T>(o: WatchAnswer<T>): T {
  if (!o.ok) throw new Error(o.refused)
  return o.value
}
const code = (o: WatchAnswer<unknown>) => (o.ok ? 'ok' : o.refused)
const made = (plan: Partial<SiteWatchPlan> = {}, pressId = 'press-0001') => value(svc.register(sakura, { ...PAYMENT, ...plan }, pressId)).id
const look = (id: string, seen: WatchSeen) => value(svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, seen))
const words = () => told.map(t => svc.notice(sakura, t.key)?.text)
const view = (id: string) => svc.listOwn(sakura).find(w => w.id === id)!

describe('one ends once, and only what was read for certain ends it as met', () => {
  it('done: told once', () => {
    const id = made()
    expect(look(id, notYet)).toEqual({ is: 'noted' })
    expect(told).toEqual([])
    expect(look(id, done)).toEqual({ is: 'ended', why: 'met' })
    expect(told).toEqual([{ userId: 'u-sakura', key: `site_watch:${id}:1` }])
    expect(svc.notice(sakura, told[0].key)).toEqual({ text: '「A社の7月分の入金」：動きがありました。', outside: '「A社の7月分の入金」に動きがありました。ACB で確かめてください。', recordId: 'task-1' })
    expect(code(svc.startLook(sakura, id))).toBe('not_found')
    svc.sweep(CO)
    expect(told).toHaveLength(1)
  })

  it('a look that could not tell never ends it; three in a row are said once, and looking goes on', () => {
    const id = made()
    for (let i = 0; i < 5; i++) expect(look(id, unsure)).toEqual({ is: 'noted' })
    expect(words()).toEqual(['「A社の7月分の入金」：様子を確かめられない状態が続いています。サイトの画面で確かめてください。見守りは続けます。'])
    expect(view(id).endedAt).toBeNull()
    look(id, notYet)
    for (let i = 0; i < 3; i++) look(id, unsure)
    expect(told).toHaveLength(2)
  })

  it('the newest look’s one answer, while it is fresh', () => {
    const id = made()
    const first = value(svc.startLook(sakura, id)).lookId
    const second = value(svc.startLook(sakura, id)).lookId
    expect(code(svc.answer(sakura, id, first, done))).toBe('look_over')
    now += 11 * 60_000
    expect(code(svc.answer(sakura, id, second, done))).toBe('look_over')
    const third = value(svc.startLook(sakura, id)).lookId
    value(svc.answer(sakura, id, third, notYet))
    expect(code(svc.answer(sakura, id, third, done))).toBe('look_over')
  })
})

describe('its day is the program’s to judge, and passing it is another notice than met', () => {
  it('not yet on the day itself goes on; the day after, overdue', () => {
    const id = made({ due: '2027-01-05' })
    now = T0 + DAY
    expect(look(id, notYet)).toEqual({ is: 'noted' })
    now = T0 + 2 * DAY
    expect(look(id, notYet)).toEqual({ is: 'ended', why: 'overdue' })
    expect(words()).toEqual(['「A社の7月分の入金」：期限（1月5日）を過ぎました。最後に確かめた時（1月6日）は、まだでした。見守りはここで終わります。'])
  })

  it('the next look is right after the day', () => {
    const id = made({ due: '2027-01-04' })
    look(id, notYet)
    expect(view(id).nextAt).toBe('2027-01-04T15:00:00.000Z')
  })

  it('nobody could look: the clock ends it a day later, and says what it does not know', () => {
    const id = made({ due: '2027-01-05' })
    now = T0 + 2 * DAY
    svc.sweep(CO)
    expect(view(id).endedAt).toBeNull()
    now = T0 + 3 * DAY
    svc.sweep(CO)
    expect(view(id).endReason).toBe('overdue')
    expect(words()).toEqual(['「A社の7月分の入金」：期限（1月5日）を過ぎました。様子は確かめられませんでした。サイトで確かめてください。見守りはここで終わります。'])
  })

  it('unsure after the day does not end it as 「まだ」', () => {
    const id = made({ due: '2027-01-04' })
    now = T0 + DAY
    expect(look(id, unsure)).toEqual({ is: 'noted' })
  })

  it('met after the day says that when it happened is not known', () => {
    const id = made({ due: '2027-01-04' })
    now = T0 + DAY
    look(id, done)
    expect(words()[0]).toContain('期限（1月4日）の後に確かめたので')
  })

  it('one with no day ends after 90 days, and one nobody looks at is said once', () => {
    const id = made()
    now = T0 + 4 * DAY
    svc.sweep(CO)
    svc.sweep(CO)
    expect(words()).toEqual(['「A社の7月分の入金」：しばらく見に行けていません。このパソコンで ACB を開き、サイトにログインできるかと、設定の「ブラウザ操作」を確かめてください。見守りは続けます。'])
    now = T0 + 91 * DAY
    svc.sweep(CO)
    expect(view(id).endReason).toBe('expired')
  })
})

describe('what is kept and who is told', () => {
  it('no word of the screen is kept, whatever is sent', () => {
    const id = made()
    look(id, { is: 'done', said: '残り 120,000円' } as WatchSeen)
    const kept = JSON.stringify([conn.prepare('SELECT * FROM site_watches').all(), conn.prepare('SELECT * FROM site_watch_events').all(), view(id), words()])
    expect(kept).not.toContain('120,000')
  })

  it('a record that cannot be read now hides its words, in the list and in a notice', () => {
    const id = made()
    look(id, done)
    record = 'unsure'
    expect(view(id)).toMatchObject({ title: null, until: null, site: null, keys: null })
    expect(svc.notice(sakura, told[0].key)).toBeNull()
  })

  it('nothing outside carries the state’s word or a day', () => {
    for (const kind of ['met', 'overdue', 'expired', 'record_gone', 'unreadable', 'not_looked'] as const) expect(watchOutsideText(kind, '件'), kind).not.toMatch(/[0-9]|画面/)
  })

  it('another member sees, stops, looks at and reads nothing of it', () => {
    const id = made()
    look(id, done)
    expect(svc.listOwn(hayashi)).toEqual([])
    expect(code(svc.stop(hayashi, id))).toBe('not_found')
    expect(code(svc.startLook(hayashi, id))).toBe('not_found')
    expect(code(svc.answer(hayashi, id, 'x', done))).toBe('not_found')
    expect(svc.notice(hayashi, told[0].key)).toBeNull()
  })

  it('the member’s own stop and one who left are told nothing; a record gone is said without its name', () => {
    const a = made()
    value(svc.stop(sakura, a))
    const b = made({}, 'press-0002')
    svc.ownerLeft(CO, 'u-sakura')
    expect([view(a).endReason, view(b).endReason, told.length]).toEqual(['person', 'owner_gone', 0])
    const c = made({}, 'press-0003')
    record = 'gone'
    svc.sweep(CO)
    expect(view(c).endReason).toBe('record_gone')
    expect(words()).toEqual(['元の仕事が見られなくなったので、見守りを1つ終わりました。'])
  })

  it('its words go 30 days after the end', () => {
    const id = made()
    value(svc.stop(sakura, id))
    now = T0 + 31 * DAY
    svc.sweep(CO)
    expect(conn.prepare('SELECT title, until_text, site, keys, thing_key FROM site_watches').get()).toEqual({ title: null, until_text: null, site: null, keys: null, thing_key: null })
  })
})

describe('asked twice, or wrongly', () => {
  it('the same press makes one; the same thing is one at a time, however its words are ordered', () => {
    const id = made()
    expect(made()).toBe(id)
    expect(code(svc.register(sakura, { ...PAYMENT, recordId: 'task-2', keys: ['7月', 'Ａ社'] }, 'press-0002'))).toBe('same_thing')
    expect(code(svc.register(sakura, { ...PAYMENT, keys: ['B社'] }, 'press-0003'))).toBe('in_force')
    // Another member's is theirs, of the same thing on the very same record too: nobody learns that somebody else watches it.
    expect(code(svc.register(hayashi, PAYMENT, 'press-0001'))).toBe('ok')
  })

  it('a shape it does not know, a day gone by, an unread record: nothing is made', () => {
    for (const bad of [{ kind: 'remind' }, { v: 2 }, { keys: [] }, { due: '2027-01-03' }, { due: '7月末' }, { site: 'https://x' }]) {
      expect(code(svc.register(sakura, { ...PAYMENT, ...bad } as SiteWatchPlan, 'press-0001')), JSON.stringify(bad)).toBe('bad_plan')
    }
    record = 'gone'
    expect(code(svc.register(sakura, PAYMENT, 'press-0001'))).toBe('no_record')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM site_watches').get()).toEqual({ n: 0 })
  })

  it('ten at once and no more', () => {
    for (let i = 0; i < 10; i++) made({ recordId: `task-${i}`, keys: [`会社${i}`] }, `press-100${i}`)
    expect(code(svc.register(sakura, { ...PAYMENT, recordId: 'task-x', keys: ['other'] }, 'press-2000'))).toBe('too_many')
  })
})
