/**
 * とまりの数 on the server (the とまり entrance design 2026-11-30 §8-3, piece T16; notifications.md "とまりの数"):
 * `services/tomari-counts.ts` over the real handle, tables and work switches.
 *
 * Guards (each fails when its check is removed or inverted):
 * - the 5-member floor: a figure from 1–4 members is never answered (nor `reported`), a day with none such not at
 *   all; each figure needs 5 of its own; a family of metrics that add up is answered only when all of its figures
 *   are, so a hidden part cannot be found by subtracting; an owner's or admin's report adds nothing (the reader
 *   could subtract their own numbers);
 * - no per-person data: the figures table has no member column, and the answer holds no user id, no member count
 *   beside `reported`, and a second report of the same member and day (a retry, a second PC) adds nothing;
 * - no text: a body with another key, a string or fraction as a count, a key that is not code-shaped, a count over
 *   its maximum → 400 and nothing written; the table's CHECK refuses a non-code metric; unknown codes are dropped;
 * - company isolation: a report counts in its own company only, the same person in two companies is two reports,
 *   one company's admin never reads another's figures;
 * - a shown figure never moves: the report window (yesterday back 3 days) and the shown days never overlap;
 *   today, the future and older days are refused; who reported is kept a week past the window (a clock stepped
 *   back reopens nothing), then forgotten;
 * - owners and admins read; members and department managers get 403;
 * - the member's 「気づき」 off → a report is refused, nothing written.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { createWorkSwitches, type WorkSwitches } from '../../src/services/work-switches'
import { BAD_TOMARI_COUNTS, createTomariCountService, TOMARI_COUNT_DAY_CLOSED, TOMARI_COUNTS_FORBIDDEN, TOMARI_COUNTS_NOT_TAKEN, type TomariCountService } from '../../src/services/tomari-counts'
import type { Member } from '../../src/services/access'
import { DEFAULT_TASK_SETTINGS } from '../../../shared/core/task-settings'
import { TOMARI_COUNT_FAMILIES, TOMARI_COUNT_MAX, TOMARI_COUNT_METRICS, tomariReportDays, tomariShownDays } from '../../../shared/core/tomari-counts'

const TS = '2026-11-01T00:00:00.000Z'
const MEMBERS = ['u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6']
const ROLES: Record<string, Record<string, string>> = {
  a: { 'u-owner': 'owner', 'u-admin': 'admin', ...Object.fromEntries(MEMBERS.map(u => [u, 'member'])) },
  b: { 'u-zed': 'owner', 'u-1': 'member', 'u-2': 'member', 'u-3': 'member', 'u-4': 'member', 'u-5': 'member' },
}
const m = (userId: string, companyId = 'a'): Member => ({ companyId, userId, role: ROLES[companyId][userId] })
const jst = (local: string) => Date.parse(`${local}:00+09:00`)

let conn: Database.Database
let switches: WorkSwitches
let tomari: TomariCountService
let nowMs: number

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(async () => {
  // Monday 2026-11-16, 10:00 in Japan: reports are taken for 11-13 … 11-15, the admin sees 10-16 … 11-12.
  nowMs = jst('2026-11-16T10:00')
  conn = new Database(':memory:')
  initDatabase(conn)
  const source = sqliteCompanyData(conn)
  for (const co of ['a', 'b']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, co === 'a' ? 'u-owner' : 'u-zed', TS, TS)
    for (const [u, role] of Object.entries(ROLES[co])) {
      conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${u}`, u, co, role, TS, TS)
    }
  }
  const shared = {
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID() },
  }
  switches = createWorkSwitches({ ...shared, settingsOf: () => DEFAULT_TASK_SETTINGS })
  // As composition.ts: とまり comes with the member's own 「気づき」.
  tomari = createTomariCountService({ ...shared, countsTaken: (co, userId) => switches.isOn(co, userId, 'insights'), timeZoneOf: () => 'Asia/Tokyo' })
  for (const co of ['a', 'b']) for (const u of Object.keys(ROLES[co])) ok(await switches.set(m(u, co), { switch: 'insights', on: true }))
})

type Raw = { day: string; metric: string; count: number; members: number }
const raw = (co = 'a') => conn.prepare('SELECT day, metric, count, members FROM tomari_daily_counts WHERE company_id = ? ORDER BY day, metric').all(co) as Raw[]
const report = (userId: string, day: string, counts: Record<string, unknown>, co = 'a') => tomari.report(m(userId, co), { day, counts })
/** Reports for 11-13 (a Friday) made on 11-16; the admin reads on 11-17, when 11-13 is shown. */
const DAY = '2026-11-13'
const readLater = (userId: string, co = 'a') => {
  const at = nowMs
  nowMs = jst('2026-11-17T09:00')
  try { return tomari.counts(m(userId, co)) } finally { nowMs = at }
}

describe('the windows', () => {
  it('reports are taken only for days no admin sees yet, and never for today', () => {
    for (const today of ['2026-11-16', '2026-01-01', '2026-03-01', '2028-02-29']) {
      const open = tomariReportDays(today)
      const shown = tomariShownDays(today)
      expect(open.to < today).toBe(true)
      expect(shown.to < open.from).toBe(true)
    }
    expect(tomariReportDays('2026-11-16')).toEqual({ from: '2026-11-13', to: '2026-11-15' })
    expect(tomariShownDays('2026-11-16')).toEqual({ from: '2026-10-16', to: '2026-11-12' })
  })

  it('today, the future and a day past the window are refused, nothing written', () => {
    for (const day of ['2026-11-16', '2026-11-17', '2026-11-12', '2025-11-14']) {
      expect(report('u-1', day, { spoke: 3 })).toEqual({ ok: false, kind: 'conflict', body: TOMARI_COUNT_DAY_CLOSED })
    }
    expect(raw()).toEqual([])
    expect(ok(report('u-1', '2026-11-15', { spoke: 3 }))).toEqual({ counted: true })
  })

  it('a day the admin can read takes no report any more: two reads can never be subtracted', () => {
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, DAY, { spoke: 2 }))
    const first = ok(readLater('u-owner')).rows
    expect(first).toEqual([{ day: DAY, reported: 5, counts: { spoke: 10 } }])
    // The sixth member's PC comes back on 11-17: 11-13 is closed.
    nowMs = jst('2026-11-17T09:30')
    expect(report('u-6', DAY, { spoke: 7 })).toMatchObject({ ok: false, body: TOMARI_COUNT_DAY_CLOSED })
    expect(ok(readLater('u-owner')).rows).toEqual(first)
  })
})

describe('the 5-member floor', () => {
  it('four members: nothing at all, not even that the day had reports', () => {
    for (const u of MEMBERS.slice(0, 4)) ok(report(u, DAY, { spoke: 5, settled_here: 3 }))
    expect(raw().find(r => r.metric === 'spoke')).toMatchObject({ count: 20, members: 4 })
    expect(ok(readLater('u-owner'))).toEqual({ from: '2026-10-17', to: DAY, minMembers: 5, rows: [] })
  })

  it('each figure needs 5 members of its own', () => {
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, DAY, { spoke: 4, ai_tokens_k: 10 }))
    // Only one member's memo failed: that figure is not answered, the others are.
    ok(report('u-6', DAY, { spoke: 1, memo_failed: 2 }))
    expect(ok(readLater('u-admin')).rows).toEqual([{ day: DAY, reported: 6, counts: { spoke: 21, ai_tokens_k: 50 } }])
  })

  it('a hidden part hides its whole family: no figure under 5 can be found by subtracting', () => {
    // All six spoke and five settled it there; one alone could not (cannot_here from 1 member).
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, DAY, { spoke: 2, settled_here: 2, first_answer_lt5s: 2, ai_tokens_k: 3 }))
    ok(report('u-6', DAY, { spoke: 1, cannot_here: 1, first_answer_ge60s: 1, ai_tokens_k: 3 }))
    const [row] = ok(readLater('u-owner')).rows
    // spoke 11 − settled_here 10 would be u-6's cannot_here: the whole family is left out, the rest stays.
    expect(row).toEqual({ day: DAY, reported: 6, counts: { ai_tokens_k: 18 } })
    // Once every part of the family is from 5 members, all of it shows.
    nowMs = jst('2026-11-17T10:00')
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, '2026-11-14', { spoke: 1, cannot_here: 1 }))
    nowMs = jst('2026-11-18T09:00')
    expect(ok(tomari.counts(m('u-owner'))).rows.find(r => r.day === '2026-11-14')).toEqual({ day: '2026-11-14', reported: 5, counts: { spoke: 5, cannot_here: 5 } })
  })

  it('the families name known metrics, each in one family only', () => {
    const all = TOMARI_COUNT_FAMILIES.flat()
    expect(new Set(all).size).toBe(all.length)
    for (const metric of all) expect(TOMARI_COUNT_METRICS).toContain(metric)
  })

  it('whoever reads the figures is never counted in them: an owner’s or admin’s report adds nothing', () => {
    for (const u of MEMBERS.slice(0, 4)) ok(report(u, DAY, { spoke: 1 }))
    for (const u of ['u-owner', 'u-admin']) expect(ok(report(u, DAY, { spoke: 9 }))).toEqual({ counted: false })
    expect(raw().find(r => r.metric === 'reported')).toMatchObject({ count: 4, members: 4 })
    expect(conn.prepare("SELECT user_id FROM tomari_daily_reports WHERE company_id = 'a' ORDER BY user_id").all()).toEqual(MEMBERS.slice(0, 4).map(user_id => ({ user_id })))
    expect(ok(readLater('u-owner')).rows).toEqual([])
  })
})

describe('no per-person data', () => {
  it('the figures have no member column, and the answer names nobody', () => {
    const cols = (conn.prepare('PRAGMA table_info(tomari_daily_counts)').all() as Array<{ name: string }>).map(c => c.name)
    expect(cols).toEqual(['company_id', 'day', 'metric', 'count', 'members'])
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, DAY, { spoke: 1, ai_tokens_k: 120 }))
    const answer = JSON.stringify(ok(readLater('u-owner')))
    for (const u of MEMBERS) expect(answer).not.toContain(u)
    expect(answer).not.toContain('members"')
  })

  it('one report per member and day: a retry or a second PC adds nothing', () => {
    expect(ok(report('u-1', DAY, { spoke: 3 }))).toEqual({ counted: true })
    expect(ok(report('u-1', DAY, { spoke: 3 }))).toEqual({ counted: false })
    expect(ok(report('u-1', DAY, { spoke: 9, cannot_here: 1 }))).toEqual({ counted: false })
    expect(raw()).toEqual([
      { day: DAY, metric: 'reported', count: 1, members: 1 },
      { day: DAY, metric: 'spoke', count: 3, members: 1 },
    ])
  })

  it('who reported is forgotten a week after the day can take no report', () => {
    ok(report('u-1', DAY, { spoke: 1 }))
    const reporters = () => conn.prepare("SELECT day, user_id FROM tomari_daily_reports WHERE company_id = 'a' ORDER BY day").all()
    // 11-13 takes reports until 11-16; on 11-23 it is still kept, from 11-24 it is gone.
    nowMs = jst('2026-11-23T10:00')
    ok(report('u-2', '2026-11-22', { spoke: 1 }))
    expect(reporters()).toEqual([{ day: DAY, user_id: 'u-1' }, { day: '2026-11-22', user_id: 'u-2' }])
    nowMs = jst('2026-11-24T10:00')
    ok(report('u-3', '2026-11-23', { spoke: 1 }))
    expect(reporters()).toEqual([{ day: '2026-11-22', user_id: 'u-2' }, { day: '2026-11-23', user_id: 'u-3' }])
  })

  it('a server clock stepped back cannot open a day again for a second report', () => {
    ok(report('u-1', DAY, { spoke: 1 }))
    // Days later another report prunes; then the clock is set back to the 16th.
    nowMs = jst('2026-11-20T10:00')
    ok(report('u-2', '2026-11-19', { spoke: 1 }))
    nowMs = jst('2026-11-16T10:00')
    expect(ok(report('u-1', DAY, { spoke: 1 }))).toEqual({ counted: false })
    expect(raw().find(r => r.day === DAY && r.metric === 'spoke')).toMatchObject({ count: 1, members: 1 })
  })
})

describe('no text', () => {
  const refusals: Array<[string, unknown]> = [
    ['not an object', 'spoke 3'],
    ['another key', { day: DAY, counts: { spoke: 1 }, note: '佐藤さんが遅い' }],
    ['a sentence as a key', { day: DAY, counts: { '佐藤さんの件を相談に渡した': 1 } }],
    ['a key with spaces', { day: DAY, counts: { 'asked about the deal': 1 } }],
    ['a key too long', { day: DAY, counts: { [`x${'a'.repeat(48)}`]: 1 } }],
    ['a string count', { day: DAY, counts: { spoke: '3 times, about the A社 deal' } }],
    ['a fraction', { day: DAY, counts: { spoke: 1.5 } }],
    ['a negative', { day: DAY, counts: { spoke: -1 } }],
    ['over the maximum', { day: DAY, counts: { spoke: TOMARI_COUNT_MAX + 1 } }],
    ['a nested object', { day: DAY, counts: { spoke: { text: 'x' } } }],
    ['a day that is not a date', { day: '2026-11-31', counts: { spoke: 1 } }],
    ['a day with words', { day: '2026-11-13 見積の件', counts: { spoke: 1 } }],
    ['no counts', { day: DAY }],
  ]
  for (const [what, body] of refusals) {
    it(`refused: ${what}`, () => {
      expect(tomari.report(m('u-1'), body)).toEqual({ ok: false, kind: 'bad-request', body: BAD_TOMARI_COUNTS })
      expect(raw()).toEqual([])
      expect(conn.prepare('SELECT COUNT(*) AS n FROM tomari_daily_reports').get()).toEqual({ n: 0 })
    })
  }

  it('a code this build does not know is dropped, never stored', () => {
    ok(report('u-1', DAY, { spoke: 1, a_newer_measure: 4 }))
    expect(raw().map(r => r.metric)).toEqual(['reported', 'spoke'])
  })

  it('the table itself refuses a metric that is not code-shaped', () => {
    expect(() => conn.prepare("INSERT INTO tomari_daily_counts (company_id, day, metric, count, members) VALUES ('a', ?, ?, 1, 1)").run(DAY, '佐藤さん')).toThrow(/CHECK/)
    expect(() => conn.prepare("INSERT INTO tomari_daily_counts (company_id, day, metric, count, members) VALUES ('a', ?, ?, 1, 1)").run(DAY, 'two words')).toThrow(/CHECK/)
  })
})

describe('company isolation', () => {
  it('a report counts in its own company only; one company never reads another’s', () => {
    for (const u of MEMBERS.slice(0, 5)) ok(report(u, DAY, { spoke: 1 }))
    // The same people in b are b's own reports, not a second report in a.
    for (const u of MEMBERS.slice(0, 5)) expect(ok(report(u, DAY, { spoke: 10 }, 'b'))).toEqual({ counted: true })
    expect(raw('a').find(r => r.metric === 'spoke')).toMatchObject({ count: 5, members: 5 })
    expect(ok(readLater('u-owner')).rows).toEqual([{ day: DAY, reported: 5, counts: { spoke: 5 } }])
    expect(ok(readLater('u-zed', 'b')).rows).toEqual([{ day: DAY, reported: 5, counts: { spoke: 50 } }])
  })
})

describe('who reads, who reports', () => {
  it('owners and admins read; a member gets 403 and nothing', () => {
    for (const u of ['u-owner', 'u-admin']) expect(readLater(u).ok).toBe(true)
    expect(readLater('u-1')).toEqual({ ok: false, kind: 'forbidden', body: { error: TOMARI_COUNTS_FORBIDDEN } })
  })

  it('the member’s 「気づき」 off: refused, nothing written', async () => {
    ok(await switches.set(m('u-1'), { switch: 'insights', on: false }))
    expect(report('u-1', DAY, { spoke: 1 })).toEqual({ ok: false, kind: 'conflict', body: TOMARI_COUNTS_NOT_TAKEN })
    // M06 (audit 12-17): とまり itself is not off for them (its own switch is on their PC): the words never say so.
    expect(TOMARI_COUNTS_NOT_TAKEN.error).not.toMatch(/とまりはいまオフ/)
    expect(raw()).toEqual([])
  })

  it('「気づきを出す」がオフの人の数は受け取らず、とまりがオフだとは言わない（とまりのスイッチはその人の PC にあり、サーバーには見えない）', async () => {
    ok(await switches.set(m('u-1'), { switch: 'insights', on: false }))
    const refused = report('u-1', DAY, { spoke: 1 })
    expect(refused).toMatchObject({ ok: false, kind: 'conflict' })
    expect(TOMARI_COUNTS_NOT_TAKEN.code).toBe('TOMARI_COUNTS_NOT_TAKEN')
    expect(TOMARI_COUNTS_NOT_TAKEN.error).toContain('「気づきを出す」がオンの人からだけ受け取ります')
    expect(TOMARI_COUNTS_NOT_TAKEN.error).not.toMatch(/とまり(は|が)[^。]*オフ/)
    expect(raw()).toEqual([])
  })
})
