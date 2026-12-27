/**
 * 「人に聞いて続ける」 from the app (shared/run-questions.ts, electron/features/run-questions/ipc.ts). Fictional data.
 *
 * Guards (each mutation-checked): only the main window presses, and only a well-formed press goes; after a press the
 * question is read again, also when no answer came; a question to act on is a counted row, one with a colleague is not.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRunQuestionsHttp, registerRunQuestionsIpc } from '../electron/features/run-questions/ipc'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import { othersToAsk, questionLine, questionsAway, questionsOf, questionsToAct, readQuestionPress, RUN_QUESTION_WORDS as W, type RunQuestionPress } from '../shared/run-questions'
import { DECIDE_NONE, decideLine, decideOpenOf, nextDecideState, withQuestionRows } from '../shared/decide-inbox'
import { askedQuestion, QUESTION, waitingQuestion } from './ui/fixtures/run-questions'

const ALL = { asked: [askedQuestion()], waiting: [waitingQuestion()] }
type Reply = { status: number; body: unknown } | 'none'

function world(post: Reply, lists: unknown[] = [ALL]) {
  const sent: Array<[string, unknown]> = []
  const pressed: string[] = []
  const { card, mine } = createRunQuestionsHttp({
    baseUrl: () => 'https://acb.example/', cookies: () => ['s=1'], pressed: c => pressed.push(c),
    fetch: (async (url: string, init: RequestInit) => {
      sent.push([`${init.method} ${new URL(url).pathname}`, init.body ? JSON.parse(init.body as string) : undefined])
      const r: Reply = init.method === 'GET' ? { status: 200, body: { data: lists.length > 1 ? lists.shift() : lists[0] } } : post
      if (r === 'none') throw new Error('offline')
      return new Response(JSON.stringify(r.body), { status: r.status })
    }) as typeof fetch,
  })
  return { card, mine, sent, pressed }
}

test('each press goes to its own address with what was on the card, and the question is read again', async () => {
  const cases: Array<[RunQuestionPress, string, unknown]> = [
    [{ kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION }, 'press', { to: { member: 'u-tanaka' }, question: QUESTION }],
    [{ kind: 'sendTo', member: 'u-suzuki', question: QUESTION }, 'ask-another', { to: { member: 'u-suzuki' }, question: QUESTION }],
    [{ kind: 'answerSelf', text: 'はい', heard: true }, 'answer-self', { text: 'はい', heard: true }],
    [{ kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION, reminders: true }, 'press', { to: { member: 'u-tanaka' }, question: QUESTION, reminders: true }],
    [{ kind: 'sendTo', member: 'u-suzuki', question: QUESTION, reminders: true }, 'ask-another', { to: { member: 'u-suzuki' }, question: QUESTION, reminders: true }],
    [{ kind: 'stopReminders' }, 'stop-reminders', {}],
    [{ kind: 'takeBack' }, 'take-back', {}],
    [{ kind: 'answer', text: 'はい' }, 'answer', { text: 'はい' }],
    [{ kind: 'handBack', why: 'not_mine' }, 'hand-back', { why: 'not_mine' }],
  ]
  for (const [press, path, body] of cases) {
    const w = world({ status: 200, body: { data: { used: false } } }, [{ asked: [], waiting: [] }])
    assert.deepEqual(await w.card('co-1', 'rq-1', press), { ok: true, now: null, used: false })
    assert.deepEqual(w.sent, [[`POST /api/companies/co-1/run-questions/rq-1/${path}`, body], ['GET /api/companies/co-1/run-questions', undefined]])
    assert.deepEqual(w.pressed, ['co-1'])
  }
})

test('refused: the server\'s words; no answer: what it is now, and that it is not known — never that it was sent', async () => {
  const send: RunQuestionPress = { kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION }
  const now = { side: 'waiting', q: waitingQuestion() }
  assert.deepEqual(await world({ status: 409, body: { error: 'もう終わっています', code: 'QUESTION_OVER' } }).card('co-1', 'rq-1', send), { ok: false, said: 'もう終わっています', now })
  assert.deepEqual(await world('none').card('co-1', 'rq-1', send), { ok: false, said: W.unsure, now })
  // A guard's own words are no words for a member.
  for (const [status, body] of [[401, { error: 'Unauthorized' }], [401, { error: 'Unauthorized', code: 'UNAUTHORIZED' }], [404, { error: 'Not found' }], [409, { error: 'x'.repeat(301), code: 'LONG' }]] as const) {
    assert.deepEqual(await world({ status, body }).card('co-1', 'rq-1', send), { ok: false, said: W.unsure, now }, JSON.stringify(body))
  }
  assert.deepEqual(await world('none', [null]).card('co-1', 'rq-1', send), { ok: false, said: W.failed })
  assert.deepEqual(await world('none').card('co-1', 'rq-other', { kind: 'read' }), { ok: true, now: null })
  assert.deepEqual(await world('none', [null]).card('co-1', 'rq-1', { kind: 'read' }), { ok: false, said: W.failed })
})

test('only the main window, and only a well-formed press', async () => {
  const handlers = new Map<string, (event: IpcInvokeEvent, ...args: unknown[]) => unknown>()
  const reached: unknown[] = []
  registerRunQuestionsIpc({ handle: (c: string, h: never) => { handlers.set(c, h) } } as unknown as IpcRegistrar, {
    card: async (...args) => { reached.push(args); return { ok: true, now: null } }, mine: async (...args) => { reached.push(args); return undefined }, fromMainWindow: event => event.sender.id === 1,
  })
  const call = (window: number, ...args: unknown[]) => handlers.get('runQuestions:card')!({ sender: { id: window } } as IpcInvokeEvent, ...args)
  for (const args of [['co-1', 'rq-1', { kind: 'takeBack' }]]) assert.deepEqual(await call(2, ...args), { ok: false, said: W.notHere })
  for (const args of [['co/1', 'rq-1', { kind: 'read' }], ['co-1', '../x', { kind: 'read' }], ['co-1', 'rq-1', { kind: 'approve' }]]) assert.deepEqual(await call(1, ...args), { ok: false, said: W.notHere })
  const mine = (window: number, id: unknown) => handlers.get('runQuestions:mine')!({ sender: { id: window } } as IpcInvokeEvent, id)
  assert.deepEqual([await mine(2, 'co-1'), await mine(1, 'co/1')], [null, null])
  assert.deepEqual(reached, [])
  assert.deepEqual(await call(1, 'co-1', 'rq-1', { kind: 'takeBack' }), { ok: true, now: null })
  for (const bad of [null, { kind: 'answer', text: ' ' }, { kind: 'answer', text: 'あ'.repeat(1001) }, { kind: 'answerSelf', text: 'x' }, { kind: 'handBack', why: 'later' }, { kind: 'sendTo', member: '', question: QUESTION }, { kind: 'sendTo', member: 'u-1' }, { kind: 'send', question: QUESTION }, { kind: 'send', to: null, question: '' }]) {
    assert.equal(readQuestionPress(bad), null, JSON.stringify(bad))
  }
})

test('the rows: to act on is a counted row with its next step, with a colleague is not; asked of the member whose work it is now, once', () => {
  const states = [waitingQuestion(), waitingQuestion({ id: 'rq-2', state: 'open', canSend: false }), waitingQuestion({ id: 'rq-3', state: 'unknown', canSend: false }), waitingQuestion({ id: 'rq-4', state: 'not_mine', canSend: false }),
    waitingQuestion({ id: 'rq-5', canSend: false }), waitingQuestion({ id: 'rq-6', canSend: false, to: null, toName: null }), waitingQuestion({ id: 'rq-7', state: 'open', canSend: false, question: null }), waitingQuestion({ id: 'rq-9', state: 'open' })]
  const data = { available: true, items: [], total: 0, coverage: [], checkedAt: '2026-12-26T02:00:00.000Z' }
  const read = (questions: unknown) => withQuestionRows(nextDecideState(DECIDE_NONE, { status: 200, json: { data: { ...data, questions } } }, data.checkedAt))
  const state = read({ asked: [askedQuestion()], waiting: states })
  assert.ok(state.status === 'ready')
  assert.deepEqual(new Map(state.answer.items.map(i => [i.key, decideLine(i)])), new Map([['question:rq-9', '答える'], ['question:rq-1', '確かめて聞く'], ['question:rq-3', '分からないとのこと'],
    ['question:rq-4', '担当ではないとのこと'], ['question:rq-5', '聞いて答えを入れる'], ['question:rq-6', '調べて答える'], ['question:rq-7', '取り下げる']]))
  assert.equal(state.answer.total, 7)
  assert.deepEqual(questionsAway(state.answer.questions).map(q => q.id), ['rq-2'])
  const open = (key: string) => decideOpenOf(state.answer.items.find(i => i.key === key)!)
  assert.deepEqual([open('question:rq-9'), open('question:rq-1')], [{ card: 'question', id: 'rq-9' }, { record: 'task-visit001' }])
  // An older server says nothing of questions; a malformed one is dropped, never drawn half.
  const old = read(undefined)
  assert.ok(old.status === 'ready' && old.answer.questions === undefined && old.answer.total === 0)
  assert.deepEqual(questionsOf({ asked: [{ ...askedQuestion(), question: 3 }], waiting: [{ ...waitingQuestion(), state: 'answered' }, { ...waitingQuestion(), to: { member: 'a', name: 'b' } }] }), { asked: [], waiting: [] })
  assert.equal(questionsToAct({ asked: [], waiting: [] }).length, 0)
  assert.equal(questionLine({ side: 'asked', q: askedQuestion() }), '答える')
})

test('the member\'s own questions, or that they were not read', async () => {
  assert.deepEqual(await world({ status: 200, body: {} }).mine('co-1'), ALL)
  assert.equal(await world({ status: 200, body: {} }, [null]).mine('co-1'), undefined)
})

test('its person may ask another only while it is with nobody ACB can take it to, from a server that does, and nobody twice', () => {
  const members = ['u-sato', 'u-tanaka', 'u-suzuki'].map(id => ({ id, name: id }))
  const ids = (over: Parameters<typeof waitingQuestion>[0]) => othersToAsk(waitingQuestion(over), members).map(m => m.id)
  for (const state of ['unknown', 'not_mine', 'proposed'] as const) assert.deepEqual(ids({ state, canSend: false }), ['u-suzuki'])
  for (const over of [{ canSend: true }, { state: 'open' as const, canSend: false }, { canSend: false, question: null }, { canSend: false, notTo: undefined }]) assert.deepEqual(ids(over), [])
  assert.deepEqual(questionsOf({ asked: [], waiting: [{ ...waitingQuestion(), notTo: 'u-sato' }] })?.waiting[0].notTo, undefined)
  // Only said when the server did: an older one's answer promises nothing.
  assert.deepEqual([true, 'yes', undefined].map(aiGoesOn => questionsOf({ asked: [], waiting: [{ ...waitingQuestion(), aiGoesOn }] })?.waiting[0].aiGoesOn), [true, undefined, undefined])
})

test('reminders: a state this app does not know is none, only a press that says so asks for them, and one nobody answered is a row to act on', () => {
  const read = (reminders: unknown) => questionsOf({ asked: [], waiting: [{ ...waitingQuestion({ state: 'open', canSend: false }), reminders }] })!
  assert.deepEqual(['on', 'later', undefined].map(r => read(r).waiting[0].reminders), ['on', undefined, undefined])
  const send = { kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION }
  assert.deepEqual([true, 'yes', undefined].map(reminders => readQuestionPress({ ...send, reminders })), [{ ...send, reminders: true }, send, send])
  assert.deepEqual([questionsToAct(read('on')).length, questionsAway(read('on')).length], [0, 1])
  const back = read('unanswered')
  assert.deepEqual([questionsToAct(back).map(questionLine), questionsAway(back).length], [['まだ返事がない'], 0])
})
