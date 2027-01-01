/**
 * 任せた催促 (shared/core/entrusted-reminders.ts, services/mail/entrusted-reminders.ts) over a real database, a fake sender
 * and the test's clock. Two different things waited for go through the same code: a request someone must approve, and a
 * lent thing someone must give back. Names are made up.
 */
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { companyNow, companyTimeMs } from '../../../shared/core/calendar'
import { reminderNoticeText, SEARCHED_READING, type Standing } from '../../../shared/core/entrusted-reminders'
import type { SendFailureKind } from '../../../shared/core/send-outcome'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { restoreCompanyRows } from '../../src/adapters/sqlite/company-archive'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { initDatabase } from '../../src/db'
import { migrateEntrustedReminders } from '../../src/db/schema/entrusted-reminders'
import { openChatReplyToSend, reminderToSend } from '../../src/services/approved-content'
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
  ['順番に承認を待つ申請', {
    title: '北浜精機さまの契約の申請', recordId: 'request-aaaaaa', subject: 'R-1042', subjectIn: null, watched: ['due'], onlyOne: false, waitHours: 2,
    steps: [{ number: 1, asks: 'all' as const, chosen: null, name: '課長の承認', people: [{ member: 'u-kashiwagi', seenAs: '柏木 みのり' }] }, { number: 2, asks: 'all' as const, chosen: null, name: '部長の承認', people: [{ member: 'u-morishita', seenAs: '森下 太一' }] }],
    times: [{ from: at(T0 + H), until: at(T0 + 3 * H) }, { from: at(T0 + 5 * H), until: at(T0 + 7 * H) }],
    texts: ['契約の申請の件です。ご確認をお願いできますか。', '契約の申請の件です。明日の夕方までにお願いします。'],
  }],
  ['返してもらう備品', {
    title: '貸し出したプロジェクター', recordId: 'lending-bbbbbb', subject: '貸出 77', subjectIn: null, watched: ['back_by', 'place'], onlyOne: true, waitHours: 24,
    steps: [{ number: null, asks: 'all' as const, chosen: null, name: '借りた人', people: [{ member: 'u-kashiwagi', seenAs: '柏木 みのり' }] }],
    times: [{ from: at(T0 + H), until: at(T0 + 3 * H) }, { from: at(T0 + 26 * H), until: at(T0 + 28 * H) }],
    texts: ['プロジェクターの返却をお願いします。', '明日使うので、プロジェクターを今日中に戻してもらえますか。'],
  }],
]
const SEEN_AS: Record<string, string> = { 'u-kashiwagi': '柏木 みのり', 'u-morishita': '森下 太一', 'u-hayashi': '林 ゆう' }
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
let hears: 'yes' | 'no' | 'off' | 'unsure'
let fields: Record<string, string | null>
let holidays: string[]
let onlyOne: boolean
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
let told: object[]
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
  onlyOne = true
  reach = {}
  duringReach = () => {}
  tellThrows = () => false
  zone = 'Asia/Tokyo'
  ready = 'ready'
  answerOf = () => ({ ok: true, ref: 'talk' })
  onTheWay = () => {}
  duringReady = () => {}
  posted = []
  told = []
  n = 0
  svc = createEntrustedReminders({
    companyData: data, transactions: sqliteTransactions(conn), clock: { now: () => iso(now), nowMs: () => now },
    ids: { newId: () => `id-${++n}`, newToken: () => `t-${++n}` },
    members: () => members.map(userId => ({ userId, name: userId.slice(2) })), readRecord: () => (reads === 'read' ? { is: reads, fields, onlyOne } : { is: reads }), hears: () => hears, timeZoneOf: () => zone, holidaysOf: () => holidays,
    sender: {
      ready: async () => { duringReady(); return ready },
      destination: async (_c, _from, to) => {
        duringReach()
        const at = to in reach ? reach[to] : `place-of-${to}`
        if (at === 'throws') throw new Error('no line')
        return at === null ? { is: 'none' } : { is: 'found', destination: at }
      },
      send: async (companyId, from, message, { beforeSend }) => {
        lastCheck = beforeSend
        await onTheWay()
        if (!beforeSend()) return { ok: false, kind: 'not-sent', reason: 'call-not-allowed' }
        const { person, text } = openChatReplyToSend(message, companyId, from)
        posted.push({ from, to: person!.replace('place-of-', ''), destination: person!, body: text })
        return answerOf()
      },
    },
    tell: (_c, _u, t) => { if (tellThrows(t.reminderId)) throw new Error('no notice'); told.push(t.notice.of === 'person' ? { of: 'person', member: t.notice.member, name: t.notice.name, why: t.notice.why } : t.notice); return undefined },
  })
})

function value<T>(o: ReminderAnswer<T>): T {
  if (!o.ok) throw new Error(o.refused)
  return o.value
}
const code = (o: ReminderAnswer<unknown>) => (o.ok ? 'ok' : o.refused)
const entrust = async (plan = PLAN, who = sakura, pressId = 'press-0001') => svc.entrust(who, plan, { shownHash: value(await svc.show(who, plan)).hash, pressId })
const made = async (plan = PLAN) => value(await entrust(plan)).id
/** Seen at the site: these people's turn, by the names it writes. */
/** `2次` is the second step of the page; `[place, its name there]` says both. No name: the page tells the step only. */
type SeenAt = string | null | [number | null, string | null]
const turn = (...now: Array<[SeenAt, string?]>): Standing => ({
  is: 'waiting', turn: { is: 'read', now: now.map(([at, name]) => {
    const [number, step] = Array.isArray(at) ? at : [/^\d/.test(at?.normalize('NFKC') ?? '') ? Number(at!.normalize('NFKC')[0]) : null, at]
    return { number, step, people: name === undefined ? null : [name] }
  }), route: null },
})
const unread: Standing = { is: 'waiting', turn: { is: 'unread' } }
const waitingOn = (member: string): Standing => turn([null, SEEN_AS[member]])
const went = (...states: Array<'sent' | 'not_sent' | 'unknown'>) => ({ is: 'sends', sends: states.map((state, i) => ({ to: ['u-kashiwagi', 'u-morishita'][i], state })), held: [] })
const look = async (id: string, standing: Standing, subject = PLAN.subject!) => value(await svc.answer(sakura, id, value(svc.startLook(sakura, id)).lookId, { subject, standing }))
/** Each round: what became of its one send, or whether it is still to come. */
const states = (id: string) => {
  const sends = data.forCompany(CO).entrustedReminders.sends(id)
  return data.forCompany(CO).entrustedReminders.rounds(id).map(r => sends.find(x => x.round === r.round)?.state ?? (r.state === 'over' ? 'skipped' : r.state))
}
const row = (id: string) => data.forCompany(CO).entrustedReminders.byId(id)!

describe.each(SUBJECTS)('%s', (_, plan) => {
  it('まだ待っていると確かめた回だけ、見せた文がそのまま1通ずつ届き、最後の回のあとは本人に知らせる', async () => {
    const id = await made(plan)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.times[0].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual(went('sent'))
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual({ is: 'held', why: 'not_now' })
    now = ms(plan.times[1].from)
    expect(await look(id, waitingOn('u-kashiwagi'), plan.subject!)).toEqual(went('sent'))
    expect(posted).toEqual(plan.texts.map(body => ({ from: 'u-sakura', to: 'u-kashiwagi', destination: 'place-of-u-kashiwagi', body })))
    expect(told).toEqual([{ of: 'end', why: 'rounds_over' }])
  })

  it.each(['done', 'cannot_go_on'] as const)('%s と確かめたら、送らずに終わり、業務の言葉で本人に1度だけ知らせる', async is => {
    const id = await made(plan)
    now = ms(plan.times[0].from)
    expect(await look(id, { is, said: '戻ってきた' }, plan.subject!)).toEqual({ is: 'ended', why: is })
    svc.sweep(CO)
    expect(posted).toEqual([])
    expect(told).toEqual([{ of: 'end', why: is, said: '戻ってきた' }])
    expect(reminderNoticeText(told[0], plan.title)).toBe(`「${plan.title}」：「戻ってきた」になっていたので、催促を止めました。`)
    expect(code(svc.startLook(sakura, id))).toBe('not_found')
  })
})

describe.each(SUBJECTS)('画面の読み方を固定した催促（%s）', (_, subject) => {
  const read = `sha256:${'a'.repeat(64)}`
  const other = `sha256:${'b'.repeat(64)}`
  const plan = { ...subject, reading: read, site: 'site.example' }
  const seen = { subject: subject.subject!, standing: waitingOn('u-kashiwagi') }

  it('任せた時と違う読み方（読み方を知らないアプリも）は見に行きを始められず、同じ読み方の見に行きはそのまま送れる', async () => {
    const id = await made(plan)
    now = ms(plan.times[0].from)
    const lookId = value(svc.startLook(sakura, id, read)).lookId
    for (const reading of [other, undefined]) expect(code(svc.startLook(sakura, id, reading))).toBe('other_reading')
    expect(value(await svc.answer(sakura, id, lookId, { ...seen, reading: read }))).toEqual(went('sent'))
  })

  it('答えの読み方が違えば何も送らず、終わりにもせず、その見に行きは使われない', async () => {
    const id = await made(plan)
    now = ms(plan.times[0].from)
    const lookId = value(svc.startLook(sakura, id, read)).lookId
    for (const reading of [other, undefined]) {
      expect(code(await svc.answer(sakura, id, lookId, { ...seen, reading }))).toBe('other_reading')
      expect(code(await svc.answer(sakura, id, lookId, { subject: seen.subject, standing: { is: 'done' }, reading }))).toBe('other_reading')
    }
    expect([posted, row(id).endedAt]).toEqual([[], null])
    expect(value(await svc.answer(sakura, id, lookId, { ...seen, reading: read }))).toEqual(went('sent'))
  })

  it('読み方は押した中身の一部。読み方の無い催促は中身も見に行きもこれまでと同じ', async () => {
    const shown = value(await svc.show(sakura, plan)).hash
    expect(code(await svc.entrust(sakura, subject, { shownHash: shown, pressId: 'press-0001' }))).toBe('changed')
    expect(code(await svc.show(sakura, { ...subject, reading: 'sha256:short' }))).toBe('bad_plan')
    const id = await made(subject)
    expect(row(id).content).not.toContain('"reading"')
    expect(code(svc.startLook(sakura, id, read))).toBe('other_reading')
    expect(code(svc.startLook(sakura, id))).toBe('ok')
  })
})

describe('画面の読み方で任せる催促は、本人の同じ申請に1本', () => {
  const plan = { ...PLAN, reading: `sha256:${'a'.repeat(64)}`, site: 'site.example' }
  // Another device made its own record and wrote its own way of reading.
  const second = { ...plan, recordId: 'request-cccccc', reading: `sha256:${'b'.repeat(64)}` }

  it('別の記録・別の読み方でも2本目は断り、次にすることを言う。止めた後は任せられる', async () => {
    const id = await made(plan)
    const again = await svc.show(sakura, second)
    expect(again).toMatchObject({ ok: false, refused: 'same_thing' })
    expect(again.ok ? '' : again.say).toContain('任せた催促を見せて')
    value(svc.stop(sakura, id))
    expect(code(await entrust(second, sakura, 'press-0003'))).toBe('ok')
  })

  it('同時に押しても1本', async () => {
    const shown = async (p: ReminderPlan) => value(await svc.show(sakura, p)).hash
    const [a, b] = [await shown(plan), await shown(second)]
    const both = await Promise.all([svc.entrust(sakura, plan, { shownHash: a, pressId: 'press-0001' }), svc.entrust(sakura, second, { shownHash: b, pressId: 'press-0002' })])
    expect(both.map(code).sort()).toEqual(['ok', 'same_thing'])
  })

  it('ほかの人の同じ番号、別のサイトの同じ番号は、任せられる', async () => {
    await made(plan)
    expect(code(await entrust(second, hayashi, 'press-0002'))).toBe('ok')
    expect(code(await entrust({ ...second, recordId: 'request-dddddd', site: 'other.example' }, sakura, 'press-0003'))).toBe('ok')
  })

  it('サイトや番号の無い読み方の催促、読み方の無いサイトは受けない', async () => {
    const { site, reading, ...plain } = plan
    for (const bad of [{ ...plain, reading }, { ...plain, site }, { ...plan, subject: null }, { ...plan, site: 'Site.example/' }]) expect(code(await svc.show(sakura, bad))).toBe('bad_plan')
  })

  it('DB も2本目を持てない（確かめを通らない書き込みでも）', async () => {
    const id = await made(plan)
    const kept = row(id)
    const put = () => data.forCompany(CO).entrustedReminders.insert({
      id: 'id-x', userId: kept.userId, pressId: 'press-0009', recordId: 'request-eeeeee', hash: kept.hash, subject: kept.subject, entrustedAt: kept.entrustedAt, content: kept.content!, texts: 1,
    }, [{ from: iso(T0), until: iso(T0 + H) }], [])
    expect(put).toThrow(/UNIQUE/)
  })
})

describe('同じ番号を、サイトのある催促と無い催促の2本にしない', () => {
  const chased = { ...PLAN, recordId: 'request-cccccc', reading: `sha256:${'a'.repeat(64)}`, site: 'site.example' }

  it('申請の時に任せた番号は、相談からは任せられない。止めたら任せられる。断る言葉は次にすることを言う', async () => {
    const id = await made(PLAN)
    expect(code(await svc.show(sakura, chased))).toBe('same_thing')
    const said = await svc.show(sakura, { ...chased, recordId: '', watched: [] })
    expect(said.ok ? '' : said.say).toContain('［催促を止める］で止めてから')
    value(svc.stop(sakura, id))
    expect(code(await entrust(chased, sakura, 'press-0002'))).toBe('ok')
  })

  it('逆の順も断る。下見の後に先のものが入っても、押しで断る', async () => {
    const shown = value(await svc.show(sakura, PLAN)).hash
    await entrust(chased, sakura, 'press-0002')
    expect(code(await svc.entrust(sakura, PLAN, { shownHash: shown, pressId: 'press-0001' }))).toBe('same_thing')
  })

  it('番号を後から結ぶ時も同じ', async () => {
    const id = await made({ ...PLAN, subject: null })
    await entrust(chased, sakura, 'press-0002')
    expect(code(svc.setSubject(sakura, id, PLAN.subject!))).toBe('same_thing')
    expect(row(id).subject).toBeNull()
  })

  it('サイトの無い催促どうしは、これまでどおり記録ごと', async () => {
    await made(PLAN)
    expect(code(await entrust({ ...PLAN, recordId: 'request-dddddd' }, sakura, 'press-0002'))).toBe('ok')
  })

  it('記録がまだ無い下見は読み方の催促だけ。任せることはできない', async () => {
    reads = 'gone'
    const unmade = { ...chased, recordId: '', watched: [] }
    expect(code(await svc.show(sakura, unmade))).toBe('ok')
    expect(code(await svc.show(sakura, { ...PLAN, recordId: '', watched: [] }))).toBe('no_record')
    expect(code(await svc.entrust(sakura, unmade, { shownHash: value(await svc.show(sakura, unmade)).hash, pressId: 'press-0003' }))).toBe('no_record')
  })
})

// Nobody is fixed at the press: each look says who is waited for, as the page writes them (SEARCHED_READING).
describe('探して読む催促：相手は、見に行くたびの名前から決まる', () => {
  const plan: ReminderPlan = {
    title: '北浜精機さまの契約の申請', recordId: 'request-aaaaaa', subject: 'R-1042', subjectIn: null, reading: SEARCHED_READING, site: 'site.example',
    watched: [], onlyOne: false, waitHours: 2, steps: [], texts: ['{相手}さん、ご確認をお願いします。', '{相手}さん、もう一度お願いします。', '{相手}さん、明日までにお願いします。'],
    times: [1, 5, 25, 29, 49].map(h => ({ from: at(T0 + h * H), until: at(T0 + (h + 2) * H) })),
  }
  /** One step waiting on these names, as a searched page is answered. */
  const on = (...names: string[]): Standing => ({ is: 'waiting', turn: { is: 'read', now: [{ number: null, step: null, people: names }], route: null } })
  const see = async (id: string, standing: Standing, askedBy: string | null | undefined = null) =>
    value(await svc.answer(sakura, id, value(svc.startLook(sakura, id, SEARCHED_READING)).lookId, { subject: 'R-1042', standing, reading: SEARCHED_READING, askedBy }))
  const people = (id: string) => data.forCompany(CO).entrustedReminders.people(id)
  /** Once for each name and turn of theirs, as the notices' keys keep them. */
  const announced = () => [...new Set((told as Array<{ of: string; what?: string; name?: string; n?: number }>).filter(t => t.of === 'to' && t.what === 'next').map(t => `${t.name}:${t.n}`))].map(x => x.split(':')[0])
  const hour = (h: number) => { now = T0 + h * H }

  it('任せる時は相手が0人。最初に見えた相手は本人に知らせ、待ち時間の後に、その人の名前を入れた文が届き、届いたことも知らせる', async () => {
    const id = await made(plan)
    expect([row(id).content!.includes('"people":[]'), people(id)]).toEqual([true, []])
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'not_now' })
    expect([announced(), posted]).toEqual([['kashiwagi'], []])
    expect(svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:next:0.1`))
      .toBe('「北浜精機さまの契約の申請」：kashiwagiさんを、催促の相手にしました。11月25日 11時以降に送ります。送らないときは、相談で「任せた催促を見せて」と頼み、［催促を止める］を押してください。')
    expect(svc.listOwn(sakura)[0].people).toMatchObject([{ member: 'u-kashiwagi', from: iso(T0 + 2 * H) }])
    expect(svc.listOwn(sakura)[0].content!.people).toEqual([{ member: 'u-kashiwagi', name: 'kashiwagi' }])
    hour(1)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'just_began' })
    hour(2)
    expect(await see(id, on('kashiwagi'))).toEqual(went('sent'))
    expect(posted.map(x => [x.to, x.body])).toEqual([['u-kashiwagi', 'kashiwagiさん、ご確認をお願いします。']])
    expect(svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:sent:0.1`)).toBe('「北浜精機さまの契約の申請」：kashiwagiさんに催促を送りました。')
    expect(announced()).toEqual(['kashiwagi'])
    expect(told.filter(t => (t as { what?: string }).what === 'sent')).toMatchObject([{ of: 'to', member: 'u-kashiwagi', n: 1 }])
  })

  it('待ち時間は、任せた時でなく、相手が見えた時から数える（任せた後、しばらく見に行けなかった時も）', async () => {
    const id = await made(plan)
    hour(5)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'just_began' })
    expect(posted).toEqual([])
  })

  it.each([
    ['番が外れた', async (id: string) => { hour(1); await see(id, on('morishita')) }],
    ['返事をくれた', async (id: string) => { hour(2); await see(id, on('kashiwagi')); svc.heard(CO, 'talk', 'place-of-u-kashiwagi') }],
  ])('%s人の知らせを後で読んでも、これから送るとは言わない', async (_, then) => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    await then(id)
    const words = svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:next:0.1`)
    expect(words).toContain('催促の相手にしました')
    expect(words).not.toContain('以降に送ります')
    // Nothing of theirs is left to stop.
    expect(words).not.toContain('催促を止める')
  })

  it('終わった催促の知らせを後で読んでも、止めてとは言わない', async () => {
    const id = await made(plan)
    hour(2)
    await see(id, on('kashiwagi'))
    svc.stop(sakura, id)
    const words = svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:next:0.1`)
    expect(words).toContain('催促の相手にしました')
    expect(words).not.toContain('催促を止める')
  })

  it('本人に知らせを残せなければ、相手は覚えず、何も送らない', async () => {
    const id = await made(plan)
    tellThrows = () => true
    hour(2)
    await expect(see(id, on('kashiwagi'))).rejects.toThrow('no notice')
    expect([posted, people(id)]).toEqual([[], []])
  })

  it('知らせた後、送る前に止めれば届かない', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    value(svc.stop(sakura, id))
    hour(2)
    expect([code(svc.startLook(sakura, id, SEARCHED_READING)), posted]).toEqual(['not_found', []])
  })

  it.each([
    ['会社にいない名前', 'takase', 'not_colleague'],
    ['名前の一部だけ', 'kashi', 'not_colleague'],
    ['敬称や役職が付いた名前', 'kashiwagi 部長', 'not_colleague'],
    ['本人の名前', 'sakura', 'own_turn'],
  ])('%s には送らず、知らせもしない', async (_, name, why) => {
    const id = await made(plan)
    hour(2)
    expect(await see(id, on(name))).toEqual({ is: 'held', why })
    expect([posted, people(id), announced()]).toEqual([[], [], []])
  })

  it('同じ名前のメンバーが2人いる名前には送らない', async () => {
    members = [...members, 'x-kashiwagi']
    const id = await made(plan)
    hour(2)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'not_colleague' })
    expect([posted, people(id)]).toEqual([[], []])
  })

  it('待ちと出ている全員に別々に送る。決まらない名前が混じっても、決まった人には送り、回の理由に残す。承認した人にはもう送らない', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi', 'morishita', 'takase'))
    hour(2)
    expect(await see(id, on('kashiwagi', 'morishita', 'takase'))).toMatchObject({ is: 'sends', sends: [{ to: 'u-kashiwagi', state: 'sent' }, { to: 'u-morishita', state: 'sent' }] })
    expect(data.forCompany(CO).entrustedReminders.rounds(id)[0].reason).toBe('not_colleague')
    hour(5)
    expect(await see(id, on('morishita'))).toMatchObject({ is: 'sends', sends: [{ to: 'u-morishita' }] })
    expect(posted.map(x => x.to)).toEqual(['u-kashiwagi', 'u-morishita', 'u-morishita'])
  })

  it('後から出た承認者は、知らせて待ってから。前の人には止まる', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    hour(5)
    expect(await see(id, on('morishita'))).toEqual({ is: 'held', why: 'just_began' })
    expect([announced(), posted]).toEqual([['kashiwagi', 'morishita'], []])
    hour(25)
    expect(await see(id, on('morishita'))).toEqual({ is: 'sends', sends: [{ to: 'u-morishita', state: 'sent' }], held: [] })
  })

  it('相手の連絡先が前と変わったら、知らせ直して待ち時間を置いてから、新しい連絡先に送る', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    hour(2)
    await see(id, on('kashiwagi'))
    reach = { 'u-kashiwagi': 'place-of-other' }
    hour(5)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'just_began' })
    expect(posted).toHaveLength(1)
    expect(svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:moved:0.2`))
      .toBe('「北浜精機さまの契約の申請」：kashiwagiさんの連絡先が、前と変わりました。11月26日 10時以降に、新しい連絡先へ送ります。送らないときは、相談で「任せた催促を見せて」と頼み、［催促を止める］を押してください。')
    hour(6)
    await see(id, on('kashiwagi'))
    // Every telling asked for, not only the ones a notice's key would keep.
    expect((told as Array<{ of: string; what?: string }>).filter(t => t.of === 'to').map(t => t.what)).toEqual(['next', 'sent', 'moved'])
    hour(25)
    expect(await see(id, on('kashiwagi'))).toMatchObject({ is: 'sends' })
    expect(posted.map(x => x.destination)).toEqual(['place-of-u-kashiwagi', 'place-of-other'])
  })

  it('番が行って戻っても、1人への催促は全体で3通まで', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    for (const h of [2, 5]) { hour(h); await see(id, on('kashiwagi')) }
    hour(7)
    await see(id, on('morishita'))
    hour(25)
    await see(id, on('kashiwagi'))
    hour(26)
    expect(await see(id, on('kashiwagi'))).toMatchObject({ is: 'held', why: 'just_began' })
    hour(29)
    expect(await see(id, on('kashiwagi'))).toMatchObject({ is: 'sends' })
    hour(49)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'enough' })
    expect(posted.map(x => x.to)).toEqual(['u-kashiwagi', 'u-kashiwagi', 'u-kashiwagi'])
  })

  it('相手は催促全体で10人まで', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `p${i}`)
    members = [...members, ...many.map(n => `m-${n}`)]
    const id = await made(plan)
    await see(id, on(...many.slice(0, 8)))
    hour(5)
    await see(id, on(...many.slice(8)))
    expect(people(id)).toHaveLength(10)
    hour(25)
    expect(await see(id, on(...many.slice(8)))).toMatchObject({ is: 'sends', sends: [{ to: 'm-p8' }, { to: 'm-p9' }] })
    expect(data.forCompany(CO).entrustedReminders.rounds(id)[2].reason).toBe('too_many')
    expect(posted.map(x => x.to)).toEqual(['m-p8', 'm-p9'])
  })

  it('送る先が分からない人は、相手にもしない', async () => {
    reach = { 'u-kashiwagi': null }
    const id = await made(plan)
    hour(2)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'unreachable' })
    expect([posted, people(id), announced()]).toEqual([[], [], []])
  })

  it.each([
    ['画面の出した人が別の人', 'hayashi', 'not_asker'],
    ['出した人を答えないアプリ', undefined, 'unsure'],
  ])('%s なら、送らず、済みと読めても止めない', async (_, by, why) => {
    const id = await made(plan)
    hour(2)
    for (const standing of [on('kashiwagi'), { is: 'done' } as Standing]) {
      expect(value(await svc.answer(sakura, id, value(svc.startLook(sakura, id, SEARCHED_READING)).lookId, { subject: 'R-1042', standing, reading: SEARCHED_READING, askedBy: by }))).toEqual({ is: 'held', why })
    }
    expect([posted, people(id), row(id).endedAt]).toEqual([[], [], null])
  })

  it('画面の出した人の名前が、本人とほかのメンバーで同じなら、送らず、済みと読めても止めない', async () => {
    members = [...members, 'x-sakura']
    const id = await made(plan)
    hour(2)
    for (const standing of [on('kashiwagi'), { is: 'done' } as Standing]) expect(await see(id, standing, 'sakura')).toEqual({ is: 'held', why: 'not_asker' })
    expect([posted, row(id).endedAt]).toEqual([[], null])
  })

  it('画面の出した人が本人なら、そのまま進む', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'), 'sakura')
    expect(announced()).toEqual(['kashiwagi'])
  })

  it('「見つからない」が続いても終わりにしない', async () => {
    const id = await made(plan)
    for (const h of [1, 5, 25]) { hour(h); expect(await see(id, { is: 'not_found' })).toEqual({ is: 'held', why: 'not_found' }) }
    expect(row(id).endedAt).toBeNull()
  })

  it('返事をくれた人にはもう送らず、後の承認者のために催促は続く', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    hour(2)
    await see(id, on('kashiwagi'))
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    expect([row(id).endedAt, people(id)[0].quietWhy]).toEqual([null, 'replied'])
    hour(5)
    expect(await see(id, on('kashiwagi'))).toEqual({ is: 'held', why: 'quiet' })
  })

  it.each([
    ['相手を決めて任せる', { steps: PLAN.steps }],
    ['{段} のある文', { texts: ['{段}の件です。'] }],
    ['「要確認」の残る文', { texts: ['【要確認】の件です。'] }],
    ['待ち時間が2時間より短い', { waitHours: 1 }],
  ])('%s は受けない', async (_, change) => {
    expect(code(await svc.show(sakura, { ...plan, ...change }))).toBe('bad_plan')
  })

  it('前の版の DB にも、名前と送る先の列を足して起動できる', async () => {
    conn.exec('DROP TRIGGER entrusted_reminder_people_way')
    for (const col of ['name', 'destination']) conn.exec(`ALTER TABLE entrusted_reminder_people DROP COLUMN ${col}`)
    migrateEntrustedReminders(conn)
    migrateEntrustedReminders(conn)
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    expect(people(id).map(p => [p.name, p.destination])).toEqual([['kashiwagi', 'place-of-u-kashiwagi']])
  })

  it('終わって30日たつと、知らせた名前と送る先も消える', async () => {
    const id = await made(plan)
    await see(id, on('kashiwagi'))
    value(svc.stop(sakura, id))
    hour(31 * 24)
    svc.sweep(CO)
    expect(people(id).map(p => [p.member, p.name, p.destination])).toEqual([['u-kashiwagi', null, null]])
  })
})

describe('任せる', () => {
  it('見せた中身と1つでも違えば任されない。名前が変わった時も、もう一度見せる', async () => {
    const shown = value(await svc.show(sakura, PLAN)).hash
    const press = { shownHash: shown, pressId: 'press-0001' }
    expect(code(await svc.entrust(sakura, { ...PLAN, subject: 'R-9999' }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, subject: null }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, steps: PLAN.steps.slice(1) }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, { ...PLAN, times: [PLAN.times[0], { ...PLAN.times[1], until: at(T0 + 6 * H) }] }, press))).toBe('changed')
    expect(code(await svc.entrust(sakura, PLAN, press))).toBe('ok')
  })

  it('会社のほかのメンバーでなければ、相手にできない（社外のアドレス・知らない人・本人）', async () => {
    for (const who of ['suzuki@a-corp.example', 'u-nobody', 'u-sakura']) expect(code(await svc.show(sakura, { ...PLAN, steps: [{ number: 1, asks: 'all' as const, chosen: null, name: '承認', people: [{ member: who, seenAs: 'だれか' }] }] }))).toBe('not_colleague')
  })

  it('読めない記録についてと、送る許可や返事を受け取る許可の無い人からは任されない。足りない物は、送る許可から順に1つずつ言う', async () => {
    reads = 'gone'
    expect(code(await svc.show(sakura, PLAN))).toBe('no_record')
    reads = 'read'
    hears = 'no'
    ready = 'not-allowed'
    expect(code(await svc.show(sakura, PLAN))).toBe('not_allowed')
    ready = 'unavailable'
    expect(code(await svc.show(sakura, PLAN))).toBe('cannot_hear')
    hears = 'off'
    expect(code(await svc.show(sakura, PLAN))).toBe('hearing_off')
    hears = 'yes'
    expect(code(await svc.show(sakura, PLAN))).toBe('cannot_check')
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

  const one = PLAN.times[0]
  const from = (f: number, u: number) => ({ times: [{ ...one, from: at(T0 + f * H), until: at(T0 + u * H) }] })
  // T0 is a Wednesday, 09:00 in the company's time.
  it.each([
    ['回が多すぎる', { times: [0, 1, 2, 5, 7, 8, 9, 12, 13, 14, 15, 16, 19].map(d => ({ ...one, from: at(T0 + (d * 24 + 1) * H), until: at(T0 + (d * 24 + 2) * H) })) }],
    ['回が無い', { times: [] }],
    ['続けて2回', { times: [one, { ...one, from: at(T0 + 4 * H), until: at(T0 + 5 * H) }] }],
    ['過ぎた時間', from(-24, -23)],
    ['60日より先', from(62 * 24 + 1, 62 * 24 + 2)],
    ['夜', from(11, 12)],
    ['夕方から夜にかけて', from(7, 10)],
    ['次の日まで', from(1, 25)],
    ['土曜', from(3 * 24 + 1, 3 * 24 + 2)],
    ['会社の休みの日', from(6 * 24 + 1, 6 * 24 + 2)],
    ['日時でない', { times: [{ ...one, from: 'あした' }] }],
    ['無い日', { times: [{ ...one, from: '2026-11-31T10:00', until: '2026-11-31T12:00' }] }],
    ['空の文', { times: [{ ...one }], texts: [' '] }],
    ['埋めていない所が残る文', { texts: ['（要確認：日にち）までにお願いします。'] }],
    ['相手がいない', { steps: [] }],
  ])('任せられない：%s', async (_, change) => {
    expect(code(await svc.show(sakura, { ...PLAN, ...change }))).toBe('bad_plan')
  })

  it('見せた回だけが、見せた会社の時間のとおりに預けられる。会社の時間が後で変わっても動かない', async () => {
    const id = await made()
    zone = 'America/New_York'
    expect(data.forCompany(CO).entrustedReminders.rounds(id).map(r => [r.from, r.until])).toEqual([
      ['2026-11-25T01:00:00.000Z', '2026-11-25T03:00:00.000Z'], ['2026-11-25T05:00:00.000Z', '2026-11-25T07:00:00.000Z'],
    ])
    expect(value(await svc.show(hayashi, { ...PLAN, steps: PLAN.steps.slice(0, 1), times: [{ ...one, from: '2026-11-25T10:00', until: '2026-11-25T12:00' }] })).content.timeZone).toBe(zone)
  })
})

describe('送らない', () => {
  const at1 = ms(PLAN.times[0].from)
  it.each<[string, Standing, string, string]>([
    ['読み取れない', { is: 'unsure' }, 'R-1042', 'unsure'],
    ['知らない答え', { is: 'approved' } as never, 'R-1042', 'unsure'],
    ['だれの番か分からない', unread, 'R-1042', 'who_unknown'],
    ['見せていない人の番', waitingOn('u-hayashi'), 'R-1042', 'not_shown'],
    ['別の物を見た', waitingOn('u-kashiwagi'), 'R-1043', 'other_subject'],
    ['別の物が済んでいた', { is: 'done' }, 'R-1043', 'other_subject'],
  ])('%s', async (_, standing, subject, why) => {
    const id = await made()
    now = at1
    expect(await look(id, standing, subject)).toEqual({ is: 'held', why })
    expect(states(id)).toEqual(['waiting', 'waiting'])
    // The same round may still go once it is known.
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('sent'))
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
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('sent'))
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
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('not_sent'))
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
  const at1 = ms(PLAN.times[0].from)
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
    expect(value(await svc.answer(sakura, id, newer, { ...seen, standing: { is: 'unsure' } }))).toEqual({ is: 'held', why: 'unsure' })
    let during = ''
    onTheWay = () => { during = code(svc.startLook(sakura, id)) }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('sent'))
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

  it('届いたか分からない時は、送り直さず、その人への続きも止めて、本人に知らせる', async () => {
    const id = await made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'server-error', reason: '503' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('unknown'))
    expect(states(id)).toEqual(['unknown', 'waiting'])
    expect(told).toEqual([{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'unsure_sent' }])
    expect(posted).toHaveLength(1)
  })

  it('送れなかったと分かった回は、そこで終わり、次の回は残る', async () => {
    const id = await made()
    now = at1
    answerOf = () => ({ ok: false, kind: 'refused', reason: 'no' })
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('not_sent'))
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
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('unknown'))
    expect(states(id)).toEqual(['unknown', 'waiting'])
    expect(posted).toEqual([])
    expect(told).toEqual([{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'unsure_sent' }])
  })

  it('表が、2度目の権利・見せていない文や回や人・終わった後の送り・書き換えを受け付けない', async () => {
    const id = await made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    const sql = (q: string) => () => conn.prepare(q).run()
    const repo = data.forCompany(CO).entrustedReminders
    const add = (company: string, round: number, step: number, to: string, nth: number) =>
      sql(`INSERT INTO entrusted_reminder_sends (company_id, reminder_id, round, to_user, step, turn_no, nth, look_id, claimed_at) VALUES ('${company}', '${id}', ${round}, '${to}', ${step}, 1, ${nth}, 'x', 'y')`)
    // Around the code's own check: again in the round, the same text again in another round, a round, a text or a person never shown, another company's.
    for (const wrong of [add(CO, 1, 0, 'u-kashiwagi', 2), add(CO, 2, 0, 'u-kashiwagi', 1), add(CO, 3, 0, 'u-kashiwagi', 2), add(CO, 2, 0, 'u-kashiwagi', 3), add(CO, 2, 0, 'u-hayashi', 1), add('co-2', 2, 0, 'u-kashiwagi', 2)]) expect(wrong).toThrow()
    expect(sql("UPDATE entrusted_reminder_sends SET state = 'sending'")).toThrow()
    expect(sql("UPDATE entrusted_reminder_sends SET to_user = 'u-morishita'")).toThrow()
    expect(sql("UPDATE entrusted_reminder_rounds SET state = 'waiting' WHERE round = 1")).toThrow()
    expect(sql("UPDATE entrusted_reminder_rounds SET until_at = '2027-01-01' WHERE round = 2")).toThrow()
    expect(sql(`INSERT INTO entrusted_reminder_rounds (company_id, reminder_id, round, from_at, until_at) VALUES ('${CO}', '${id}', 3, 'a', 'b')`)).toThrow()
    expect(sql("UPDATE entrusted_reminder_people SET member = 'u-hayashi'")).toThrow()
    expect(sql("UPDATE entrusted_reminders SET content = '{}'")).toThrow()
    expect(sql('UPDATE entrusted_reminders SET content = NULL, content_cleared_at = \'x\'')).toThrow()
    const claim = { round: 2, to: 'u-kashiwagi', step: 0, turnNo: 1, nth: 2, lookId: 'x', at: iso(now) }
    // An earlier turn of theirs: it went on and came back since.
    expect(repo.claimSend(id, { ...claim, turnNo: 0 })).toBe(false)
    repo.quiet(id, { step: 0, member: 'u-kashiwagi' }, 'replied', iso(now))
    expect(repo.claimSend(id, claim)).toBe(false)
    expect(sql('UPDATE entrusted_reminder_people SET quiet_at = NULL, quiet_why = NULL')).toThrow()
    repo.seeTurns(id, [{ step: 1, member: 'u-morishita', since: iso(now) }])
    svc.stop(sakura, id)
    expect(repo.claimSend(id, { ...claim, to: 'u-morishita', step: 1, nth: 1 })).toBe(false)
    expect(sql('UPDATE entrusted_reminders SET ended_at = NULL, end_reason = NULL')).toThrow()
  })
})

it('送る物は、いま送っている1通の分だけ、任せた文のままで作れる（送り終えた分・ほかの人の分・ほかの会社・書き換わった文では作れない）', async () => {
  const id = await made()
  now = ms(PLAN.times[0].from)
  const of = (to: string, company = CO, round = 1) => reminderToSend(data, company, { reminderId: id, round, to })
  const during: unknown[] = []
  onTheWay = () => {
    // As the member who entrusted it, and as nobody else.
    expect(openChatReplyToSend(of('u-kashiwagi')!, CO, 'u-sakura').from).toBe('u-sakura')
    expect(() => openChatReplyToSend(of('u-kashiwagi')!, CO, 'u-hayashi')).toThrow('another member')
    during.push(of('u-kashiwagi') !== null, of('u-morishita'), of('u-kashiwagi', CO, 2), of('u-kashiwagi', 'co-2'))
    conn.exec("SAVEPOINT x; DROP TRIGGER entrusted_reminders_fixed; UPDATE entrusted_reminders SET content = replace(content, 'ご確認', 'お支払い')")
    during.push(of('u-kashiwagi'))
    conn.exec('ROLLBACK TO x; RELEASE x')
  }
  await look(id, waitingOn('u-kashiwagi'))
  expect(during).toEqual([true, null, null, null, null])
  expect(of('u-kashiwagi')).toBeNull()
})

describe('止める', () => {
  const at1 = ms(PLAN.times[0].from)

  it('本人はいつでも止められ、送る直前でも止まる。本人が止めたことは知らせない', async () => {
    const id = await made()
    now = at1
    onTheWay = () => { svc.stop(sakura, id) }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('not_sent'))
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

  it('催促した相手から連絡が来たら、その人への催促だけ止まる。まだ送っていない相手からなら止まらない', async () => {
    const id = await made()
    now = at1
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    expect(row(id).endedAt).toBeNull()
    await look(id, waitingOn('u-kashiwagi'))
    svc.heard(CO, 'talk', 'place-of-u-morishita')
    svc.heard(CO, 'another-talk', 'place-of-u-kashiwagi')
    hears = 'no'
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    hears = 'yes'
    expect(row(id).endedAt).toBeNull()
    expect(told).toEqual([])
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    expect([row(id).endedAt, told]).toEqual([null, [{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'replied' }]])
    now = ms(PLAN.times[1].from)
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual({ is: 'held', why: 'quiet' })
  })

  it('相手の全員が止まったら、催促も終わる', async () => {
    const [, plan] = SUBJECTS[1]
    const id = await made(plan)
    now = at1
    await look(id, waitingOn('u-kashiwagi'), plan.subject!)
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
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
    for (const t of ['entrusted_reminders', 'entrusted_reminder_rounds', 'entrusted_reminder_people', 'entrusted_reminder_sends']) expect(conn.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 })
  })

  it('会社を保存した物から戻しても、送った回の結果ごと戻り、そこで止められる', async () => {
    const id = await made()
    now = at1
    await look(id, waitingOn('u-kashiwagi'))
    const rows = data.forCompany(CO).archive.exportRows()
    const kept = () => { const repo = data.forCompany(CO).entrustedReminders; return [row(id), repo.rounds(id), repo.people(id), repo.sends(id)] }
    const before = kept()
    conn.prepare('DELETE FROM companies WHERE id = ?').run(CO)
    expect(row(id)).toBeNull()
    expect(restoreCompanyRows(conn, CO, rows)).toMatchObject({ ok: true })
    expect(kept()).toEqual(before)
    expect(before[3]).toHaveLength(1)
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
  const at1 = ms(PLAN.times[0].from)
  const go = (id: string) => look(id, waitingOn('u-kashiwagi'))

  it('文のもとにした欄が変われば、送らずに終わって知らせる。送る直前でも、時計の見回りでも', async () => {
    const id = await made()
    now = at1
    fields = { ...fields, other: 'x' }
    onTheWay = () => { fields = { ...fields, due: '2026-12-04' } }
    expect(await go(id)).toEqual(went('not_sent'))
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
    expect(await go(id)).toEqual(went('not_sent'))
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
    now = ms(PLAN.times[1].until)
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
    expect(await go(id)).toEqual(went('sent'))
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
    const soon = [{ ...PLAN.times[0], from: at(now), until: at(now + H) }]
    // The same record under another number; then another record under the same number.
    for (const [i, change] of [{ subject: 'R-2' }, { recordId: 'request-cccccc' }].entries()) {
      const again = value(await entrust({ ...PLAN, ...change, steps: PLAN.steps.slice(0, 1), times: soon }, sakura, `press-000${i + 2}`)).id
      expect(await look(again, waitingOn('u-kashiwagi'), row(again).subject!)).toEqual({ is: 'held', why: 'too_soon' })
    }
    expect(posted).toHaveLength(1)
  })
})

/** Two things that go through several people: an approval, step after step; a check of a lent machine that two people both make. */
describe('順番に何人も通る物', () => {
  const day = (d: number, h: number) => ({ from: at(T0 + (d * 24 + h) * H), until: at(T0 + (d * 24 + h + 1) * H) })
  const APPROVAL: ReminderPlan = {
    ...PLAN, waitHours: 20, texts: ['{相手}さん、{段}をお願いします。', '{相手}さん、{段}がまだのようです。お願いします。'],
    steps: [
      { number: 1, asks: 'all' as const, chosen: null, name: '1次', people: [{ member: 'u-kashiwagi', seenAs: '柏木 みのり' }] },
      { number: 2, asks: 'all' as const, chosen: null, name: '2次', people: [{ member: 'u-morishita', seenAs: '森下 太一' }] },
      { number: 3, asks: 'all' as const, chosen: null, name: '3次', people: [{ member: 'u-kashiwagi', seenAs: '柏木 みのり' }] },
    ],
    times: [day(0, 1), day(1, 1), day(2, 1), day(5, 1), day(7, 1), day(8, 1)],
  }
  const CHECK: ReminderPlan = {
    ...SUBJECTS[1][1], onlyOne: false, texts: ['{相手}さん、{段}をお願いします。', '{相手}さん、明日使います。お願いします。'],
    steps: [{ number: null, asks: 'all' as const, chosen: null, name: '返す前の点検', people: [{ member: 'u-kashiwagi', seenAs: '柏木' }, { member: 'u-morishita', seenAs: '森下' }] }],
  }
  const round = (i: number, plan = APPROVAL) => { now = ms(plan.times[i].from) }
  const bodies = () => posted.map(p => [p.to, p.body])
  const K = '柏木 みのり', M = '森下 太一'

  it('番が移ったら、前の人は止まり、次の人は番になって20時間たってから。押した時に見せた文のまま、もう一度押さずに N次まで届く', async () => {
    const shown = value(await svc.show(sakura, APPROVAL)).rendered
    const id = await made(APPROVAL)
    round(0)
    expect(await look(id, turn(['1次', K]))).toEqual(went('sent'))
    now += 30 * 60_000
    // Its round is over, but whose turn it is now is seen all the same.
    round(1)
    expect(await look(id, turn(['2次', M]))).toEqual({ is: 'held', why: 'just_began' })
    round(2)
    expect((await look(id, turn(['2次', M]))).is).toBe('sends')
    round(3)
    expect(await look(id, turn(['3次', K]))).toEqual({ is: 'held', why: 'just_began' })
    round(4)
    expect((await look(id, turn(['3次', K]))).is).toBe('sends')
    round(5)
    expect(await look(id, { is: 'done' })).toEqual({ is: 'ended', why: 'done' })
    expect(bodies()).toEqual([['u-kashiwagi', shown[0].texts[0]], ['u-morishita', shown[1].texts[0]], ['u-kashiwagi', shown[2].texts[0]]])
    expect(posted[1].body).toBe('morishitaさん、2次をお願いします。')
    // Nothing went wrong on the way: nothing but the end is told.
    expect(told).toEqual([{ of: 'end', why: 'done' }])
  })

  it('同じ段の2人には、1人ずつ1通。1人から連絡が来ても、もう1人への催促は続く', async () => {
    const plan = CHECK
    const id = await made(plan)
    round(0, plan)
    const both = turn([null, '柏木'], ['返す前の 点検', '森下'])
    expect(await look(id, both, plan.subject!)).toEqual(went('sent', 'sent'))
    expect(states(id)).toEqual(['sent', 'waiting'])
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    round(1, plan)
    expect(await look(id, both, plan.subject!)).toEqual({ is: 'sends', sends: [{ to: 'u-morishita', state: 'sent' }], held: [{ to: 'u-kashiwagi', why: 'quiet' }] })
    expect(posted.map(p => p.to)).toEqual(['u-kashiwagi', 'u-morishita', 'u-morishita'])
    expect(told).toEqual([{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'replied' }, { of: 'end', why: 'rounds_over' }])
  })

  it('1人目へ送っている間に本人が止めたら、2人目へは送らない', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    answerOf = () => { svc.stop(sakura, id); return { ok: true, ref: null } }
    await look(id, turn([null, '柏木'], [null, '森下']), CHECK.subject!)
    expect(posted.map(p => p.to)).toEqual(['u-kashiwagi'])
  })

  it('1人目へ送っている間に見てから時間がたちすぎたら、2人目には送らず、送れなかったことを知らせる', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    answerOf = () => { now += 10 * 60_000 + 1; return { ok: true, ref: null } }
    expect(await look(id, turn([null, '柏木'], [null, '森下']), CHECK.subject!)).toEqual({ ...went('sent'), held: [{ to: 'u-morishita', why: 'stale' }] })
    now = ms(CHECK.times[0].until)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'partly', why: 'stale', last: false }])
  })

  it('2人のうち1人の送り先だけ変わっていれば、もう1人には届き、その回のうちにもう一度確かめ、送れなかったことを知らせる', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    reach = { 'u-kashiwagi': 'elsewhere' }
    const both = turn([null, '柏木'], [null, '森下'])
    expect(await look(id, both, CHECK.subject!)).toEqual({ is: 'sends', sends: [{ to: 'u-morishita', state: 'sent' }], held: [{ to: 'u-kashiwagi', why: 'destination_changed' }] })
    expect(await look(id, both, CHECK.subject!)).toEqual({ is: 'held', why: 'destination_changed' })
    now = ms(CHECK.times[0].until)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'partly', why: 'destination_changed', last: false }])
    expect(posted).toHaveLength(1)
  })

  it('1人目に送れなかったことは、2人目に届いても消えない', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    reach = { 'u-kashiwagi': 'elsewhere' }
    await look(id, turn([null, '柏木'], [null, '森下']), CHECK.subject!)
    now = ms(CHECK.times[0].until)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'partly', why: 'destination_changed', last: false }])
  })

  it('1人目へ送ったところでサーバーが止まったら、2人目に送っていないことを知らせる', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    answerOf = () => { now = ms(CHECK.times[0].until); svc.sweep(CO); return { ok: true, ref: null } }
    await look(id, turn([null, '柏木'], [null, '森下']), CHECK.subject!)
    svc.sweep(CO)
    expect(told).toContainEqual({ of: 'round', round: 1, what: 'partly', why: expect.any(String), last: false })
  })

  it('見せていない人が番に混ざっていたら、だれにも送らずに知らせる（一部だけ正しく読めたのかもしれない）', async () => {
    const id = await made(CHECK)
    round(0, CHECK)
    expect(await look(id, turn([null, '柏木'], [null, '代理 花']), CHECK.subject!)).toEqual({ is: 'held', why: 'not_shown' })
    now = ms(CHECK.times[0].until)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'skipped', why: 'not_shown', last: false }])
  })

  it.each<[string, Array<[string | null, string]>, string]>([
    ['2人の名前がつながって読めた', [[null, `${K} ${M}`]], 'not_shown'],
    ['名前の一部だけ', [[null, '柏木']], 'not_shown'],
    ['違う段にいる', [['2次', K]], 'not_shown'],
    ['見せていない段', [['4次', K]], 'not_shown'],
    ['2つの段にいる人で、どちらの段か分からない', [[null, K]], 'who_unknown'],
    ['だれもいない', [], 'who_unknown'],
    ['段が増えて場所がずれた（同じ人だが、段の名前が違う）', [[[3, '2次'], K]], 'not_shown'],
    ['段が減って場所がずれた（段の名前は同じだが、人が違う）', [[[1, '1次'], M]], 'not_shown'],
    ['段の名前だけが出て、見せていない段', [[[null, '4次']]], 'not_shown'],
    ['段も人も分からない', [[null]], 'who_unknown'],
  ] satisfies Array<[string, Array<[SeenAt, string?]>, string]>)('%s時は、だれにも送らない', async (_, seen, why) => {
    const id = await made(APPROVAL)
    round(0)
    expect(await look(id, turn(...seen))).toEqual({ is: 'held', why })
    expect(posted).toEqual([])
  })

  it('段の名前が全部同じでも、別の段の2人が同じ表示名でも、段の場所で見分けて届く。場所が分からなければ送らない', async () => {
    const steps = [['u-kashiwagi', '佐藤'], ['u-morishita', '佐藤'], ['u-kashiwagi', '佐藤']].map(([member, seenAs], i) => ({ number: [1, 3, 4][i], asks: 'all' as const, chosen: null, name: '承認', people: [{ member, seenAs }] }))
    const id = await made({ ...APPROVAL, steps })
    round(0)
    expect(await look(id, turn([[2, '承認'], '佐藤']))).toEqual({ is: 'held', why: 'not_shown' })
    for (const at of [[null, null], [null, '承認']] satisfies SeenAt[]) expect(await look(id, turn([at, '佐藤']))).toEqual({ is: 'held', why: 'who_unknown' })
    expect(await look(id, turn([[null, '承認']]))).toEqual({ is: 'held', why: 'who_unknown' })
    expect((await look(id, turn([[1, '承認'], '佐藤']))).is).toBe('sends')
    round(1)
    await look(id, turn([[3, '承認'], '佐藤']))
    round(2)
    expect((await look(id, turn([[3, null], '佐藤']))).is).toBe('sends')
    round(3)
    await look(id, turn([[4, '承認'], '佐藤']))
    round(4)
    // The step alone, called as others are: only with the whole row of them beside it, and none put in or taken out.
    const withRoute = (numbers: number[]): Standing => ({ is: 'waiting', turn: { is: 'read', now: [{ number: 4, step: '承認', people: null }], route: numbers.map(number => ({ number, step: '承認' })) } })
    expect(await look(id, turn([[4, '承認']]))).toEqual({ is: 'held', why: 'who_unknown' })
    for (const other of [[1, 2, 3, 4], [1, 4], [1, 3, 4, 5]]) expect(await look(id, withRoute(other))).toEqual({ is: 'held', why: 'not_shown' })
    expect((await look(id, withRoute([1, 3, 4]))).is).toBe('sends')
    expect(posted.map(p => p.to)).toEqual(['u-kashiwagi', 'u-morishita', 'u-kashiwagi'])
  })

  it('段の名前だけが出る所：押した時に見せた、その段の人へ届く', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn([[null, '2次']]))
    round(1)
    expect((await look(id, turn([[null, ' ２次']]))).is).toBe('sends')
    expect(bodies()).toEqual([['u-morishita', 'morishitaさん、2次をお願いします。']])
  })

  it('段の名前だけが出て、その段に2人いる時：全員要る段ではだれにも送らず知らせ、1人でよい段では押した時に選んだ人だけへ', async () => {
    const two = (chosen: string | null) => ({ ...CHECK, steps: [{ ...CHECK.steps[0], asks: chosen === null ? 'all' as const : 'one' as const, chosen }] })
    const all = await made(two(null))
    round(0, CHECK)
    expect(await look(all, turn([[null, '返す前の点検']]), CHECK.subject!)).toEqual({ is: 'held', why: 'who_unknown' })
    now = ms(CHECK.times[0].until)
    svc.sweep(CO)
    expect(told).toMatchObject([{ of: 'round', why: 'who_unknown' }])
    svc.stop(sakura, all)
    now = T0
    const id = value(await entrust(two('u-morishita'), sakura, 'press-0002')).id
    round(0, CHECK)
    expect((await look(id, turn([[null, '返す前の点検']]), CHECK.subject!)).is).toBe('sends')
    // Named on the page too: the one chosen, and nobody when it waits for the other only.
    now = ms(CHECK.times[1].from)
    expect(await look(id, turn([null, '柏木']), CHECK.subject!)).toEqual({ is: 'held', why: 'not_shown' })
    expect(posted.map(p => p.to)).toEqual(['u-morishita'])
  })

  it('確認だけの段の番なら、だれにも送らず、知らせもしない。催促しないと決めた人の番も同じ。人のいなかった段や、見せていない人の番なら、送らずに知らせる', async () => {
    const step = (number: number, name: string, asks: 'all' | 'one' | 'nobody', people: ReminderPlan['steps'][number]['people']) => ({ number, name, asks, chosen: null, people })
    const plan = { ...APPROVAL, steps: [step(1, '回覧', 'nobody', [{ member: 'u-morishita', seenAs: M }]), step(2, '課', 'all', []), step(3, '部', 'all', [{ member: null, seenAs: '外 さん' }]), step(5, '社', 'all', [{ member: 'u-kashiwagi', seenAs: K }])] }
    const shown = value(await svc.show(sakura, plan))
    expect(shown.rendered.map(x => [x.step, x.member])).toEqual([[3, 'u-kashiwagi']])
    expect(shown.content.people.map(p => p.member)).toEqual(['u-kashiwagi'])
    const id = await made(plan)
    round(0)
    for (const name of [undefined, M, 'ほか の人']) expect(await look(id, turn([[1, '回覧'], name]))).toEqual({ is: 'held', why: 'not_asked' })
    now = ms(plan.times[0].until)
    svc.sweep(CO)
    expect(told).toEqual([])
    round(1)
    for (const seen of [turn([[3, '部']]), turn([[3, '部'], '外 さん'])]) expect(await look(id, seen)).toEqual({ is: 'held', why: 'not_asked' })
    for (const seen of [turn([[2, '課']]), turn([[2, '課'], K]), turn([[3, '部'], '別 の人'])]) expect(await look(id, seen)).toEqual({ is: 'held', why: 'not_shown' })
    now = ms(plan.times[1].until)
    svc.sweep(CO)
    expect(told).toMatchObject([{ of: 'round', why: 'not_shown' }])
    round(2)
    await look(id, turn([[5, '社']]))
    round(3)
    expect((await look(id, turn([[5, '社']], [[1, '回覧']]))).is).toBe('sends')
    expect(posted.map(p => p.to)).toEqual(['u-kashiwagi'])
  })

  it('一覧に見つからないことが、間を空けて2回続いたら止めて知らせる。すぐの見直しや、間に「待ち」を見た時は数えない', async () => {
    const id = await made(APPROVAL)
    const missing: Standing = { is: 'not_found' }
    round(0)
    expect(await look(id, missing)).toEqual({ is: 'held', why: 'not_found' })
    now += 60_000
    expect(await look(id, missing)).toEqual({ is: 'held', why: 'not_found' })
    round(1)
    expect((await look(id, turn(['1次', K]))).is).toBe('sends')
    round(2)
    expect(await look(id, { is: 'unsure' })).toEqual({ is: 'held', why: 'unsure' })
    expect(await look(id, missing)).toEqual({ is: 'held', why: 'not_found' })
    // Seen waiting again, outside any round: the count begins anew.
    now += 3 * H
    await look(id, turn(['1次', K]))
    round(3)
    expect(await look(id, missing)).toEqual({ is: 'held', why: 'not_found' })
    round(4)
    expect(await look(id, missing)).toEqual({ is: 'ended', why: 'not_found' })
    expect([posted.length, told]).toEqual([1, [{ of: 'end', why: 'not_found' }]])
  })

  it('人の欄があるのにだれもいない時は、「人が分からない」とは別の答えで、だれにも送らない', async () => {
    const id = await made(APPROVAL)
    round(0)
    const now2 = [{ number: 1, step: '1次', people: [K] }, { number: 2, step: '2次', people: [] }]
    for (const now of [now2.slice(1), now2]) expect(await look(id, { is: 'waiting', turn: { is: 'read', now, route: null } })).toEqual({ is: 'held', why: 'who_unknown' })
    expect(posted).toEqual([])
  })

  it('空白や全角半角の違いだけなら、同じ人・同じ段', async () => {
    const id = await made(APPROVAL)
    round(0)
    expect(await look(id, turn(['１次', '柏木　みのり']))).toEqual(went('sent'))
  })

  it('番が読めない時は、前に番だった人へも送らない。読めない間も、番になった時は覚えている', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['2次', M]))
    expect(svc.listOwn(sakura)[0].people.find(p => p.member === 'u-morishita')?.turnSince).toBe(iso(now))
    round(1)
    expect(await look(id, unread)).toEqual({ is: 'held', why: 'who_unknown' })
    expect(svc.listOwn(sakura)[0].people.map(p => p.turnSince)).toEqual([null, null, null])
    expect(posted).toEqual([])
    expect(await look(id, turn(['2次', M]))).toMatchObject({ is: 'sends' })
  })

  it('番が戻ってきた人は、もう一度間を空けてから', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['2次', M]))
    round(1)
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'just_began' })
  })

  it('後ろの段に1通も届かない案は、押す前に、どの段かを言って断る', async () => {
    const r = await svc.show(sakura, { ...APPROVAL, times: APPROVAL.times.slice(0, 2) })
    expect(r).toMatchObject({ ok: false, refused: 'bad_plan', say: expect.stringContaining('「3次」') })
    expect(code(await svc.show(sakura, { ...APPROVAL, times: APPROVAL.times.slice(0, 3) }))).toBe('ok')
    // Nobody to remind in it: it takes no round.
    expect(code(await svc.show(sakura, { ...APPROVAL, times: APPROVAL.times.slice(0, 2), steps: APPROVAL.steps.map((s, i) => (i === 1 ? { ...s, asks: 'nobody' as const } : s)) }))).toBe('ok')
  })

  it('同じ段に、催促しない人がいても、もう1人には届く', async () => {
    const id = await made({ ...APPROVAL, steps: [{ ...APPROVAL.steps[0], people: [...APPROVAL.steps[0].people, { member: null, seenAs: '外 さん' }] }, ...APPROVAL.steps.slice(1)] })
    round(0)
    expect(await look(id, turn(['1次', '外 さん'], ['1次', K]))).toEqual(went('sent'))
  })

  it('最後の1通を送り終えたら、まだ回があっても、これ以上は送らないと1度だけ知らせる', async () => {
    const id = await made(APPROVAL)
    for (const i of [0, 1, 2]) { round(i); await look(id, turn(['1次', K])) }
    expect([posted.length, told]).toEqual([2, [{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'last_sent' }]])
    expect(svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:last_sent:0.1`)).toContain('決めた数を送り終えました')
    expect(svc.noticeText(sakura, `entrusted_reminder:${id}:person:u-kashiwagi:last_sent:0.2`)).toBeNull()
  })

  it('連絡で止まるのは、その時までに催促した段だけ。同じ人の後の段では、また届く。送れなかった相手からの連絡では止まらない', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['1次', K]))
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    expect(row(id).endedAt).toBeNull()
    round(1)
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'quiet' })
    await look(id, turn(['3次', K]))
    round(2)
    answerOf = () => ({ ok: false, kind: 'not-sent', reason: 'refused' })
    expect(await look(id, turn(['3次', K]))).toEqual(went('not_sent'))
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    answerOf = () => ({ ok: true, ref: 'talk' })
    round(3)
    expect(await look(id, turn(['3次', K]))).toEqual(went('sent'))
  })

  it('同じ回で1人に送れず、もう1人は番になったばかりでも、送れなかったことを知らせる', async () => {
    const both = turn([null, '柏木'], [null, '森下'])
    const id = await made({ ...CHECK, waitHours: 2, times: [{ from: at(T0 + H), until: at(T0 + 3 * H) }, { from: at(T0 + 5 * H), until: at(T0 + 7 * H) }] })
    now = T0 + 30 * 60_000
    await look(id, turn([null, '柏木']), CHECK.subject!)
    now = T0 + 1.5 * H
    answerOf = () => ({ ok: false, kind: 'not-sent', reason: 'refused' })
    expect(await look(id, both, CHECK.subject!)).toMatchObject({ sends: [{ to: 'u-kashiwagi', state: 'not_sent' }], held: [{ to: 'u-morishita', why: 'just_began' }] })
    now = T0 + 3 * H
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'not_sent', why: 'refused', last: false }])
  })

  it('最後の回で、まだ待つ人がいるうちは終わらず、その回のうちに届く。終わりの知らせには、1通も送っていない人が出る', async () => {
    const plan = { ...CHECK, waitHours: 2, times: [{ from: at(T0 + H), until: at(T0 + 7 * H) }] }
    const both = turn([null, '柏木'], [null, '森下'])
    const id = await made(plan)
    now = T0 + 30 * 60_000
    await look(id, turn([null, '柏木']), plan.subject!)
    now = ms(plan.times[0].from)
    expect(await look(id, both, plan.subject!)).toMatchObject({ is: 'sends', sends: [{ to: 'u-kashiwagi' }], held: [{ to: 'u-morishita', why: 'just_began' }] })
    expect(row(id).endedAt).toBeNull()
    now += 2 * H
    expect(await look(id, both, plan.subject!)).toMatchObject({ is: 'sends', sends: [{ to: 'u-morishita' }] })
    now = T0
    const two = value(await entrust({ ...plan, recordId: 'lending-two', subject: '貸出 78', times: [{ from: at(T0 + 5 * H), until: at(T0 + 7 * H) }] }, sakura, 'press-0002')).id
    now = T0 + 5 * H
    await look(two, turn([null, '柏木']), '貸出 78')
    expect(row(two).endReason).toBe('rounds_over')
    expect(svc.noticeText(sakura, `entrusted_reminder:${two}:end:rounds_over`)).toContain('morishitaさんには、1通も送っていません。')
  })

  it('記録の状態が変わっただけでは、何も送らない。送れるのは、その時に見た答えだけ', async () => {
    const id = await made(APPROVAL)
    round(0)
    for (const state of ['waiting', 'done']) { fields = { ...fields, state }; svc.sweep(CO) }
    expect([posted, row(id).endedAt]).toEqual([[], null])
    expect((await look(id, turn(['1次', K]))).is).toBe('sends')
  })

  it('だれも見に行けない回が続いたら、知らせるのは最初と最後だけ', async () => {
    const id = await made(APPROVAL)
    for (const t of APPROVAL.times) { now = ms(t.until); svc.sweep(CO) }
    expect(told).toMatchObject([{ of: 'round', round: 1 }, { of: 'round', round: 6, last: true }])
    expect(states(id)).toHaveLength(6)
  })

  it('記録に別の番号があれば、任せる時も、後から番号を結ぶ時も断る。数字で残る番号も同じ物と分かる', async () => {
    fields = { ...fields, no: 1042 }
    expect(code(await svc.show(sakura, { ...PLAN, subjectIn: 'no', subject: '1043' }))).toBe('other_subject')
    const id = await made({ ...PLAN, subjectIn: 'no', subject: null })
    expect(code(svc.setSubject(sakura, id, '1043'))).toBe('other_subject')
    expect(code(svc.setSubject(sakura, id, '1042'))).toBe('ok')
    now = ms(PLAN.times[0].from)
    expect((await look(id, waitingOn('u-kashiwagi'), '1042')).is).toBe('sends')
  })

  it('記録を見られなくなったら、一覧に相手も結果も出ず、知らせにも名前が出ない', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['1次', K]))
    svc.heard(CO, 'talk', 'place-of-u-kashiwagi')
    const key = `entrusted_reminder:${id}:person:u-kashiwagi:replied:0.1`
    expect(svc.noticeText(sakura, key)).toContain('kashiwagiさん')
    reads = 'gone'
    const v = svc.listOwn(sakura)[0]
    expect([v.people, v.rounds.flatMap(r => r.sends), v.content]).toEqual([[], [], null])
    expect(svc.noticeText(sakura, key)).toMatch(/^相手の1人から/)
  })

  it('1人だけで済むと業務が決めている物は、番が読めなくても待ちなら届く。その決まりが無くなれば送らない。見せていない人の番でも送らない', async () => {
    const [, plan] = SUBJECTS[1]
    const id = await made(plan)
    round(0, plan)
    onlyOne = false
    expect(await look(id, unread, plan.subject!)).toEqual({ is: 'held', why: 'who_unknown' })
    onlyOne = true
    expect(await look(id, waitingOn('u-hayashi'), plan.subject!)).toEqual({ is: 'held', why: 'not_shown' })
    expect(await look(id, unread, plan.subject!)).toEqual(went('sent'))
  })

  it('送る直前に番が移って戻っていたら（差し戻し）、前の番の文は送らない', async () => {
    const id = await made(APPROVAL)
    round(0)
    const repo = data.forCompany(CO).entrustedReminders
    onTheWay = () => {
      expect(() => conn.exec("UPDATE entrusted_reminder_sends SET state = 'sent', turn_no = 2")).toThrow()
      for (const p of [{ step: 1, member: 'u-morishita' }, { step: 0, member: 'u-kashiwagi' }]) repo.seeTurns(id, [{ ...p, since: iso(now) }])
    }
    expect(await look(id, turn(['1次', K]))).toEqual(went('not_sent'))
    expect(posted).toEqual([])
  })

  it('差し戻されて番が戻った人には、また1通目の文から送る', async () => {
    const id = await made(APPROVAL)
    for (const i of [0, 1]) { round(i); await look(id, turn(['1次', K])) }
    round(2)
    await look(id, turn(['2次', M]))
    round(3)
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'just_began' })
    round(4)
    expect((await look(id, turn(['1次', K]))).is).toBe('sends')
    const first = 'kashiwagiさん、1次をお願いします。'
    expect(posted.map(p => p.body)).toEqual([first, 'kashiwagiさん、1次がまだのようです。お願いします。', first])
  })

  it('照らせない名前が混ざった時や番が読めない時をはさんでも、番の人の待ち時間も、文の数も、最初からにならない', async () => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['1次', K]))
    now += H / 2
    await look(id, turn(['1次', '代理 花']))
    await look(id, unread)
    round(1)
    expect((await look(id, turn(['1次', K]))).is).toBe('sends')
    expect(posted[1].body).toBe('kashiwagiさん、1次がまだのようです。お願いします。')
    round(2)
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'enough' })
  })

  it.each<[string, () => void]>([
    ['その人から連絡が来た', () => { svc.heard(CO, 'talk', 'place-of-u-kashiwagi') }],
    ['その人が会社から外れた', () => { members = members.filter(m => m !== 'u-kashiwagi') }],
  ])('送る直前に%sら、送らない', async (_, change) => {
    const id = await made(APPROVAL)
    round(0)
    await look(id, turn(['1次', K]))
    round(1)
    onTheWay = change
    expect(await look(id, turn(['1次', K]))).toEqual(went('not_sent'))
    expect(posted).toHaveLength(1)
  })

  it('同じ人へは、見せた文の数まで', async () => {
    const id = await made(APPROVAL)
    for (const i of [0, 1]) { round(i); expect((await look(id, turn(['1次', K]))).is).toBe('sends') }
    round(2)
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'enough' })
    expect(bodies()).toEqual([['u-kashiwagi', 'kashiwagiさん、1次をお願いします。'], ['u-kashiwagi', 'kashiwagiさん、1次がまだのようです。お願いします。']])
  })

  it('記録の番号が後から直されたら、前の番号で見た様子では送らない（送る直前でも）', async () => {
    fields = { ...fields, number: 'R-1042' }
    const id = await made({ ...APPROVAL, subjectIn: 'number' })
    round(0)
    fields = { ...fields, number: 'R-2000' }
    expect(await look(id, turn(['1次', K]))).toEqual({ is: 'held', why: 'other_subject' })
    fields = { ...fields, number: 'R-1042' }
    onTheWay = () => { fields = { ...fields, number: null } }
    expect(await look(id, turn(['1次', K]))).toEqual(went('not_sent'))
    expect(posted).toEqual([])
    expect(code(await svc.show(hayashi, { ...APPROVAL, recordId: 'request-cccccc', subjectIn: 'no_such' }))).toBe('no_such_field')
  })

  const S = (n: number, member = (i: number) => `u-p${i}`) => Array.from({ length: n }, (_, i) => ({ number: i + 1, asks: 'all' as const, chosen: null, name: `${i}次`, people: [{ member: member(i), seenAs: member(i) }] }))
  it.each<[string, Partial<ReminderPlan>]>([
    ['相手が11人', { steps: [{ number: 1, asks: 'all' as const, chosen: null, name: '全員', people: S(11).map(x => x.people[0]) }] }],
    ['11段', { steps: S(11, () => 'u-kashiwagi') }],
    ['段の場所が逆', { steps: [APPROVAL.steps[1], APPROVAL.steps[0]] }],
    ['段の場所が同じ', { steps: [APPROVAL.steps[0], { ...APPROVAL.steps[1], number: 1 }] }],
    ['段の場所が一部だけ無い', { steps: [APPROVAL.steps[0], { ...APPROVAL.steps[1], number: null }] }],
    ['段の場所が0', { steps: [{ ...APPROVAL.steps[0], number: 0 }] }],
    ['1人でよい段で、選んだ相手がその段の人でない', { steps: [{ ...APPROVAL.steps[0], asks: 'one', chosen: 'u-morishita' }, APPROVAL.steps[1]] }],
    ['1人でよい段に2人いて、だれに催促するか選んでいない', { steps: [{ ...CHECK.steps[0], asks: 'one', chosen: null }] }],
    ['全員要る段で、1人だけを選んでいる', { steps: [{ ...CHECK.steps[0], chosen: 'u-morishita' }] }],
    ['催促する相手が、どの段にもいない', { steps: [{ ...APPROVAL.steps[0], asks: 'nobody' }, { ...APPROVAL.steps[1], people: [] }] }],
    ['同じ段に同じ人が2回', { steps: [{ number: 1, asks: 'all' as const, chosen: null, name: '1次', people: [APPROVAL.steps[0].people[0], { member: 'u-kashiwagi', seenAs: '別名' }] }] }],
    ['段の場所が分からない所で、1つの名前が2人の相手に付く', { steps: [{ ...APPROVAL.steps[0], number: null }, { ...APPROVAL.steps[1], number: null, people: [{ member: 'u-morishita', seenAs: K }] }] }],
    ['同じ段で、1つの名前が2人の相手に付く', { steps: [{ ...APPROVAL.steps[0], people: [...APPROVAL.steps[0].people, { member: 'u-morishita', seenAs: '柏木　みのり' }] }] }],
    ['1人だけの物に2人', { onlyOne: true }],
    ['文が4通', { texts: ['1', '2', '3', '4'] }],
    ['文が無い', { texts: [] }],
    ['知らない印', { texts: ['{期日}までにお願いします。'] }],
    ['間が短すぎる', { waitHours: 1 }],
    ['間が数でない', { waitHours: Number.NaN }],
  ])('任せられない：%s', async (_, change) => {
    members = [...members, ...S(11).map((_x, i) => `u-p${i}`)]
    expect(code(await svc.show(sakura, { ...APPROVAL, ...change }))).toBe('bad_plan')
  })

  it('10人・10段までは任せられる。1人だけで済むと業務が決めていない物は、そうは任せられない', async () => {
    members = [...members, ...S(10).map((_x, i) => `u-p${i}`)]
    expect(code(await svc.show(sakura, { ...APPROVAL, steps: S(10) }))).toBe('bad_plan')
    expect(code(await svc.show(sakura, { ...APPROVAL, steps: S(10), waitHours: 2, times: [0, 1, 2, 5, 7].flatMap(d => [day(d, 1), day(d, 5)]) }))).toBe('ok')
    onlyOne = false
    expect(code(await svc.show(sakura, SUBJECTS[1][1]))).toBe('not_only_one')
  })
})

describe('途中で失敗しても、二重に送らない', () => {
  const at1 = ms(PLAN.times[0].from)

  it('送る係が例外を投げたら「分からない」にして、その人への続きも止める', async () => {
    const id = await made()
    now = at1
    answerOf = () => { throw new Error('cut off') }
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('unknown'))
    expect([states(id), told]).toEqual([['unknown', 'waiting'], [{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'unsure_sent' }]])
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
    expect(await look(id, waitingOn('u-kashiwagi'))).toEqual(went('not_sent'))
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
    expect([states(id)[0], told]).toEqual(['unknown', [{ of: 'person', member: 'u-kashiwagi', name: 'kashiwagi', why: 'unsure_sent' }]])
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
    now = ms(PLAN.times[0].from)
    await look(id, { is: 'unsure' })
    svc.sweep(CO)
    expect(told).toEqual([])
    now = ms(PLAN.times[0].until)
    svc.sweep(CO)
    svc.sweep(CO)
    expect(told).toEqual([{ of: 'round', round: 1, what: 'skipped', why: 'unsure', last: false }])
    now = ms(PLAN.times[1].until)
    svc.sweep(CO)
    expect(told.slice(1)).toEqual([{ of: 'round', round: 2, what: 'skipped', why: 'not_looked', last: true }])
    expect([row(id).endReason, posted]).toEqual(['rounds_over', []])
  })

  it('この仕組みの無い版で動いていたあいだに過ぎた回は、戻ったあとも送らない', async () => {
    const id = await made()
    now = ms(PLAN.times[1].until) + 1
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
