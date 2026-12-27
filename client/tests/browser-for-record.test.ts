/**
 * Site work done for the record of a business step (electron/features/browser/for-record.ts): what goes to the server, and
 * what the person and the consultation AI are told of the record. Guards, each failing when removed:
 * - only the work that named a record names one to the server; a server that does not know it begins the work all the same, once;
 * - the result is told only of a marked run, after its end, and again until the server has heard that end; of a list only once
 *   it is through; never after another member signed in;
 * - nothing is said to have moved before the server said so.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserWorkTool } from '../electron/browser-request/inspect-tool'
import { createForRecord, TELLING_SHOWN_MS, type RunForRecord } from '../electron/features/browser/for-record'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import { createPendingEnds } from '../electron/features/browser/pending-ends'
import type { BrowserWorkInput } from '../electron/features/browser/work'
import { FOR_RECORD_WORDS as W } from '../shared/browser-for-record'
import { BROWSER_LIST_TOOL_WORDS } from '../shared/browser-list-card'
import { workOutcomeOf } from '../shared/browser-work-outcome'

const RECORD = 'entry-a1b2c3d4'
const OTHER = 'entry-a1b2c3d5'
const RUN = `bf_${'a'.repeat(32)}`
const TITLE = '架空商事の申し込み'
const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
const MOVED = ok({ move: { record: TITLE, action: '登録した', state: '登録ずみ', moved: true } })
/** Not sent, and sure of it: the plainest end there is. */
const ENDED = workOutcomeOf({ writes: [], ran: { kind: 'refused', why: 'not-found' }, inDoubt: false, leftUnrecorded: false, landed: false, reads: [], personButtons: [] })

function world(over: { starts?: BrowserLinesAnswer[]; results?: BrowserLinesAnswer[]; mark?: unknown; end?: false; notStarted?: true; onTold?: () => void } = {}) {
  let user = 'u-1'
  let clock = Date.now()
  const starts: Array<Record<string, unknown>> = []
  const told: unknown[] = []
  const lines: string[] = []
  const timers: Array<() => void> = []
  const pendingEnds = createPendingEnds({ setTimer: fn => timers.push(fn), clearTimer: () => {} })
  const forRecord = createForRecord({
    pendingEnds, userId: () => user, now: () => clock,
    api: { stepResult: async (companyId, body) => { told.push({ companyId, ...body }); over.onTold?.(); return over.results?.shift() ?? MOVED } },
  })
  const start = async (body: object): Promise<BrowserLinesAnswer> => {
    starts.push(body as Record<string, unknown>)
    return over.starts?.shift() ?? ok({ runId: RUN, expiresAt: new Date(Date.now() + 60_000).toISOString(), frames: [{ max: 1 }], ...('forStep' in body ? { forStep: over.mark ?? { record: RECORD, title: TITLE } } : {}) })
  }
  let holds: RunForRecord | undefined
  const work = forRecord.work(async (input: BrowserWorkInput) => {
    holds = input.forRecord
    if (over.notStarted) return { words: 'no', notStarted: true as const }
    if (holds) {
      await holds.start({ skill: 'entry' }, start)
      lines.push(holds.line().line)
      if (over.end !== false) holds.ended(ENDED, { decided: null, approved: null })
      assert.deepEqual(told, [], 'nothing told before the run is over')
    }
    return { words: 'ended', onward: 'go on' }
  })
  const input = { companyId: 'co-1', conversationId: 'conv-1', skill: 'entry', site: 'a.example.test', values: [], task: 't' } as unknown as BrowserWorkInput
  return { forRecord, start, starts, told, lines, timers, pendingEnds, ask: (more: object = { record: RECORD }) => work({ ...input, ...more }), holds: () => holds, signIn: (id: string) => { user = id }, line: () => holds!.line().line, said: () => holds!.line(), pass: (ms: number) => { clock += ms } }
}

test('marked: the card says whose record, the end is told, and only the server\'s word makes it moved', async () => {
  const w = world()
  const got = await w.ask()
  assert.deepEqual(w.starts, [{ skill: 'entry', forStep: { record: RECORD } }])
  assert.deepEqual(w.lines, [`この作業は「${TITLE}」のためです。`])
  assert.deepEqual(w.told, [{ companyId: 'co-1', conversationId: 'conv-1', runId: RUN, result: { result: 'absent' } }])
  assert.equal(got.words, `ended\n${W.forAi({ is: 'moved', title: TITLE, action: '登録した' })}`)
  assert.ok(got.onward?.startsWith('go on\n'))
  assert.match(w.line(), /進みました（登録した）/)
  assert.ok(!got.words.includes(TITLE), 'the title is for the person\'s card')
})

test('work that names no record, or a test: nothing of a record goes along', async () => {
  for (const more of [{}, { record: null }, { record: RECORD, trial: true }]) {
    const w = world()
    assert.deepEqual(await w.ask(more), { words: 'ended', onward: 'go on' })
    assert.equal(w.holds(), undefined)
  }
})

test('a server that knows no mark: the same start once more without it; any other answer is never asked twice', async () => {
  const old = world({ starts: [{ kind: 'refused', code: 'BROWSER_FRAME_BAD_REQUEST' }] })
  const got = await old.ask()
  assert.deepEqual(old.starts, [{ skill: 'entry', forStep: { record: RECORD } }, { skill: 'entry' }])
  assert.deepEqual([old.lines, old.told], [[W.line({ is: 'unmarked' })], []])
  assert.ok(got.words.endsWith(W.forAi({ is: 'unmarked' })))
  for (const answer of [{ kind: 'refused', code: 'BROWSER_BUSY' }, { kind: 'no-answer' }] as BrowserLinesAnswer[]) {
    const w = world({ starts: [answer], end: false })
    await w.ask()
    assert.equal(w.starts.length, 1)
  }
})

test('not marked, or marked for another record: the person hears that it does not go on, and nothing is told', async () => {
  for (const mark of [null, {}, { record: OTHER, title: TITLE }]) {
    const w = world({ starts: [ok({ runId: RUN, expiresAt: '2099-01-01T00:00:00.000Z', frames: [], forStep: mark })] })
    await w.ask()
    assert.deepEqual([w.lines, w.told], [[W.line({ is: 'unmarked' })], []])
  }
  // No consultation it could belong to.
  const w = world()
  await w.ask({ record: RECORD, conversationId: null })
  assert.deepEqual(w.starts, [{ skill: 'entry' }])
})

test('the server has not heard the end yet, or did not answer: not known until it says so, told again by itself', async () => {
  for (const first of [ok({ move: null, notEnded: true }), { kind: 'no-answer' } as BrowserLinesAnswer]) {
    const w = world({ results: [first] })
    const got = await w.ask()
    assert.ok(got.words.endsWith(W.forAi({ is: 'untold', title: TITLE })), got.words)
    // The card reads on, but not for ever: then it says that it is not known.
    assert.deepEqual(w.said(), { line: W.line({ is: 'telling', title: TITLE }), checking: true })
    w.pass(TELLING_SHOWN_MS)
    assert.deepEqual(w.said(), { line: W.line({ is: 'untold', title: TITLE }) })
    assert.equal(w.pendingEnds.size(), 1)
    w.timers.pop()!()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(w.told.length, 2)
    assert.match(w.line(), /進みました/)
    assert.equal(w.pendingEnds.size(), 0)
  }
})

test('the card reads on from the end until the answer is there', async () => {
  let at: unknown
  const w: ReturnType<typeof world> = world({ onTold: () => { at = w.said() } })
  await w.ask()
  assert.deepEqual(at, { line: W.line({ is: 'telling', title: TITLE }), checking: true })
  assert.deepEqual(w.said(), { line: W.line({ is: 'moved', title: TITLE, action: '登録した' }) })
})

test('a list: a row whose start was refused or not answered leaves what was known; one that began unmarked says so', async () => {
  const w = world({ starts: [undefined as never, { kind: 'refused', code: 'BROWSER_BUSY' }, { kind: 'no-answer' }, ok({ runId: RUN, frames: [] })] })
  const line = () => w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('stopped'))?.line
  const row = (i: number) => w.forRecord.row(LIST, RECORD, i)!.start({ skill: 'entry' }, w.start)
  await row(0)
  for (const i of [1, 2]) { await row(i); assert.equal(line(), `この作業は「${TITLE}」のためです。`) }
  await row(3)
  assert.equal(line(), W.line({ is: 'unmarked' }))
})

test('a list that is through reads on until its end was answered, and a late answer says nothing of rows sent since', async () => {
  let at: unknown
  const w: ReturnType<typeof world> = world({ results: [{ kind: 'no-answer' }, ok({ move: null })], onTold: () => { at = of('finished') } })
  const of = (phase: 'finished' | 'stopped') => w.forRecord.lineOfList(LIST.cardId, RECORD, listRun(phase))
  await w.forRecord.row(LIST, RECORD, 0)!.start({ skill: 'entry' }, w.start)
  assert.equal(of('stopped')?.checking, undefined)
  assert.equal(of('finished')?.checking, true, 'between its last row and the telling')
  await w.forRecord.listEnded(LIST, { task: { conversationId: 'conv-1', record: RECORD }, run: listRun('finished') })
  assert.deepEqual(at, { line: W.line({ is: 'telling', title: TITLE }), checking: true })
  w.pass(TELLING_SHOWN_MS)
  assert.equal(of('finished')?.checking, undefined)
  await w.forRecord.row(LIST, RECORD, 1)!.start({ skill: 'entry' }, w.start)
  w.timers.pop()!()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(of('stopped')?.line, `この作業は「${TITLE}」のためです。`)
})

test('the server leaves the record, refuses, or could not move it: the person\'s turn, never said to have moved', async () => {
  for (const answer of [ok({ move: null }), { kind: 'refused', code: null }, ok({ move: { record: TITLE, action: '登録した', state: 'x', moved: false } })] as BrowserLinesAnswer[]) {
    const w = world({ results: [answer] })
    assert.ok((await w.ask()).words.endsWith(W.forAi({ is: 'stays', title: TITLE })))
  }
  const odd = world({ results: [ok({ move: { action: 3, moved: true } })] })
  assert.ok((await odd.ask()).words.endsWith(W.forAi({ is: 'untold', title: TITLE })), 'an answer that cannot be read is none')
})

test('work that never began, or broke before its end, tells no result', async () => {
  const w = world({ notStarted: true })
  assert.deepEqual(await w.ask(), { words: 'no', notStarted: true })
  const broken = world({ end: false })
  assert.ok((await broken.ask()).words.endsWith(W.forAi({ is: 'stays', title: TITLE })))
  assert.deepEqual([...w.told, ...broken.told], [])
})

const LIST = { userId: 'u-1', companyId: 'co-1', cardId: `bq_${'c'.repeat(32)}` } as Parameters<ReturnType<typeof world>['forRecord']['row']>[0]
const listRun = (phase: 'finished' | 'stopped', ended = false) => ({
  phase, ended, stop: null, edits: { cells: {}, go: {} }, person: undefined,
  table: { columns: ['品名'], rows: [['机'], ['棚']] }, states: { 0: { state: 'done' }, 1: { state: 'done' } },
}) as unknown as Parameters<ReturnType<typeof world>['forRecord']['listEnded']>[1]['run']

test('a list: every row names the record and its list, the whole is told once it is through and by nobody else', async () => {
  const w = world()
  assert.equal(w.forRecord.row(LIST, undefined, 0), undefined)
  assert.equal(w.forRecord.lineOfList(LIST.cardId, undefined, listRun('stopped')), undefined)
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('stopped'))?.line, W.listAgain)
  const task = { conversationId: 'conv-1', record: RECORD }
  await w.forRecord.listEnded(LIST, { task, run: listRun('finished') })
  assert.deepEqual(w.told, [], 'no run of this app run to tell it of')
  for (const row of [0, 1]) {
    const r = w.forRecord.row(LIST, RECORD, row)!
    await r.start({ skill: 'entry' }, w.start)
    r.ended(ENDED, { decided: null, approved: null })
  }
  assert.deepEqual(w.starts.map(s => s.forStep), [0, 1].map(row => ({ record: RECORD, list: { id: LIST.cardId, row } })))
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('stopped'))?.line, `この作業は「${TITLE}」のためです。`)
  await w.forRecord.listEnded(LIST, { task, run: listRun('stopped') })
  await w.forRecord.listEnded(LIST, { task, run: listRun('finished', true) })
  // Another list took its rows over: it has no result to wait for, and says so.
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('finished', true))?.line, W.listTakenOver)
  w.signIn('u-2')
  await w.forRecord.listEnded(LIST, { task, run: listRun('finished') })
  assert.deepEqual(w.told, [])
  w.signIn('u-1')
  await w.forRecord.listEnded(LIST, { task, run: listRun('finished') })
  await w.forRecord.listEnded(LIST, { task, run: listRun('finished') })
  assert.equal(w.told.length, 1, 'moved: not told again')
  assert.deepEqual((w.told[0] as { result: { result: string } }).result.result, 'done')
  assert.match(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('stopped'))!.line, /進みました/)
  assert.match(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('finished', true))!.line, /進みました/, 'moved before it was taken over')
  w.forRecord.clear()
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('finished'))?.line, W.listOver, 'through before the app was closed')
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, listRun('stopped'))?.line, W.listAgain)
})

test('rows a list did not get to are never taken for a result the record goes on by, nor for rows to send', async () => {
  const w = world({ results: [ok({ move: null })] })
  await w.forRecord.row(LIST, RECORD, 0)!.start({ skill: 'entry' }, w.start)
  const run = { ...listRun('finished'), states: { 0: { state: 'done' } } } as ReturnType<typeof listRun>
  await w.forRecord.listEnded(LIST, { task: { conversationId: 'conv-1', record: RECORD }, run })
  const { result } = w.told[0] as { result: { result: string; counts: { not_yet: number } } }
  assert.notEqual(result.result, 'done')
  assert.equal(result.counts.not_yet, 1)
  assert.equal(w.starts.length, 1)
  assert.equal(w.forRecord.lineOfList(LIST.cardId, RECORD, run)?.line, W.line({ is: 'stays', title: TITLE }))
})

test('the tool takes a record only by its id; of work without a Skill the card says that the record does not go on', async () => {
  const asked: unknown[] = []
  const tool = () => createBrowserWorkTool(async i => { asked.push(i.record); return { words: 'ok' } }, ['a.example.test'])
  const ask = { site: 'a.example.test', task: 't', skill: 'entry' }
  await tool().execute({ ...ask, for_record: RECORD })
  await tool().execute(ask)
  assert.deepEqual(asked, [RECORD, null])
  for (const bad of [{ ...ask, for_record: 'x' }, { ...ask, for_record: 3 }]) await tool().execute(bad)
  assert.equal(asked.length, 2)
  const w = world()
  let line = ''
  await w.forRecord.work(async i => { line = i.forRecord!.line().line; i.forRecord!.ended(ENDED, { decided: null, approved: null }); return { words: 'x' } })({ companyId: 'co-1', conversationId: 'conv-1', skill: null, record: RECORD } as never)
  assert.deepEqual([line, w.told], [W.line({ is: 'unmarked' }), []])
})

test('the title shows as one short line, whatever characters it has', async () => {
  const w = world({ mark: { record: RECORD, title: `\u202e架空\n${'あ'.repeat(200)}` } })
  await w.ask()
  assert.ok(!/\p{C}/u.test(w.lines[0]) && w.lines[0].length < 110, w.lines[0])
})

test('neither the person nor the AI, who repeats it, is told of a "record": the piece of work is called by its title (owner, 2026-12-27)', () => {
  for (const [title, action] of [['新人研修 24人', '全員登録した'], ['架空商事の申し込み', '申請した']] as const) {
    const all = [{ is: 'unmarked' }, ...(['marked', 'telling', 'untold', 'stays'] as const).map(is => ({ is, title })), { is: 'moved', title, action }] as const
    for (const r of all) {
      assert.doesNotMatch(W.line(r), /記録/)
      assert.doesNotMatch(W.forAi(r), /記録/)
      if (r.is !== 'unmarked') assert.ok(W.line(r).includes(`「${title}」`))
    }
  }
  for (const words of [W.listAgain, W.listTakenOver, W.listOver, BROWSER_LIST_TOOL_WORDS.oneByOne]) assert.doesNotMatch(words, /記録/)
})
