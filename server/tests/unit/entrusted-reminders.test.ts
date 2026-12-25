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
    title: '北浜精機さまの契約の申請', recordId: 'request-aaaaaa', subject: 'R-1042', recipients: ['u-kashiwagi', 'u-morishita'], watched: ['due'],
    rounds: [
      { from: at(T0 + H), until: at(T0 + 3 * H), body: '契約の申請の件です。ご確認をお願いできますか。' },
      { from: at(T0 + 5 * H), until: at(T0 + 7 * H), body: '契約の申請の件です。明日の夕方までにお願いします。' },
    ],
  }],
  ['返してもらう備品', {
    title: '貸し出したプロジェクター', recordId: 'lending-bbbbbb', subject: '貸出 77', recipients: ['u-kashiwagi'], watched: ['back_by', 'place'],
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
let reads: 'read' | 'gone' | 'unsure'
let hears: 'yes' | 'no' | 'unsure'
let fields: Record<string, string | null>
let holidays: string[]
let reach: Record<string, string | null>
let duringReach: () => void
let tellThrows: (id: string) => boolean
let zone: string
let ready: 'ready' | 'not-allowed' | 'unavailable'
let answerOf: () => { ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }
/** Runs between the claim and the last check, where a real sender looks people up. */
let onTheWay: () => void | Promise<void>
let duringReady: () => void
let posted: Array<{ from: string; to: string; destination: string; body: string }>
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
  reads = 'read'
  hears = 'yes'
  fields = { due: '2026-11-27', back_by: '2026-11-27', place: null }
  holidays = ['2026-12-01']
  reach = {}
  duringReach = () => {}
  tellThrows = () => false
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
    members: () => members.map(userId => ({ userId, name: userId.slice(2) })), readRecord: () => (reads === 'read' ? { is: reads, fields } : { is: reads }), hears: () => hears, timeZoneOf: () => zone, holidaysOf: () => holidays,
    sender: {
      ready: async () => { duringReady(); return ready },
      destination: async (_c, _from, to) => {
        duringReach()
        const at = to in reach ? reach[to] : `place-of-${to}`
        if (at === 'throws') throw new Error('no line')
        return at === null ? { is: 'none' } : { is: 'found', destination: at }
      },
      send: async (m, { beforeSend }) => {
        lastCheck = beforeSend
        await onTheWay()
        if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
        posted.push({ from: m.from, to: m.to, destination: m.destination, body: m.body })
        return answerOf()
      },
    },
    tell: (_c, _u, t) => { if (tellThrows(t.reminderId)) throw new Error('no notice'); told.push(t.notice); return undefined },
  })
})

function value<T>(o: ReminderAnswer<T>): T {
  if (!o.ok) throw new Error(o.refused)
  return o.value
}
const code = (o: ReminderAnswer<unknown>) => (o.ok ? 'ok' : o.refused)
const entrust = async (plan = PLAN, who = sakura, pressId = 'press-0001') => svc.entrust(who, plan, { shownHash: value(await svc.show(who, plan)).hash, pressId })
const made = async (plan = PLAN) => value(await entrust(plan)).id
const waitingOn = (on: string | null): Standing => ({ is: 'waiting', on })
const look = async (id: string, standing: Standing, subject = PLAN.subject!) => value(await svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, { subject, standing }))
const states = (id: string) => data.forCompany(CO).entrustedReminders.rounds(id).map(r => r.state)
const row = (id: string) => data.forCompany(CO).entrustedReminders.byId(id)!

describe.each(SUBJECTS)('%s', (_, plan) => {
  it('まだ待っていると確かめた回だけ、見せた文がそのまま1通ずつ届き、最後の回のあとは本人に知らせる', async () => {
    const id = await made(plan)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.rounds[0].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'sent', round: 1 })
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.rounds[1].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'sent', round: 2 })
    expect(posted).toEqual(plan.rounds.map(r => ({ from: 'u-sakura', to: 'u-kashiwagi', destination: 'place-of-u-kashiwagi', body: r.body })))
    expect(told).toEqual([{ of: 'end', why: 'rounds_over' }])
  })

  it.each(['done', 'cannot_go_on'] as const)('%s と確かめたら、送らずに終わり、業務の言葉で本人に1度だけ知らせる', async is => {
    const id = await made(plan)
    now = ms(plan.rounds[0].from)
    expect(await look(id, { is, said: '戻ってきた' }, plan.subject!)).toEqual({ is: 'ended', why: is })
    svc.sweep(CO)
    expect(posted).toEqual([])
    expect(told).toEqual([{ of: 'end', why: is, said: '戻ってきた' }])
    expect(reminderNoticeText(told[0], plan.title)).toBe(`「${plan.title}」：「戻ってきた」になっていたので、催促を止めました。`)
    expect(code(svc.startLook(sakura, id))).toBe('not_found')
  })
})

describe('任せる', () => {
  it('見せた中身と1つでも違えば任されない。名前が変わった時も、もう一度見せる', async () => {
    const shown = value(await svc.show(sakura, PLAN)).hash
    const press = { shownHash: shown, pressId: 'press-0001' }
    expect(code(await svc.entrust(sakura, { ...PLAN, subject: 'R-9999' }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, subject: null }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, recipients: ['u-morishita'] }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, rounds: PLAN.rounds.slice(0, 1) }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, PLAN, press))).toBe('ok')
  })

  it('会社のほかのメンバーでなければ、相手にできない（社外のアドレス・知らない人・本人）', async () => {
    for (const who of ['suzuki@a-corp.example', 'u-nobody', 'u-sakura']) expect(code(await svc.show(sakura, { ...PLAN, recipients: [who] }))).toBe('not_colleague')
  })

  it('読めない記録についてと、返事を受け取れない人からは任されない', async () => {
    reads = 'gone'
    expect(code(await svc.show(sakura, PLAN))).toBe('not_found')
    reads = 'read'
    hears = 'no'
    expect(code(await svc.show(sakura, PLAN))).toBe('cannot_hear')
  })

  it('同じ押しは、止めたあとに遅れて届いても、新しく任せたことにならない', async () => {
    const plan = PLAN
    const press = { shownHash: value(await svc.show(sakura, plan)).hash, pressId: 'press-0001' }
    const id = value(await svc.entrust(sakura, plan, press)).id
    expect(value(await svc.entrust(sakura, plan, press)).id).toBe(id)
    svc.stop(sakura, id)
    const again = value(await svc.entrust(sakura, plan, press))
    expect([again.id, again.endReason]).toEqual([id, 'person'])
  })

  it('1つの記録に、動いている催促は1つだけ。ほかの人の物でも、だれの物かは言わない', async () => {
    const id = await made()
    const second = await entrust(PLAN, hayashi, 'press-0002')
    expect(code(second)).toBe('in_force')
    expect(JSON.stringify(second)).not.toContain('sakura')
    svc.stop(sakura, id)
    expect(code(await entrust(PLAN, hayashi, 'press-0002'))).toBe('ok')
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
  ])('任せられない：%s', async (_, change) => {
    expect(code(await svc.show(sakura, { ...PLAN, ...change }))).toBe('bad_plan')
  })

  it('見せた回だけが、見せた会社の時間のとおりに預けられる。会社の時間が後で変わっても動かない', async () => {
    const id = await made()
    zone = 'America/New_York'
    expect(data.forCompany(CO).entrustedReminders.rounds(id).map(r => [r.from, r.until])).toEqual([
      ['2026-11-25T01:00:00.000Z', '2026-11-25T03:00:00.000Z'], ['2026-11-25T05:00:00.000Z', '2026-11-25T07:00:00.000Z'],
    ])
    expect(value(await svc.show(hayashi, { ...PLAN, rounds: [{ ...one, from: '2026-11-25T10:00', until: '2026-11-25T12:00' }] })).content.timeZone).toBe(zone)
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
    const id = await made()
    now = at1
    expect(await look(id, standing, subject)).toEqual({ is: 'held', why })
    expect(states(id)).toEqual(['waiting', 'waiting'])
    // The same round may still go once it is known.
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'sent', round: 1 })
  })

  it('見てから10分を過ぎた答えでは送らず、時計が戻った時も送らない', async () => {
    const id = await made()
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
    const id = await made({ ...PLAN, subject: null })
    now = at1
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'no_subject' })
    expect(code(svc.setSubject(sakura, id, 'R-1042'))).toBe('ok')
    expect(code(svc.setSubject(sakura, id, 'R-1043'))).toBe('subject_fixed')
    expect(() => conn.prepare("UPDATE entrusted_reminders SET subject = 'R-1043'").run()).toThrow()
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'sent', round: 1 })
  })

  it('相手が会社から外れていれば送らない', async () => {
    const id = await made()
    now = at1
    members = members.filter(m => m !== 'u-kashiwagi')
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'recipient_gone' })
  })

  it.each<[string, () => void, string, boolean]>([
    ['本人が会社から外れた', () => { members = members.filter(m => m !== 'u-sakura') }, 'owner_gone', false],
    ['本人が記録を見られなくなった', () => { reads = 'gone' }, 'record_gone', true],
    ['返事を受け取れなくなった', () => { hears = 'no' }, 'cannot_hear', true],
  ])('%s時は終わる。時計の見回りでも、送る直前でも', async (_, change, why, tells) => {
    const swept = await made()
    change()
    svc.sweep(CO)
    expect(row(swept).endReason).toBe(why)
    expect(told).toEqual(tells ? [{ of: 'end', why }] : [])
    members = ['u-sakura', 'u-kashiwagi', 'u-morishita']
    reads = 'read'
    hears = 'yes'
    const id = value(await entrust(PLAN, sakura, 'press-0002')).id
    now = at1
    onTheWay = change
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect([posted, row(id).endReason]).toEqual([[], why])
  })

  it('本人の名前で送る許可がなくなれば終わる。つながらないだけなら、その回のうちにもう一度', async () => {
    const id = await made()
    now = at1
    ready = 'unavailable'
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'unavailable' })
    ready = 'not-allowed'
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'ended', why: 'not_allowed' })
    expect(told).toEqual([{ of: 'end', why: 'not_allowed' }])
  })

  it('記録を見られなくなったら、任せた中身も見えない（同じ押しが届き直しても）', async () => {
    const press = { shownHash: value(await svc.show(sakura, PLAN)).hash, pressId: 'press-0001' }
    value(await svc.entrust(sakura, PLAN, press))
    expect(svc.listOwn(sakura)[0].content?.title).toBe(PLAN.title)
    reads = 'gone'
    for (const v of [svc.listOwn(sakura)[0], value(await svc.entrust(sakura, PLAN, press))]) expect([v.content, v.subject]).toEqual([null, null])
  })

  it('もとにした欄の値は、見せる時・一覧・知らせのどれにも出ない（名前だけ）。値の元を後で見られなくなっても残らない', async () => {
    fields = { ...fields, due: '値-7f3a' }
    const shown = value(await svc.show(sakura, PLAN))
    const id = await made()
    fields = { ...fields, due: null }
    svc.sweep(CO)
    expect(row(id).endReason).toBe('watched_changed')
    expect(JSON.stringify([shown, svc.listOwn(sakura), value(svc.stop(sakura, id)), told])).not.toContain('値-7f3a')
  })

  it('送る先を尋ねている間に記録を見られなくなったら、見せずに断る', async () => {
    duringReach = () => { reads = 'gone' }
    expect(code(await svc.show(sakura, PLAN))).toBe('changed')
  })

  it('ほかの人は、任せた催促に触れない', async () => {
    const id = await made()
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
    const id = await made()
    now = at1
    const old = value(svc.startLook(sakura, id)).lookId
    const { lookId } = value(svc.startLook(sakura, id))
    expect(code(await svc.answer(sakura, id, old, seen))).toBe('look_over')
    const both = await Promise.all([svc.answer(sakura, id, lookId, seen), svc.answer(sakura, id, lookId, seen)])
    expect(both.map(code).sort()).toEqual(['look_over', 'ok'])
    expect(posted).toHaveLength(1)
  })

  it('送り終えた回の「送ってよいか」は、もう「はい」にならない（送る側がもう一度試しても出ない）', async () => {
    const id = await made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    expect([posted.length, lastCheck()]).toEqual([1, false])
  })

  it('送る準備のあいだに別の確かめが始まったら、古い方では送らない。送っている途中なら、新しい確かめを待たせる', async () => {
    const id = await made()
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
    const id = await made()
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
    const id = await made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'server-error', reason: '503' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'unknown', round: 1 })
    expect(states(id)).toEqual(['unknown', 'waiting'])
    expect(told).toEqual([{ of: 'end', why: 'unsure_sent' }])
    expect(posted).toHaveLength(1)
  })

  it('送れなかったと分かった回は、そこで終わり、次の回は残る', async () => {
    const id = await made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'refused', reason: 'no' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect(states(id)).toEqual(['not_sent', 'waiting'])
    expect(told).toEqual([{ of: 'round', round: 1, what: 'not_sent', why: 'no', last: false }])
  })

  it('送っている途中でサーバーが止まった回は「分からない」にし、遅れて来た答えでは何も変わらない', async () => {
    const id = await made()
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
    const id = await made()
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
    const id = await made()
    now = at1
    onTheWay = () => { svc.stop(sakura, id) }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect(posted).toEqual([])
    expect([row(id).endReason, told]).toEqual(['person', []])
  })

  it('止めたあとに「届いたか分からない」と分かった時は、それだけは知らせる', async () => {
    const id = await made()
    now = at1
    answerOf = () => { svc.stop(sakura, id); return { ok: false, kind: 'unknown', reason: 'lost' } }
    await look(id, waitingOn('u-kashiwagi'))
    expect([row(id).endReason, told]).toEqual(['person', [{ of: 'end', why: 'unsure_sent' }]])
  })

  it('催促した相手から連絡が来たら止まる。まだ送っていない相手からなら止まらない', async () => {
    const id = await made()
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
    const id = await made()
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

  it('会社を消すと、任せた催促も回も残らない', async () => {
    await made()
    conn.prepare('DELETE FROM companies WHERE id = ?').run(CO)
    for (const t of ['entrusted_reminders', 'entrusted_reminder_rounds']) expect(conn.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 })
  })

  it('会社を保存した物から戻しても、送った回の結果ごと戻り、そこで止められる', async () => {
    const id = await made()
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

  it('会社のデータを前に戻したら、全部止まる', async () => {
    const id = await made()
    svc.stopAfterRestore(CO)
    expect([row(id).endReason, told]).toEqual(['restored', [{ of: 'end', why: 'restored' }]])
  })
})

describe('任せた時と変わったら', () => {
  const at1 = ms(PLAN.rounds[0].from)
  const go = (id: string) => look(id, waitingOn('u-kashiwagi'))

  it('文のもとにした欄が変われば、送らずに終わって知らせる。送る直前でも、時計の見回りでも', async () => {
    const id = await made()
    now = at1
    fields = { ...fields, other: 'x' }
    onTheWay = () => { fields = { ...fields, due: '2026-12-04' } }
    expect(await go(id)).toEqual({ is: 'not_sent', round: 1 })
    expect([posted, row(id).endReason]).toEqual([[], 'watched_changed'])
    now = T0
    const next = value(await entrust(PLAN, sakura, 'press-0002')).id
    fields = {}
    svc.sweep(CO)
    expect([row(next).endReason, told[told.length - 1]]).toEqual(['watched_changed', { of: 'end', why: 'watched_changed' }])
  })

  it('見せたあと、押すまでに欄が変われば、もう一度見せる（押している途中でも）', async () => {
    const press = { shownHash: value(await svc.show(sakura, PLAN)).hash, pressId: 'press-0001' }
    fields = { due: '2026-12-04' }
    expect(code(await svc.entrust(sakura, PLAN, press))).toBe('changed')
    fields = { due: '2026-11-27' }
    duringReach = () => { fields = { due: '2026-12-04' } }
    expect(code(await svc.entrust(sakura, PLAN, press))).toBe('changed')
  })

  it('宣言に無い欄を文のもとにした計画は、押す前に断る。空の欄はよい', async () => {
    expect(code(await svc.show(sakura, { ...PLAN, watched: ['due_date'] }))).toBe('no_such_field')
    const id = await made({ ...PLAN, watched: ['place'] })
    svc.sweep(CO)
    expect(row(id).endedAt).toBeNull()
    fields = { due: '2026-11-27' }
    svc.sweep(CO)
    expect(row(id).endReason).toBe('watched_changed')
  })

  it('文のもとにできる欄は10個まで', async () => {
    const names = Array.from({ length: 11 }, (_, i) => `f${i}`)
    fields = Object.fromEntries(names.map(n => [n, null]))
    expect(code(await svc.show(sakura, { ...PLAN, watched: names }))).toBe('bad_plan')
    expect(code(await svc.show(sakura, { ...PLAN, watched: names.slice(1) }))).toBe('ok')
  })

  it('文のもとの欄を挙げない計画は、変わりを見ていないと答える', async () => {
    expect(value(await svc.show(sakura, { ...PLAN, watched: [] })).content.watched).toEqual([])
    expect(value(await entrust()).content?.watched).toEqual(['due'])
  })

  it('別の理由で止まった時は、見た物の呼び名を残さない', async () => {
    const id = await made()
    now = at1
    hears = 'no'
    expect(await look(id, { is: 'done', said: '承認済み' })).toEqual({ is: 'ended', why: 'cannot_hear' })
    expect([row(id).endSaid, told]).toEqual([null, [{ of: 'end', why: 'cannot_hear' }]])
  })

  it('送る直前にだけ確かめられなくなったら、その回は送らずに終わり、次の回は残る', async () => {
    const id = await made()
    now = at1
    onTheWay = () => { reads = 'unsure' }
    expect(await go(id)).toEqual({ is: 'not_sent', round: 1 })
    expect([posted, states(id), row(id).endedAt]).toEqual([[], ['not_sent', 'waiting'], null])
  })

  it('任せたあとに会社の休みになった日には送らない', async () => {
    const id = await made()
    now = at1
    holidays = ['2026-11-25']
    expect(await go(id)).toEqual({ is: 'held', why: 'day_off' })
    expect(posted).toEqual([])
  })

  it.each<[string, () => void]>([['記録', () => { reads = 'unsure' }], ['返事を受け取れるか', () => { hears = 'unsure' }]])('%sを今は確かめられない時は、終わらせずに待ち、その回の終わりまでで打ち切る', async (_, change) => {
    const id = await made()
    now = at1
    change()
    expect(code(await svc.show(sakura, PLAN))).toBe('cannot_check')
    expect(await go(id)).toEqual({ is: 'held', why: 'cannot_check' })
    svc.sweep(CO)
    expect([row(id).endedAt, states(id)[0]]).toEqual([null, 'waiting'])
    now = ms(PLAN.rounds[1].until)
    svc.sweep(CO)
    expect([row(id).endReason, posted]).toEqual(['rounds_over', []])
    expect(told[0]).toMatchObject({ of: 'round', round: 1, why: 'cannot_check' })
  })

  it('記録を今は確かめられない時は、中身を見せない', async () => {
    await made()
    reads = 'unsure'
    expect(svc.listOwn(sakura)[0].content).toBeNull()
  })

  it('送り先は押した時の物だけ。変わっていれば送らず、分からなければ待つ', async () => {
    const id = await made()
    now = at1
    reach = { 'u-kashiwagi': 'elsewhere' }
    expect(await go(id)).toEqual({ is: 'held', why: 'destination_changed' })
    reach = { 'u-kashiwagi': 'throws' }
    expect(await go(id)).toEqual({ is: 'held', why: 'unavailable' })
    expect(posted).toEqual([])
    reach = {}
    expect(await go(id)).toEqual({ is: 'sent', round: 1 })
  })

  it('送り先の無い人は相手にできず、送り先は画面の答えに出ない', async () => {
    expect(JSON.stringify([await svc.show(sakura, PLAN), await entrust()])).not.toContain('place-of')
    reach = { 'u-morishita': null }
    expect(code(await svc.show(sakura, PLAN))).toBe('unreachable')
    reach = { 'u-morishita': '' }
    expect(code(await svc.show(sakura, PLAN))).toBe('cannot_check')
  })

  it('終わった後は、番号も終わり方の呼び名も、書き換えられない', async () => {
    const id = await made({ ...PLAN, subject: null })
    svc.stop(sakura, id)
    expect(code(svc.setSubject(sakura, id, 'R-1042'))).toBe('not_found')
    expect(() => conn.prepare("UPDATE entrusted_reminders SET subject = 'R-1042'").run()).toThrow()
    expect(() => conn.prepare("UPDATE entrusted_reminders SET end_said = '済んだ'").run()).toThrow()
  })

  it('後から決まる番号も、押す時と同じ決まりで確かめ、決まった番号を本人に返す', async () => {
    const id = await made({ ...PLAN, subject: null })
    for (const bad of ['', ' ', 'R-1\nR-2', 'x'.repeat(201)]) {
      expect(code(svc.setSubject(sakura, id, bad))).toBe('bad_subject')
      expect(code(await svc.show(sakura, { ...PLAN, subject: bad }))).toBe('bad_plan')
    }
    expect(value(svc.setSubject(sakura, id, 'R-1042')).subject).toBe('R-1042')
  })

  it('止めて任せ直しても、別の記録の同じ番号でも、少し前に届いた同じ人へは続けて送らない', async () => {
    const id = await made()
    now = at1
    await go(id)
    svc.stop(sakura, id)
    now += H / 2
    const soon = [{ ...PLAN.rounds[0], from: at(now), until: at(now + H) }]
    // The same record under another number; then another record under the same number.
    for (const [i, change] of [{ subject: 'R-2' }, { recordId: 'request-cccccc' }].entries()) {
      const again = value(await entrust({ ...PLAN, ...change, rounds: soon }, sakura, `press-000${i + 2}`)).id
      expect(await look(again, waitingOn('u-kashiwagi'), row(again).subject!)).toEqual({ is: 'held', why: 'too_soon' })
    }
    expect(posted).toHaveLength(1)
  })
})

describe('途中で失敗しても、二重に送らない', () => {
  const at1 = ms(PLAN.rounds[0].from)

  it('送る係が例外を投げたら「分からない」にして、続きも止める', async () => {
    const id = await made()
    now = at1
    answerOf = () => { throw new Error('cut off') }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'unknown', round: 1 })
    expect([states(id), row(id).endReason]).toEqual([['unknown', 'waiting'], 'unsure_sent'])
    expect(posted).toHaveLength(1)
  })

  it('送る準備が例外で終わったら、その回のうちにもう一度', async () => {
    const id = await made()
    now = at1
    duringReady = () => { throw new Error('no line') }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'unavailable' })
    expect(states(id)[0]).toBe('waiting')
  })

  it.each([['見てから10分', 10 * 60_000 + 1], ['その回の時間', 2 * H]])('送る途中で%sを過ぎたら送らない', async (_, late) => {
    const id = await made()
    now = at1
    onTheWay = () => { now += late }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'not_sent', round: 1 })
    expect(posted).toEqual([])
  })

  it('知らせを残せなければ、終わりも残さない。次の見回りで両方残る', async () => {
    const id = await made()
    now = at1
    tellThrows = () => true
    await expect(look(id, { is: 'done' })).rejects.toThrow()
    expect(row(id).endedAt).toBeNull()
    // Sent, and the notice of its unsure end could not be kept: still never sent again.
    answerOf = () => ({ ok: false, kind: 'unknown', reason: 'lost' })
    await expect(look(id, waitingOn('u-kashiwagi'))).rejects.toThrow()
    expect(states(id)[0]).toBe('sending')
    now += REMINDER_INTERRUPTED_MS + 1
    tellThrows = () => false
    svc.sweep(CO)
    expect([states(id)[0], row(id).endReason, told]).toEqual(['unknown', 'unsure_sent', [{ of: 'end', why: 'unsure_sent' }]])
    expect(posted).toHaveLength(1)
  })

  it('1件の失敗で、ほかの催促の見回りは止まらない', async () => {
    const both = [await made(), value(await entrust({ ...PLAN, recordId: 'request-cccccc' }, sakura, 'press-0002')).id]
    // The one looked at first fails.
    const [bad, other] = both.sort()
    hears = 'no'
    tellThrows = id => id === bad
    svc.sweep(CO)
    expect([row(bad).endedAt, row(other).endReason]).toEqual([null, 'cannot_hear'])
    tellThrows = () => false
    svc.sweep(CO)
    expect(row(bad).endReason).toBe('cannot_hear')
  })
})

describe('時計の見回り', () => {
  it('時間を過ぎた回は送らず、理由と一緒に1度ずつ知らせ、後でまとめて送らない', async () => {
    const id = await made()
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
    const id = await made()
    now = ms(PLAN.rounds[1].until) + 1
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'not_now' })
    svc.sweep(CO)
    expect([states(id), posted]).toEqual([['skipped', 'skipped'], []])
  })

  it('終わって30日たつと文を消し、結果は残す', async () => {
    const id = await made()
    svc.stop(sakura, id)
    now += 30 * 24 * H
    svc.sweep(CO)
    expect(row(id).content).not.toBeNull()
    now += 1
    svc.sweep(CO)
    expect([row(id).content, row(id).subject, row(id).endReason, states(id)]).toEqual([null, null, 'person', ['waiting', 'waiting']])
  })
})

it('知らせの文は、送っていないことと次に起きることを言い、見られなくなった記録の名前は言わない', async () => {
  expect(reminderNoticeText({ of: 'round', round: 1, what: 'skipped', why: 'not_looked', last: false }, 'A の申請'))
    .toBe('「A の申請」：その時間に、様子を見に行けなかったため、1回目の催促は送っていません。次の回は、その時間にもう一度確かめます。')
  expect(reminderNoticeText({ of: 'end', why: 'record_gone' }, 'A の申請')).not.toContain('A の申請')
  expect(reminderNoticeText({ of: 'end', why: 'toString' as never }, null)).toBe('催促を止めました。')
})
