/**
 * When a Mac notification interrupts (owner decision 2026-12-26; shared/core/notice-timing.ts, features/notifications/gather.ts):
 * at once only what waiting would make too late, the rest together in the morning, at 11:00 and at 16:00. The real watcher
 * over a fake server and clock; 2026-12-21 is a Monday.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cannotWait, lastGathering, nextGathering } from '../../shared/core/notice-timing'
import { createNotificationsWatcher } from '../electron/features/notifications/watcher'
import { AT_ONCE } from '../electron/features/notifications/gather'
import { fileGatherStore } from '../electron/features/notifications/shown-store'
import type { SetToPress } from '../shared/notifications-app'

const QUESTION = 'question-1'
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }
const ms = (local: string) => Date.parse(`${local}:00+09:00`)

interface Turn { id: string; type: string; title: string; state: string; fields: Record<string, unknown>; tellNow?: boolean }
const work = (id: string, due: string | null = null, more: Partial<Turn> = {}): Turn => ({ id, type: 'task', title: `秘密の題名 ${id}`, state: 'in_progress', fields: due ? { due } : {}, ...more })
const approval = (id: string, tellNow?: boolean): Turn => work(id, null, { type: 'approval', state: 'pending', ...(tellNow !== undefined ? { tellNow } : {}) })
const notice = (id: string, kind: string, recordId = '', more: object = {}) => ({
  id, kind, recordId, recordType: recordId ? 'task' : '', recordTitle: '', version: 1, text: id, createdAt: '2026-12-21T00:00:00Z', read: false, desktop: { title: `${kind} の知らせ`, body: id }, ...more,
})

/** One PC of one member over a server the test moves along. */
function pc(o: { memory?: Parameters<typeof createNotificationsWatcher>[0]['gathered']; userId?: () => string } = {}) {
  const w = {
    now: '2026-12-21T09:05', turn: [] as Turn[], notices: [] as unknown[], sets: null as SetToPress[] | null, holidays: [] as string[], absent: false, offline: false, more: 0, onDayRead: () => {},
    shown: [] as Array<{ at: string; title: string; body: string; target: unknown }>,
  }
  const kept = { memory: null as unknown, ids: [] as string[] }
  const start = () => createNotificationsWatcher({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, log: { warn: () => {} }, setInterval: () => 0, clearInterval: () => {},
    now: () => ms(w.now), userId: o.userId ?? (() => 'user-1'),
    desktopNotify: (title, body, click) => w.shown.push({ at: w.now.slice(11), title, body, target: click.target }),
    sets: () => w.sets,
    shownNotices: { load: () => kept.ids, save: ids => { kept.ids = ids } },
    gathered: o.memory ?? { load: () => structuredClone(kept.memory), save: all => { kept.memory = structuredClone(all) } },
    fetch: (async (url: string) => {
      if (w.offline) throw new Error('offline')
      if (url.endsWith('/absences')) w.onDayRead()
      const data = url.endsWith('/my-turn') ? { total: w.turn.length + w.more, records: w.turn }
        : url.endsWith('/me/notifications') ? { available: true, unread: 0, items: w.notices }
          : url.endsWith('/task-settings') ? { settings: { companyHolidays: w.holidays.map(date => ({ date })) } }
            : url.endsWith('/absences') ? { absences: [{ active: w.absent }] } : null
      return Response.json({ data })
    }) as unknown as typeof fetch,
  })
  let watcher = start()
  const at = async (time: string) => { w.now = time.length > 5 ? time : `${w.now.slice(0, 11)}${time}`; watcher.signal('co'); await settle(); return w.shown.length }
  return {
    w, at,
    open: async () => { await watcher.watch('co'); await settle() },
    restart: async (time: string) => { watcher.stop(); w.now = `${w.now.slice(0, 11)}${time}`; watcher = start(); await watcher.watch('co'); await settle() },
    stop: () => watcher.stop(),
  }
}
/** A PC open since the morning, its 9:00 over. */
async function opened(o: Parameters<typeof pc>[0] = {}) { const p = pc(o); await p.open(); return p }

test('what cannot wait: the next gathering comes later than two hours before the due — by business days, a date alone meaning the end of its day', () => {
  const rows: Array<[string, string | null, boolean, string[]?]> = [
    ['2026-12-21T09:10', '2026-12-21T13:00', false], // 11:00 is just in time
    ['2026-12-21T09:10', '2026-12-21T12:59', true],
    ['2026-12-21T11:00', '2026-12-21', false], // 16:00, two hours before 18:00
    ['2026-12-21T16:00', '2026-12-21', true],
    ['2026-12-21T16:10', '2026-12-22', false],
    ['2026-12-21T16:10', '2026-12-22T10:30', true],
    ['2026-12-25T17:00', '2026-12-28T10:00', true], // Friday evening: Monday 9:00 is too late
    ['2026-12-25T17:00', '2026-12-28', false],
    ['2026-12-25T17:00', '2026-12-28', true, ['2026-12-28']], // the company is closed on that Monday
    ['2026-12-21T09:10', '2026-12-18', true], // past
    ['2026-12-21T09:10', null, false],
    ['2026-12-21T09:10', 'なるべく早く', false],
  ]
  for (const [now, due, expected, holidays] of rows) assert.equal(cannotWait(due, now, holidays), expected, `${now} ${due}`)
  assert.equal(nextGathering('2026-12-25T16:00'), '2026-12-28T09:00')
  assert.deepEqual(['2026-12-21T08:59', '2026-12-21T10:59', '2026-12-21T17:59', '2026-12-21T18:00', '2026-12-20T12:00'].map(n => lastGathering(n)), [null, '2026-12-21T09:00', '2026-12-21T16:00', null, null])
})

/** The design's day: a morning, five things by 10:30, one at 13:20 that holds up a work due at 15:00. `marks`: the server says what can wait. */
async function day(marks: boolean) {
  const p = pc()
  const said = (tellNow: boolean) => (marks ? { tellNow } : {})
  p.w.now = '2026-12-21T08:40'
  p.w.turn = [work('task-aaaaaa00', '2026-12-21')]
  p.w.notices = [notice('n-morning', 'morning_summary')]
  await p.open()
  const request = (time: string, id: string, tellNow = false) => { p.w.turn = [...p.w.turn, { ...approval(id), ...said(tellNow) }]; return p.at(time) }
  const question = (time: string, id: string) => { p.w.notices = [...p.w.notices, notice(id, 'run_question', '', { questionId: QUESTION, ...said(false) })]; return p.at(time) }
  await request('09:10', 'approval-aaaa01')
  await question('09:25', 'n-question-1')
  p.w.notices = [...p.w.notices, notice('n-asked', 'asked', 'task-cccccc03')]
  p.w.turn = [...p.w.turn, work('task-cccccc03')]
  await p.at('09:40')
  await question('10:15', 'n-question-2')
  await request('10:30', 'approval-eeee05')
  await p.at('11:02')
  await request('13:20', 'approval-ffff06', true)
  for (const t of ['15:00', '16:01', '17:30']) await p.at(t)
  return p.w.shown
}

test('the design\'s day of seven interruptions is three: the morning, 11:00, and the one that could not wait', async () => {
  assert.deepEqual((await day(true)).map(s => [s.at, s.title, s.body, s.target]), [
    ['08:40', 'morning_summary の知らせ', 'n-morning', 'tasks'],
    ['11:02', '確かめてほしいことが 5 件あります', 'やること 1件・AI からの質問 2件・承認のお願い 2件', 'first'],
    ['13:20', '承認のお願いが来ました', '秘密の題名 approval-ffff06', { recordId: 'approval-ffff06' }],
  ])
})

test('a server that does not say what an approval or a question holds up: each is told at once, as before', async () => {
  assert.deepEqual((await day(false)).map(s => s.at), ['08:40', '09:10', '09:25', '10:15', '10:30', '11:02', '13:20'])
})

const asks = (id: string, tellNow: boolean, more: object = {}) => notice(id, 'run_question', '', { questionId: QUESTION, tellNow, ...more })

test('a question waits for the gathering as long as it needs an answer, opens its own card, and the morning says it beside the turn', async () => {
  const p = await opened()
  // Friday evening's, on Monday: the server no longer calls it fresh.
  await p.at('2026-12-25T16:00')
  p.w.notices = [asks('n-q1', false)]
  assert.equal(await p.at('17:00'), 0)
  p.w.notices = [asks('n-q1', false, { desktop: undefined })]
  await p.at('2026-12-28T09:00')
  assert.deepEqual(p.w.shown.map(s => [s.title, s.body, s.target]), [['確かめてほしいことが 1 件あります', 'AI からの質問 1件', 'first']])
  // Its work's due moved near: told then, once.
  p.w.notices = [asks('n-q2', false)]
  assert.equal(await p.at('09:30'), 1)
  p.w.notices = [asks('n-q2', true)]
  assert.equal(await p.at('09:35'), 2)
  assert.deepEqual([p.w.shown[1].title, p.w.shown[1].target], ['run_question の知らせ', { questionId: QUESTION }])
  assert.equal(await p.at('11:00'), 2)
  // The summary counts あなたの番 alone.
  p.w.turn = [work('task-aaaaaa01')]
  p.w.notices = [notice('n-morning', 'morning_summary'), asks('n-q3', false)]
  await p.at('2026-12-29T08:35')
  assert.deepEqual(p.w.shown.slice(2).map(s => s.body), ['ほかに AI からの質問 1件。n-morning'])
  assert.equal(await p.at('09:00'), 3)
})

test('someone away hears only a question that cannot wait: nobody stands in for them there', async () => {
  const p = pc()
  p.w.absent = true
  await p.open()
  p.w.turn = [approval('approval-aaaa01', true)]
  p.w.notices = [asks('n-q1', false), asks('n-q2', true)]
  await p.at('09:30')
  await p.at('11:00')
  assert.deepEqual(p.w.shown.map(s => s.body), ['n-q2'])
})

test('a set ready to press is one thing with its requests: gathered, or told at once when it or one of them cannot wait or the server does not say', async () => {
  const set = (n: number, more: Partial<SetToPress> = {}): SetToPress => ({ key: `set:run-${n}`, recordId: `visit-aaaaa${n}`, itemIds: [`approval-aaaa0${n}`], ...more })
  const p = await opened()
  p.w.sets = [set(1, { waited: true })]
  assert.equal(await p.at('09:10'), 0)
  p.w.sets = [set(1, { waited: true }), set(2, { tellNow: false })]
  p.w.turn = [approval('approval-aaaa02', false)]
  assert.equal(await p.at('09:15'), 0)
  await p.at('11:00')
  assert.deepEqual(p.w.shown.map(s => s.body), ['確かめて送るもの 2件'])
  // Told once: a read of the sets that fails or misses it does not make it, or its request, news.
  for (const sets of [null, [], [set(2, { tellNow: true })]]) { p.w.sets = sets; assert.equal(await p.at('11:20'), 1) }
  const now = ['確かめて送るものができました', { recordId: 'visit-aaaaa3' }]
  for (const [i, near] of [set(3, { tellNow: true }), set(3), set(3, { tellNow: false })].entries()) {
    const q = await opened()
    q.w.sets = []
    await q.at('09:10')
    q.w.sets = [near]
    q.w.turn = [approval('approval-aaaa03', i === 2)]
    await q.at('09:15')
    assert.deepEqual(q.w.shown.map(s => [s.title, s.target]), [now])
  }
  // The morning's summary counts its requests, and nothing of a draft alone.
  p.w.sets = [set(4, { tellNow: false }), set(5, { tellNow: false, itemIds: ['visit-aaaaa5'] })]
  p.w.turn = [approval('approval-aaaa04', false)]
  p.w.notices = [notice('n-morning', 'morning_summary')]
  await p.at('2026-12-22T08:35')
  assert.deepEqual(p.w.shown.slice(1).map(s => s.body), ['ほかに 確かめて送るもの 1件。n-morning'])
  assert.equal(await p.at('11:00'), 2)
})

test('fifty works handed to one person from outside, a few at a time as a list is read after a long break, are one notification', async () => {
  const p = await opened()
  const ids = Array.from({ length: 50 }, (_, i) => `task-out${String(i).padStart(3, '0')}`)
  for (const [i, time] of ['09:10', '09:11', '09:12', '09:13', '09:14'].entries()) {
    const come = ids.slice(0, (i + 1) * 10)
    p.w.turn = come.map(id => work(id))
    p.w.notices = come.map(id => notice(`n-${id}`, 'asked', id))
    await p.at(time)
  }
  for (const t of ['11:02', '16:01']) await p.at(t)
  assert.deepEqual(p.w.shown.map(s => [s.at, s.title]), [['11:02', '確かめてほしいことが 50 件あります']])
})

test('a gathering tells once, only what still waits, and never a title; nothing new, no notification', async () => {
  const p = await opened()
  p.w.turn = [work('task-aaaaaa01'), work('task-aaaaaa02')]
  assert.equal(await p.at('10:00'), 0)
  p.w.turn = [work('task-aaaaaa02')]
  await p.at('11:00')
  assert.deepEqual(p.w.shown.map(s => [s.title, s.body]), [['確かめてほしいことが 1 件あります', 'やること 1件']])
  for (const t of ['11:05', '15:00', '16:00', '17:00']) assert.equal(await p.at(t), 1)
  // Every one is counted, and one record is one thing whatever tells of it.
  p.w.turn = Array.from({ length: 5 }, (_, i) => work(`task-bbbbbb0${i}`))
  p.w.notices = [notice('n-asked', 'asked', 'task-bbbbbb00'), notice('n-nudged', 'nudged', 'task-bbbbbb00'), notice('n-gone', 'asked', 'task-zzzzzz99')]
  await p.at('2026-12-22T11:00')
  assert.equal(p.w.shown.at(-1)!.title, '確かめてほしいことが 5 件あります')
  assert.ok(!JSON.stringify(p.w.shown).includes('秘密'))
})

test('several that cannot wait are one notification; a due moved nearer is told when it is', async () => {
  const p = await opened()
  p.w.turn = Array.from({ length: 4 }, (_, i) => work(`task-aaaaaa0${i}`, '2026-12-21T12:00'))
  await p.at('09:30')
  assert.deepEqual(p.w.shown.map(s => s.title), ['確かめてほしいことが 4 件あります'])
  p.w.turn = [work('task-bbbbbb01', '2026-12-25')]
  assert.equal(await p.at('09:35'), 1)
  p.w.turn = [work('task-bbbbbb01', '2026-12-21T12:00')]
  assert.equal(await p.at('09:40'), 2)
  assert.equal(await p.at('11:00'), 2)
})

test('the app closed, off line or started again over a gathering: it is told once when the app is back, and never twice', async () => {
  const p = await opened()
  p.w.turn = [work('task-aaaaaa01')]
  await p.at('09:30')
  p.w.offline = true
  assert.equal(await p.at('11:00'), 0)
  p.w.offline = false
  // 11:00 and 16:00 both over: one.
  await p.restart('16:20')
  assert.equal(p.w.shown.length, 1)
  await p.restart('16:30')
  assert.equal(p.w.shown.length, 1)
  // What came while the app was closed and cannot wait is told as it opens; what is not known waits for the gathering.
  p.w.turn = [...p.w.turn, work('task-bbbbbb01', '2026-12-21'), approval('approval-bbbb02')]
  await p.restart('17:00')
  assert.deepEqual(p.w.shown.slice(1).map(s => s.target), [{ recordId: 'task-bbbbbb01' }])
  await p.at('2026-12-22T09:00')
  assert.equal(p.w.shown.at(-1)!.body, '承認のお願い 1件')
  // The clock set back within the day repeats nothing; far ahead and back, the gatherings go on.
  const told = p.w.shown.length
  p.w.turn = [...p.w.turn, work('task-cccccc01')]
  await p.at('08:00'); assert.equal(await p.at('09:10'), told)
  p.w.turn = []
  await p.at('2027-03-01T09:00')
  p.w.turn = [work('task-dddddd01')]
  await p.at('2026-12-22T10:00')
  assert.equal(await p.at('11:00'), told + 1)
})

test('a first look on a PC that knows nothing of the member tells nothing of what waited; another member\'s memory is not theirs', async () => {
  let user = 'user-1'
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-gather-')), 'notices-gathered.json')
  const p = pc({ memory: fileGatherStore(file), userId: () => user })
  p.w.turn = [work('task-aaaaaa01', '2026-12-18'), approval('approval-aaaa02')]
  await p.open()
  assert.equal(await p.at('11:00'), 0)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('秘密'), 'ids and a time only')
  user = 'user-2'
  p.w.turn = [work('task-bbbbbb01')]
  await p.restart('11:10')
  assert.equal(await p.at('16:00'), 0)
  // A file no one can read is a PC that knows nothing.
  fs.writeFileSync(file, '{"user-2/co":')
  await p.restart('16:10')
  assert.equal(p.w.shown.length, 0)
  fs.rmSync(path.dirname(file), { recursive: true })
})

test('a memory that cannot be written still tells, once, while the app runs', async () => {
  const p = await opened({ memory: { load: () => null, save: () => { throw new Error('full') } } })
  p.w.turn = [work('task-aaaaaa01', '2026-12-21T12:00')]
  assert.equal(await p.at('09:30'), 1)
  assert.equal(await p.at('09:35'), 1)
})

test('signed out while a look is still being told: nothing of it is shown', async () => {
  const p = await opened()
  p.w.turn = [work('task-aaaaaa01', '2026-12-21T12:00')]
  p.w.onDayRead = () => p.stop()
  assert.equal(await p.at('09:30'), 0)
})

test('a day off or away: nothing is gathered; what cannot wait is told on a day off, never to someone away', async () => {
  const off = pc()
  off.w.holidays = ['2026-12-21']
  await off.open()
  off.w.turn = [work('task-aaaaaa01'), work('task-aaaaaa02', '2026-12-21')]
  await off.at('11:00')
  assert.deepEqual(off.w.shown.map(s => s.target), [{ recordId: 'task-aaaaaa02' }])
  const away = pc()
  away.w.absent = true
  await away.open()
  away.w.turn = [work('task-aaaaaa01'), work('task-aaaaaa02', '2026-12-21T12:00')]
  assert.equal(await away.at('09:30'), 0)
  // An approval too: it is with who stands in for them.
  away.w.turn = [...away.w.turn, approval('approval-aaaa03')]
  assert.equal(await away.at('09:35'), 0)
  away.w.notices = [notice('n-back', 'company_restored')]
  await away.at('11:00')
  assert.deepEqual(away.w.shown.map(s => s.title), ['company_restored の知らせ'])
  // Back at work: what still waits is told.
  away.w.absent = false
  await away.at('2026-12-22T09:00')
  assert.equal(away.w.shown.at(-1)!.title, '確かめてほしいことが 3 件あります')
})

test('the morning\'s summary is the gathering of what it counts; what it does not say waits for the next', async () => {
  const p = await opened()
  await p.at('16:00')
  p.w.turn = [work('task-aaaaaa01'), work('task-aaaaaa02', null, { state: 'todo' }), work('task-aaaaaa03')]
  await p.at('17:00')
  p.w.notices = [notice('n-morning', 'morning_summary'), notice('n-due', 'due_tomorrow', 'task-aaaaaa01')]
  await p.at('2026-12-22T11:30')
  assert.deepEqual(p.w.shown.map(s => s.title), ['morning_summary の知らせ'])
  await p.at('16:00')
  assert.equal(p.w.shown.at(-1)!.title, '確かめてほしいことが 2 件あります')
})

test('a nudge of the evening is told the next day though the server no longer calls it fresh; once its record is done, not', async () => {
  const p = await opened()
  p.w.turn = [work('task-aaaaaa01')]
  await p.at('16:00')
  const evening = notice('n-nudged', 'nudged', 'task-aaaaaa01')
  p.w.notices = [evening]
  assert.equal(await p.at('16:30'), 1)
  p.w.notices = [{ ...evening, desktop: undefined }]
  assert.equal(await p.at('2026-12-22T09:00'), 2)
  p.w.turn = []
  p.w.notices = [notice('n-old', 'nudged', 'task-aaaaaa01', { desktop: undefined })]
  assert.equal(await p.at('11:00'), 2)
})

test('a turn cut short does not say that someone asked is no longer asked', async () => {
  const p = await opened()
  p.w.more = 1
  p.w.notices = [notice('n-asked', 'asked', 'task-aaaaaa01')]
  assert.equal(await p.at('11:00'), 1)
  // Nor that what was told has left: seen again, it is no news.
  p.w.turn = [work('task-bbbbbb01', '2026-12-21T14:00')]
  assert.equal(await p.at('12:30'), 2)
  p.w.turn = []
  await p.at('12:35')
  p.w.turn = [work('task-bbbbbb01', '2026-12-21T14:00')]
  assert.equal(await p.at('12:40'), 2)
})

test('a set found moments after its request was told is that same news; found later, or with another request, it is its own', async () => {
  const found = async (at: string, itemIds: string[]) => {
    const p = await opened()
    p.w.sets = []
    p.w.turn = [approval('approval-aaaa01', true)]
    assert.equal(await p.at('09:30'), 1)
    p.w.sets = [{ key: 'set:run-1', recordId: 'visit-aaaaa1', itemIds, tellNow: true }]
    return await p.at(at)
  }
  assert.equal(await found('09:35', ['approval-aaaa01']), 1)
  assert.equal(await found('09:35', ['approval-zzzz09']), 2)
  assert.equal(await found('09:50', ['approval-aaaa01']), 2)
})

test('an approval told before the app was started again is news at once when it leaves and comes back, where the server says nothing of it', async () => {
  const p = await opened()
  p.w.turn = [approval('approval-aaaa01')]
  assert.equal(await p.at('09:30'), 1)
  await p.restart('09:40')
  p.w.turn = []
  await p.at('09:45')
  p.w.turn = [approval('approval-aaaa01')]
  assert.equal(await p.at('09:50'), 2)
})

test('however many sets wait, each is told once', async () => {
  const p = await opened()
  p.w.sets = Array.from({ length: 130 }, (_, i) => ({ key: `set:run-${i}`, recordId: `visit-aaaa${100 + i}`, itemIds: [`approval-aaaa${100 + i}`], tellNow: true }))
  for (const t of ['09:10', '09:15', '09:20', '11:00']) assert.equal(await p.at(t), 1)
})

test('only the kinds of the one list are told at once: a kind a later server brings waits', async () => {
  assert.deepEqual(Object.keys(AT_ONCE), ['company_restored', 'push_refused', 'run_question'])
  const p = await opened()
  p.w.notices = [notice('n-new', 'a_kind_from_a_later_server', 'task-aaaaaa01'), notice('n-proto', 'constructor', 'task-aaaaaa02')]
  assert.equal(await p.at('09:30'), 0)
  // One told at once is not in the gathering beside it.
  p.w.notices = [...p.w.notices, notice('n-restored', 'company_restored')]
  await p.at('11:00')
  assert.deepEqual(p.w.shown.map(s => s.title), ['company_restored の知らせ', '確かめてほしいことが 2 件あります'])
})

test('main.ts shows a Mac notification only at these places: another one goes through the gathering', () => {
  const main = fs.readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  // 気づき, the watcher's and the reminders' (`notifyAndOpen`), とまり, the chat's own, the browser window's.
  assert.equal(main.match(/\bdesktopShell\.notify\b/g)?.length, 5)
  assert.equal(main.match(/\bnew Notification\b/g), null)
  // The watcher (sets ready to press too), the reminders' look.
  assert.deepEqual([...main.matchAll(/^.*\bnotifyAndOpen\b.*$/gm)].map(m => m[0].trim().slice(0, 34)), [
    'const notifyAndOpen = (title: stri', 'desktopNotify: notifyAndOpen,', 'tell: (companyId, reminder, words)',
  ])
})
