/**
 * 任せた催促 (shared/core/entrusted-reminders.ts, services/mail/entrusted-reminders.ts) over a real database, a fake sender
 * and the test's clock. Two different things waited for go through the same code: a request someone must approve, and a
 * lent thing someone must give back. Names are made up.
 */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { companyNow, companyTimeMs } from '../../../shared/core/calendar'
import { reminderNoticeText, type ReminderNotice, type Standing } from '../../../shared/core/entrusted-reminders'
import type { SendFailureKind } from '../../../shared/core/send-outcome'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { restoreCompanyRows } from '../../src/adapters/sqlite/company-archive'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { initDatabase } from '../../src/db'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { createEntrustedReminders, REMINDER_INTERRUPTED_MS, type EntrustedReminders, type ReminderAnswer, type ReminderPlan } from '../../src/services/mail/entrusted-reminders'

const T0 = Date.parse('2026-11-25T00:00:00.000Z')
const H = 3_600_000
/** The company's local time, as a screen shows it. */
const at = (ms: number) => companyNow(ms, 'Asia/Tokyo')
const iso = (ms: number) => new Date(ms).toISOString()
const CO = 'co-1'
const sakura = { companyId: CO, userId: 'u-sakura' }
const hayashi = { companyId: CO, userId: 'u-hayashi' }

const SUBJECTS: Array<[string, ReminderPlan]> = [
  ['承認を待つ申請', {
    title: '北浜精機さまの契約の申請', recordId: 'request-aaaaaa', subject: 'R-1042', recipients: ['u-kashiwagi', 'u-morishita'],
    rounds: [
      { from: at(T0 + H), until: at(T0 + 3 * H), body: '契約の申請の件です。ご確認をお願いできますか。' },
      { from: at(T0 + 5 * H), until: at(T0 + 7 * H), body: '契約の申請の件です。明日の夕方までにお願いします。' },
    ],
  }],
  ['返してもらう備品', {
    title: '貸し出したプロジェクター', recordId: 'lending-bbbbbb', subject: '貸出 77', recipients: ['u-kashiwagi'],
    rounds: [
      { from: at(T0 + H), until: at(T0 + 3 * H), body: 'プロジェクターの返却をお願いします。' },
      { from: at(T0 + 26 * H), until: at(T0 + 28 * H), body: '明日使うので、プロジェクターを今日中に戻してもらえますか。' },
    ],
  }],
]
const PLAN = SUBJECTS[0][1]
const ms = (local: string) => companyTimeMs(local, 'Asia/Tokyo')

/** The real schema with two companies, made once and copied for each test. */
const empty = (() => {
  const db = new Database(':memory:')
  initDatabase(db)
  for (const c of [CO, 'co-2']) db.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, 'u-sakura', 'x', 'x')").run(c, c, c)
  return db.serialize()
})()

let conn: Database.Database
let data: CompanyDataSource
let now: number
let members: string[]
let reads: boolean
let hears: boolean
let zone: string
let ready: 'ready' | 'not-allowed' | 'unavailable'
let answerOf: () => { ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }
/** Runs between the claim and the last check, where a real sender looks people up. */
let onTheWay: () => void | Promise<void>
let duringReady: () => void
let posted: Array<{ from: string; to: string; body: string }>
let told: ReminderNotice[]
let lastCheck: () => boolean
let n: number
let svc: EntrustedReminders

beforeEach(() => {
  conn = new Database(empty)
  conn.pragma('foreign_keys = ON')
  data = sqliteCompanyData(conn)
  now = T0
  members = ['u-sakura', 'u-hayashi', 'u-kashiwagi', 'u-morishita']
  reads = true
  hears = true
  zone = 'Asia/Tokyo'
  ready = 'ready'
  answerOf = () => ({ ok: true, ref: 'm1' })
  onTheWay = () => {}
  duringReady = () => {}
  posted = []
  told = []
  n = 0
  svc = createEntrustedReminders({
    companyData: data, transactions: sqliteTransactions(conn), clock: { now: () => iso(now), nowMs: () => now },
    ids: { newId: () => `id-${++n}`, newToken: () => `t-${++n}` },
    members: () => members.map(userId => ({ userId, name: userId.slice(2) })), readsRecord: () => reads, hears: () => hears, timeZoneOf: () => zone, holidaysOf: () => ['2026-12-01'],
    sender: {
      ready: async () => { duringReady(); return ready },
      send: async (m, { beforeSend }) => {
        lastCheck = beforeSend
        await onTheWay()
        if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
        posted.push({ from: m.from, to: m.to, body: m.body })
        return answerOf()
      },
    },
    tell: (_c, _u, t) => { told.push(t.notice); return undefined },
  })
})

function value<T>(o: ReminderAnswer<T>): T {
  if (!o.ok) throw new Error(o.refused)
  return o.value
}
const code = (o: ReminderAnswer<unknown>) => (o.ok ? 'ok' : o.refused)
const entrust = (plan = PLAN, who = sakura, pressId = 'press-0001') => svc.entrust(who, plan, { shownHash: value(svc.show(who, plan)).hash, pressId })
const made = (plan = PLAN) => value(entrust(plan)).id
const waitingOn = (on: string | null): Standing => ({ is: 'waiting', on })
const look = async (id: string, standing: Standing, subject = PLAN.subject!) => value(await svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, { subject, standing }))
const states = (id: string) => data.forCompany(CO).entrustedReminders.rounds(id).map(r => r.state)
const row = (id: string) => data.forCompany(CO).entrustedReminders.byId(id)!

describe.each(SUBJECTS)('%s', (_, plan) => {
  it('まだ待っていると確かめた回だけ、見せた文がそのまま1通ずつ届き、最後の回のあとは本人に知らせる', async () => {
    const id = made(plan)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.rounds[0].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'sent', round: 1 })
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.rounds[1].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'sent', round: 2 })
    expect(posted).toEqual(plan.rounds.map(r => ({ from: 'u-sakura', to: 'u-kashiwagi', body: r.body })))
    expect(told).toEqual([{ of: 'end', why: 'rounds_over' }])
  })

  it.each(['done', 'returned', 'withdrawn'] as const)('%s と確かめたら、送らずに終わり、本人に1度だけ知らせる', async is => {
    const id = made(plan)
    now = ms(plan.rounds[0].from)
    expect(await look(id, { is }, plan.subject!)).toEqual({ is: 'ended', why: is })
    svc.sweep(CO)
    expect(posted).toEqual([])
    expect(told).toEqual([{ of: 'end', why: is }])
    expect(code(svc.startLook(sakura, id))).toBe('not_found')
  })
})

describe('任せる', () => {
  it('見せた中身と1つでも違えば任されない。名前が変わった時も、もう一度見せる', () => {
    const shown = value(svc.show(sakura, PLAN)).hash
    const press = { shownHash: shown, pressId: 'press-0001' }
    expect(code(svc.entrust(sakura, { ...PLAN, subject: 'R-9999' }, press))).toBe('changed')
    expect(code(svc.entrust(sakura, { ...PLAN, subject: null }, press))).toBe('changed')
    expect(code(svc.entrust(sakura, { ...PLAN, recipients: ['u-morishita'] }, press))).toBe('changed')
    expect(code(svc.entrust(sakura, { ...PLAN, rounds: PLAN.rounds.slice(0, 1) }, press))).toBe('changed')
    expect(code(svc.entrust(sakura, PLAN, press))).toBe('ok')
  })

  it('会社のほかのメンバーでなければ、相手にできない（社外のアドレス・知らない人・本人）', () => {
    for (const who of ['suzuki@a-corp.example', 'u-nobody', 'u-sakura']) expect(code(svc.show(sakura, { ...PLAN, recipients: [who] }))).toBe('not_colleague')
  })

  it('読めない記録についてと、返事を受け取れない人からは任されない', () => {
    reads = false
    expect(code(svc.show(sakura, PLAN))).toBe('not_found')
    reads = true
    hears = false
    expect(code(svc.show(sakura, PLAN))).toBe('cannot_hear')
  })

  it('同じ押しは、止めたあとに遅れて届いても、新しく任せたことにならない', () => {
    const plan = PLAN
    const press = { shownHash: value(svc.show(sakura, plan)).hash, pressId: 'press-0001' }
    const id = value(svc.entrust(sakura, plan, press)).id
    expect(value(svc.entrust(sakura, plan, press)).id).toBe(id)
    svc.stop(sakura, id)
    const again = value(svc.entrust(sakura, plan, press))
    expect([again.id, again.endReason]).toEqual([id, 'person'])
  })

  it('1つの記録に、動いている催促は1つだけ。ほかの人の物でも、だれの物かは言わない', () => {
    const id = made()
    const second = entrust(PLAN, hayashi, 'press-0002')
    expect(code(second)).toBe('in_force')
    expect(JSON.stringify(second)).not.toContain('sakura')
    svc.stop(sakura, id)
    expect(code(entrust(PLAN, hayashi, 'press-0002'))).toBe('ok')
  })

  const one = PLAN.rounds[0]
  const from = (f: number, u: number) => ({ rounds: [{ ...one, from: at(T0 + f * H), until: at(T0 + u * H) }] })
  // T0 is a Wednesday, 09:00 in the company's time.
  it.each([
    ['回が多すぎる', { rounds: [0, 1, 2, 5, 6, 7, 8].map(d => ({ ...one, from: at(T0 + (d * 24 + 1) * H), until: at(T0 + (d * 24 + 2) * H) })) }],
    ['回が無い', { rounds: [] }],
    ['続けて2回', { rounds: [one, { ...one, from: at(T0 + 4 * H), until: at(T0 + 5 * H) }] }],
    ['過ぎた時間', from(-24, -23)],
    ['60日より先', from(62 * 24 + 1, 62 * 24 + 2)],
    ['夜', from(11, 12)],
    ['夕方から夜にかけて', from(7, 10)],
    ['次の日まで', from(1, 25)],
    ['土曜', from(3 * 24 + 1, 3 * 24 + 2)],
    ['会社の休みの日', from(6 * 24 + 1, 6 * 24 + 2)],
    ['日時でない', { rounds: [{ ...one, from: 'あした' }] }],
    ['無い日', { rounds: [{ ...one, from: '2026-11-31T10:00', until: '2026-11-31T12:00' }] }],
    ['空の文', { rounds: [{ ...one, body: ' ' }] }],
    ['埋めていない所が残る文', { rounds: [{ ...one, body: '（要確認：日にち）までにお願いします。' }] }],
    ['相手がいない', { recipients: [] }],
  ])('任せられない：%s', (_, change) => {
    expect(code(svc.show(sakura, { ...PLAN, ...change }))).toBe('bad_plan')
  })

  it('見せた回だけが、見せた会社の時間のとおりに預けられる。会社の時間が後で変わっても動かない', () => {
    const id = made()
    zone = 'America/New_York'
    expect(data.forCompany(CO).entrustedReminders.rounds(id).map(r => [r.from, r.until])).toEqual([
      ['2026-11-25T01:00:00.000Z', '2026-11-25T03:00:00.000Z'], ['2026-11-25T05:00:00.000Z', '2026-11-25T07:00:00.000Z'],
    ])
    expect(value(svc.show(hayashi, { ...PLAN, rounds: [{ ...one, from: '2026-11-25T10:00', until: '2026-11-25T12:00' }] })).content.timeZone).toBe(zone)
  })
})

describe('送らない', () => {
  const at1 = ms(PLAN.rounds[0].from)
  it.each<[string, Standing, string, string]>([
    ['読み取れない', { is: 'unsure' }, 'R-1042', 'unsure'],
    ['知らない答え', { is: 'approved' } as never, 'R-1042', 'unsure'],
    ['だれの番か分からない', waitingOn(null), 'R-1042', 'who_unknown'],
    ['見せていない人の番', waitingOn('u-hayashi'), 'R-1042', 'not_shown'],
    ['別の物を見た', waitingOn('u-kashiwagi'), 'R-1043', 'other_subject'],
    ['別の物が済んでいた', { is: 'done' }, 'R-1043', 'other_subject'],
  ])('%s', async (_, standing, subject, why) => {
    const id = made()
    now = at1
    expect(await look(id, standing, subject)).toEqual({ is: 'held', why })
    expect(states(id)).toEqual(['waiting', 'waiting'])
    // The same round may still go once it is known.
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'sent', round: 1 })
  })

  it('見てから10分を過ぎた答えでは送らず、時計が戻った時も送らない', async () => {
    const id = made()
    now = at1
    const { lookId } = value(svc.startLook(sakura, id))
    now += 10 * 60_000 + 1
    expect(value(await svc.answer(sakura, id, lookId, { subject: 'R-1042', standing: waitingOn('u-kashiwagi') }))).toEqual({ is: 'held', why: 'stale' })
    const back = value(svc.startLook(sakura, id)).lookId
    now -= 60_000
    expect(value(await svc.answer(sakura, id, back, { subject: 'R-1042', standing: waitingOn('u-kashiwagi') }))).toEqual({ is: 'held', why: 'stale' })
    expect(posted).toEqual([])
  })

  it('何の催促かが決まるまで送らない。1度決まったら、別の物には変わらない', async () => {
    const id = made({ ...PLAN, subject: null })
    now = at1
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'no_subject' })
    expect(code(svc.setSubject(sakura, id, 'R-1042'))).toBe('ok')
    expect(code(svc.setSubject(sakura, id, 'R-1043'))).toBe('subject_fixed')
    expect(() => conn.prepare("UPDATE entrusted_reminders SET subject = 'R-1043'").run()).toThrow()
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'sent', round: 1 })
  })

  it('相手が会社から外れていれば送らない', async () => {
    const id = made()
    now = at1
    members = members.filter(m => m !== 'u-kashiwagi')
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'recipient_gone' })
  })

  it.each<[string, () => void, string, boolean]>([
    ['本人が会社から外れた', () => { members = members.filter(m => m !== 'u-sakura') }, 'owner_gone', false],
    ['本人が記録を見られなくなった', () => { reads = false }, 'record_gone', true],
    ['返事を受け取れなくなった', () => { hears = false }, 'cannot_hear', true],
  ])('%s時は終わる。時計の見回りでも、送る直前でも', async (_, change, why, tells) => {
    const swept = made()
    change()
    svc.sweep(CO)
    expect(row(swept).endReason).toBe(why)
    expect(told).toEqual(tells ? [{ of: 'end', why }] : [])
    members = ['u-sakura', 'u-kashiwagi', 'u-morishita']
    reads = true
    hears = true
    const id = value(entrust(PLAN, sakura, 'press-0002')).id
    now = at1
    onTheWay = change
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect([posted, row(id).endReason]).toEqual([[], why])
  })

  it('本人の名前で送る許可がなくなれば終わる。つながらないだけなら、その回のうちにもう一度', async () => {
    const id = made()
    now = at1
    ready = 'unavailable'
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'unavailable' })
    ready = 'not-allowed'
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'ended', why: 'not_allowed' })
    expect(told).toEqual([{ of: 'end', why: 'not_allowed' }])
  })

  it('記録を見られなくなったら、任せた中身も見えない（同じ押しが届き直しても）', () => {
    const press = { shownHash: value(svc.show(sakura, PLAN)).hash, pressId: 'press-0001' }
    value(svc.entrust(sakura, PLAN, press))
    expect(svc.listOwn(sakura)[0].content?.title).toBe(PLAN.title)
    reads = false
    for (const v of [svc.listOwn(sakura)[0], value(svc.entrust(sakura, PLAN, press))]) expect([v.content, v.subject]).toEqual([null, null])
  })

  it('ほかの人は、任せた催促に触れない', async () => {
    const id = made()
    expect(code(svc.stop(hayashi, id))).toBe('not_found')
    expect(code(svc.startLook(hayashi, id))).toBe('not_found')
    expect(code(svc.setSubject(hayashi, id, 'R-1'))).toBe('not_found')
    expect(code(await svc.answer(hayashi, id, 'x', { subject: 'R-1042', standing: { is: 'done' } }))).toBe('not_found')
    expect(code(svc.stop({ companyId: 'co-2', userId: 'u-sakura' }, id))).toBe('not_found')
    expect(svc.listOwn(hayashi)).toEqual([])
  })
})

describe('1回の権利は1度だけ', () => {
  const at1 = ms(PLAN.rounds[0].from)
  const seen = { subject: 'R-1042', standing: waitingOn('u-kashiwagi') }

  it('同じ答えが2度届いても、新しい確かめに替わった古い答えが届いても、送らない', async () => {
    const id = made()
    now = at1
    const old = value(svc.startLook(sakura, id)).lookId
    const { lookId } = value(svc.startLook(sakura, id))
    expect(code(await svc.answer(sakura, id, old, seen))).toBe('look_over')
    const both = await Promise.all([svc.answer(sakura, id, lookId, seen), svc.answer(sakura, id, lookId, seen)])
    expect(both.map(code).sort()).toEqual(['look_over', 'ok'])
    expect(posted).toHaveLength(1)
  })

  it('送り終えた回の「送ってよいか」は、もう「はい」にならない（送る側がもう一度試しても出ない）', async () => {
    const id = made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    expect([posted.length, lastCheck()]).toEqual([1, false])
  })

  it('送る準備のあいだに別の確かめが始まったら、古い方では送らない。送っている途中なら、新しい確かめを待たせる', async () => {
    const id = made()
    now = at1
    let newer = ''
    duringReady = () => { duringReady = () => {}; newer = value(svc.startLook(sakura, id)).lookId }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'stale' })
    expect(value(await svc.answer(sakura, id, newer, { ...seen, standing: waitingOn('u-hayashi') }))).toEqual({ is: 'held', why: 'not_shown' })
    let during = ''
    onTheWay = () => { during = code(svc.startLook(sakura, id)) }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'sent', round: 1 })
    expect([during, posted.length]).toEqual(['sending', 1])
  })

  it('2台の PC の答えが重なっても1通だけ', async () => {
    const id = made()
    now = at1
    let second: Promise<unknown> | undefined
    duringReady = () => {
      duringReady = () => {}
      second = svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, seen)
    }
    await svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, seen)
    await second
    expect(posted).toHaveLength(1)
  })

  it('届いたか分からない時は、送り直さず、続きも止めて、本人に知らせる', async () => {
    const id = made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'server-error', reason: '503' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'unknown', round: 1 })
    expect(states(id)).toEqual(['unknown', 'waiting'])
    expect(told).toEqual([{ of: 'end', why: 'unsure_sent' }])
    expect(posted).toHaveLength(1)
  })

  it('送れなかったと分かった回は、そこで終わり、次の回は残る', async () => {
    const id = made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'refused', reason: 'no' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect(states(id)).toEqual(['not_sent', 'waiting'])
    expect(told).toEqual([{ of: 'round', round: 1, what: 'not_sent', why: 'no', last: false }])
  })

  it('送っている途中でサーバーが止まった回は「分からない」にし、遅れて来た答えでは何も変わらない', async () => {
    const id = made()
    now = at1
    onTheWay = () => {
      now += REMINDER_INTERRUPTED_MS
      svc.sweep(CO)
    }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'unknown', round: 1 })
    expect(states(id)).toEqual(['unknown', 'waiting'])
    expect(posted).toEqual([])
    expect(told).toEqual([{ of: 'end', why: 'unsure_sent' }])
  })

  it('表が、2度目の権利・見せた回より多い回・終わった後の送り・書き換えを受け付けない', async () => {
    const id = made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    const sql = (s: string) => () => conn.prepare(s).run()
    expect(sql("UPDATE entrusted_reminder_rounds SET state = 'waiting' WHERE round = 1")).toThrow()
    expect(sql("UPDATE entrusted_reminder_rounds SET state = 'sending' WHERE round = 1")).toThrow()
    expect(sql("UPDATE entrusted_reminder_rounds SET state = 'sending' WHERE round = 2")).toThrow()
    expect(sql("UPDATE entrusted_reminder_rounds SET until_at = '2027-01-01' WHERE round = 2")).toThrow()
    expect(sql(`INSERT INTO entrusted_reminder_rounds (company_id, reminder_id, round, from_at, until_at) VALUES ('${CO}', '${id}', 3, 'a', 'b')`)).toThrow()
    expect(sql(`INSERT INTO entrusted_reminder_rounds (company_id, reminder_id, round, from_at, until_at) VALUES ('co-2', '${id}', 1, 'a', 'b')`)).toThrow()
    expect(sql("UPDATE entrusted_reminders SET content = '{}'")).toThrow()
    expect(sql('UPDATE entrusted_reminders SET content = NULL, content_cleared_at = \'x\'')).toThrow()
    svc.stop(sakura, id)
    expect(() => data.forCompany(CO).entrustedReminders.claimRound(id, 2, { to: 'u-kashiwagi', lookId: 'x', at: iso(now) })).toThrow()
    expect(sql('UPDATE entrusted_reminders SET ended_at = NULL, end_reason = NULL')).toThrow()
  })
})

describe('止める', () => {
  const at1 = ms(PLAN.rounds[0].from)

  it('本人はいつでも止められ、送る直前でも止まる。本人が止めたことは知らせない', async () => {
    const id = made()
    now = at1
    onTheWay = () => { svc.stop(sakura, id) }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect(posted).toEqual([])
    expect([row(id).endReason, told]).toEqual(['person', []])
  })

  it('止めたあとに「届いたか分からない」と分かった時は、それだけは知らせる', async () => {
    const id = made()
    now = at1
    answerOf = () => { svc.stop(sakura, id); return { ok: false, kind: 'unknown', reason: 'lost' } }
    await look(id, waitingOn('u-kashiwagi'))
    expect([row(id).endReason, told]).toEqual(['person', [{ of: 'end', why: 'unsure_sent' }]])
  })

  it('催促した相手から連絡が来たら止まる。まだ送っていない相手からなら止まらない', async () => {
    const id = made()
    now = at1
    svc.heard(CO, 'u-sakura', 'u-kashiwagi')
    expect(row(id).endedAt).toBeNull()
    await look(id, waitingOn('u-kashiwagi'))
    svc.heard(CO, 'u-sakura', 'u-morishita')
    svc.heard(CO, 'u-hayashi', 'u-kashiwagi')
    expect(row(id).endedAt).toBeNull()
    svc.heard(CO, 'u-sakura', 'u-kashiwagi')
    expect([row(id).endReason, told]).toEqual(['replied', [{ of: 'end', why: 'replied' }]])
  })

  it('会社から外れた人の催促は終わり、もう一度招かれても動き出さない。文は30日で消える', async () => {
    const id = made()
    svc.ownerLeft(CO, 'u-hayashi')
    expect(row(id).endedAt).toBeNull()
    svc.ownerLeft(CO, 'u-sakura')
    expect([row(id).endReason, told]).toEqual(['owner_gone', []])
    now = at1
    expect(code(svc.startLook(sakura, id))).toBe('not_found')
    now += 31 * 24 * H
    svc.sweep(CO)
    expect(row(id).content).toBeNull()
  })

  it('会社を消すと、任せた催促も回も残らない', () => {
    made()
    conn.prepare('DELETE FROM companies WHERE id = ?').run(CO)
    for (const t of ['entrusted_reminders', 'entrusted_reminder_rounds']) expect(conn.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 })
  })

  it('会社を保存した物から戻しても、送った回の結果ごと戻り、そこで止められる', async () => {
    const id = made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    const rows = data.forCompany(CO).archive.exportRows()
    const before = [row(id), data.forCompany(CO).entrustedReminders.rounds(id)]
    conn.prepare('DELETE FROM companies WHERE id = ?').run(CO)
    expect(row(id)).toBeNull()
    expect(restoreCompanyRows(conn, CO, rows)).toMatchObject({ ok: true })
    expect([row(id), data.forCompany(CO).entrustedReminders.rounds(id)]).toEqual(before)
    svc.stopAfterRestore(CO)
    expect(row(id).endReason).toBe('restored')
  })

  it('会社のデータを前に戻したら、全部止まる', () => {
    const id = made()
    svc.stopAfterRestore(CO)
    expect([row(id).endReason, told]).toEqual(['restored', [{ of: 'end', why: 'restored' }]])
  })
})

describe('時計の見回り', () => {
  it('時間を過ぎた回は送らず、理由と一緒に1度ずつ知らせ、後でまとめて送らない', async () => {
    const id = made()
    now = ms(PLAN.rounds[0].from)
    await look(id, { is: 'unsure' })
    svc.sweep(CO)
    expect(told).toEqual([])
    now = ms(PLAN.rounds[0].until)
    svc.sweep(CO)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'skipped', why: 'unsure', last: false }])
    now = ms(PLAN.rounds[1].until)
    svc.sweep(CO)
    expect(told.slice(1)).toEqual([{ of: 'round', round: 2, what: 'skipped', why: 'not_looked', last: true }])
    expect([row(id).endReason, posted]).toEqual(['rounds_over', []])
  })

  it('この仕組みの無い版で動いていたあいだに過ぎた回は、戻ったあとも送らない', async () => {
    const id = made()
    now = ms(PLAN.rounds[1].until) + 1
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'not_now' })
    svc.sweep(CO)
    expect([states(id), posted]).toEqual([['skipped', 'skipped'], []])
  })

  it('終わって30日たつと文を消し、結果は残す', () => {
    const id = made()
    svc.stop(sakura, id)
    now += 30 * 24 * H
    svc.sweep(CO)
    expect(row(id).content).not.toBeNull()
    now += 1
    svc.sweep(CO)
    expect([row(id).content, row(id).endReason, states(id)]).toEqual([null, 'person', ['waiting', 'waiting']])
  })
})

it('知らせの文は、送っていないことと次に起きることを言い、見られなくなった記録の名前は言わない', () => {
  expect(reminderNoticeText({ of: 'round', round: 1, what: 'skipped', why: 'not_looked', last: false }, 'A の申請'))
    .toBe('「A の申請」：その時間に、あなたの PC で様子を見に行けなかったため、1回目の催促は送っていません。次の回は、その時間にもう一度確かめます。')
  expect(reminderNoticeText({ of: 'end', why: 'record_gone' }, 'A の申請')).not.toContain('A の申請')
  expect(reminderNoticeText({ of: 'end', why: 'toString' as never }, null)).toBe('催促を止めました。')
})
