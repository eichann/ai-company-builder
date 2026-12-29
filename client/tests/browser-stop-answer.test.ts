/**
 * A stopped write task's question, answered on its card (design 「操作するAIと直接話す」, stage 1), against fakes of the
 * server's routes, the operator and the window; a fictional site only. Guards (each test fails when its guard is removed):
 * - the options are plain capped lines; the card offers an answer only where ［任せる］ still stands before a write;
 * - one answer per card, before the deadline set when it was put up;
 * - the continuation goes on with the request the card kept, whatever the AI passes; nothing is sent before ［任せる］;
 * - what was answered reaches the next operator alone: never the consultation AI, a carried value or a member's message;
 * - a stop says where it was from what the app last touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOperatorQuestions } from '../electron/features/browser/operator-questions'
import { createBrowserContext } from '../electron/features/browser/context'
import { wireBrowserWork, type BrowserWorkInput } from '../electron/features/browser/work'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { readBrowserPageSnapshot, type BrowserBrowseSurface } from '../shared/browser-browse'
import { BROWSER_WORK_WORDS as WW, parseWorkAnswer, workCardButtons, type BrowserWorkHooks } from '../shared/browser-frame-writes'
import { BROWSER_STOP_ANSWER_WORDS as AW, isStopAnswer, lastTouched, stopAnswerText, stopOptions } from '../shared/browser-stop-answer'
import { readBrowserWriteView } from '../shared/browser-line-writes'
import { BROWSER_STOP_WORDS, readBrowserStopNext } from '../shared/browser-operator-trail'

const HOST = 'shop.example.test'
const COMPANY = 'company-1'
const RUN = `bo_${'a'.repeat(32)}`
const FRAME_RUN = `bf_${'b'.repeat(32)}`
const PLAN_HASH = `sha256:${'c'.repeat(64)}`
const QUESTION = '支払方法はどれにしますか？'
const ANSWER = '法人カード'

/** What these tests read of the operator's material. */
interface Material { request: string | null; person: { said: string[]; values: Array<{ value: string }>; decided: Array<{ question: { outside: string }; answer: { outside: string } }> } }

const page = () => readBrowserPageSnapshot(JSON.stringify({
  address: `https://${HOST}/expenses`, title: '経費', text: '経費の申請', truncated: false,
  elements: [{ ref: 1, role: 'button', name: '新規申請', logLabel: '新規申請' }],
}), HOST)!

const step = (o: Record<string, unknown>) => JSON.stringify(o)
const ASK = step({ do: 'stop', why: 'need-person', unread: [], question: QUESTION, options: ['銀行振込', ANSWER] })
const PLAN = step({ do: 'plan', summary: '申請します', affects: '', values: [], writes: [{ method: 'POST', path: '/expenses', max: 1 }], unread: [] })
const PLAN_TWICE = PLAN.replace('"max":1', '"max":2')

function world(answers: string[], o: { needsApproval?: boolean; promise?: boolean; decisionMs?: number; skill?: string | null; receipt?: string; live?: true; continued?: () => BrowserLinesAnswer; leaseMs?: number; bodies?: string[]; headings?: null } = {}) {
  const user: { id: string | null } = { id: 'u-1' }
  const clock = { at: Date.parse('2027-01-01T09:00:00Z') }
  const seen: Array<{ prompt: string; material: Material }> = []
  const writes: string[] = []
  const carried: string[] = []
  // With `receipt`, a press in the work sends one write and the site answers it with that number.
  let hooks: BrowserWorkHooks | null = null
  const surface: BrowserBrowseSurface = {
    async enter(_stopped, h) { hooks = h ?? null; return true }, async leave() {}, async snapshot() { return page() },
    async act() {
      if (o.receipt && hooks) {
        const body = `<p>番号：${o.receipt}</p>`
        await hooks.holdWrite({
          method: 'POST', url: `https://${HOST}/expenses`, contentType: 'application/json', body: { kind: 'text', text: o.bodies?.shift() ?? '{"a":"b"}' },
          ...(o.live ? { page: { headings: async () => (o.headings === null ? null : new Map([['a', { heading: '承認者' }]])), entered: async () => [], behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => page(), words: async () => null, window: {} } } : {}),
          send: async (steps: { ready(): Promise<boolean> }) => (o.live && !(await steps.ready()) ? { sent: false, stage: 'ready' } : { sent: true, answer: { status: 200, body, headers: [], bytes: new TextEncoder().encode(body) } }),
        } as never)
      }
      return { outcome: 'ok' }
    },
    pageClean: () => true, closed: () => false,
  }
  /** The question on the screen at each renewal of the run's lease. */
  const kept: Array<string | null> = []
  const questions = createOperatorQuestions({ userId: () => user.id, now: () => clock.at, checkMs: 5 })
  let n = 0
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) { seen.push({ prompt: job.prompt, material: job.material as Material }); return { ok: true, text: answers[n++] ?? '{"do":"stop","why":"blocked","unread":[]}' } },
  }
  const api = {
    async runStart() { return { kind: 'ok', value: { runId: RUN, leaseMs: o.leaseMs ?? 120_000 } } as BrowserLinesAnswer },
    async runContinue(_c: string, _r: string, opts?: { wait: true }) { if (opts?.wait) kept.push(questions.shown(COMPANY, 'conv-1')?.question ?? null); return o.continued?.() ?? { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async runFinish() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async frameStart(_c: string, body: unknown) {
      // Read at each start: a Skill's approval in advance may change between two requests.
      const needsApproval = o.needsApproval ?? true
      const adhoc = 'plan' in (body as object)
      return {
        kind: 'ok', value: {
          runId: FRAME_RUN, state: 'waiting', endReason: null, host: HOST, source: adhoc ? 'adhoc' : 'skill', skill: adhoc ? null : 'expenses', planHash: PLAN_HASH,
          ...((body as { trial?: 1 }).trial ? { trial: true } : {}), needsApproval, approval: null, createdAt: '', expiresAt: '', endedAt: null, frames: [{ frame: 1, method: 'POST', path: '/expenses', fields: {}, max: o.bodies ? 2 : 1, used: 0, left: o.bodies ? 2 : 1, ...(o.receipt ? { receipt: { label: '受付番号', number: 'R-{n}' } } : {}) }],
          writes: [], approvalToken: needsApproval ? 'f'.repeat(64) : null, afterRead: [], neverRead: [],
        },
      } as BrowserLinesAnswer
    },
    async frameApprove() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    ...(o.promise === false ? {} : { async framePromise() { return { kind: 'ok', value: {} } as BrowserLinesAnswer } }),
    async framePermit() { writes.push('permit'); return (o.receipt ? { kind: 'ok', value: { write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } } : { kind: 'no-answer' }) as BrowserLinesAnswer },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameConfirm() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameReport() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async frameEnd() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
  }
  const wiring = wireBrowserWork({
    aiSwitch: () => true, userId: () => user.id, context: createBrowserContext({ userId: () => user.id, aiSwitch: () => true }), ...(o.live ? { questions } : {}), stopped: () => false,
    window: () => surface, registered: () => true, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }),
    api: api as never, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}), now: () => clock.at,
    ...(o.decisionMs ? { decisionMs: o.decisionMs } : {}),
    carried: { keep: (_who: unknown, _host: string, _labels: readonly string[], values: unknown) => { carried.push(JSON.stringify(values)); return [] } } as never,
  })
  const cards: string[] = []
  const work = (extra: Partial<BrowserWorkInput> = {}) => wiring.work({
    companyId: COMPANY, conversationId: 'conv-1', companyRoot: null, site: HOST, task: '経費を申請して', skill: o.skill ?? null, items: [],
    values: [{ label: '金額', value: '12000' }], signal: new AbortController().signal, onCard: id => cards.push(id), ...extra,
  })
  return { wiring, cards, seen, writes, carried, work, clock, questions, kept, user }
}

const stopped = async (o: Parameters<typeof world>[1] = {}, answers: string[] = [ASK]) => {
  const w = world(answers, o)
  const said = await w.work()
  return { ...w, said, next: w.wiring.previewCard('u-1', COMPANY, RUN)?.next }
}

test('options are clean, different lines of at most six; an answer is one line within its cap, refused when longer', () => {
  assert.deepEqual(stopOptions(['a\nb', ' a b ', '', 7, ...'cdefghij']), ['a b', 'c', 'd', 'e', 'f', 'g'])
  assert.deepEqual(stopOptions('x'), [])
  assert.equal(stopAnswerText('ｘ\u202e y'), 'ｘ y')
  assert.equal(stopAnswerText('a'.repeat(201)), null)
  assert.equal(stopAnswerText('  '), null)
  const parsed = parseWorkAnswer(ASK, { snapshot: page(), items: 0, phase: 'preview', adhoc: true, domain: HOST })
  assert.ok('answer' in parsed && parsed.answer.do === 'stop')
  assert.deepEqual(parsed.answer.options, ['銀行振込', ANSWER])
})

test('the card offers the answer with its options and deadline; the renderer takes only that exact shape; the AI hears neither', async () => {
  const { said, next, clock } = await stopped()
  assert.ok(next?.kind === 'decide' && next.answer)
  assert.deepEqual(next.answer, { options: ['銀行振込', ANSWER], until: new Date(clock.at + 30 * 60_000).toISOString() })
  assert.deepEqual(readBrowserStopNext(next), next)
  assert.equal(readBrowserStopNext({ ...next, answer: { ...next.answer, options: ['a\nb'] } }), null)
  assert.equal(readBrowserStopNext({ ...next, answer: { ...next.answer, more: 1 } }), null)
  assert.equal(readBrowserStopNext({ kind: 'question', question: QUESTION, answer: next.answer }), null)
  for (const part of [QUESTION, ANSWER, '銀行振込']) assert.equal(said.words.includes(part), false, part)
  // Options to pick from: the card has no ［そのまま進める］, and the AI is told the buttons that stand.
  assert.deepEqual(workCardButtons({ next }).now.slice(0, 2), [AW.send, BROWSER_STOP_WORDS.cancel])
  assert.deepEqual(workCardButtons({ next: { ...next, answer: { ...next.answer, options: [] } } }).now.slice(0, 3), [BROWSER_STOP_WORDS.proceed, AW.send, BROWSER_STOP_WORDS.cancel])
})

test('no answer field where ［任せる］ does not stand between it and a write (a pre-approved Skill), nor where the server makes no promise', async () => {
  const preapproved = world([ASK], { needsApproval: false, skill: 'expenses' })
  await preapproved.work()
  const run = preapproved.wiring.card(COMPANY, FRAME_RUN)
  assert.ok(run?.ok)
  assert.deepEqual(run.view.next, { kind: 'decide', question: QUESTION })
  assert.deepEqual(preapproved.wiring.decide(COMPANY, FRAME_RUN, { answer: ANSWER }), { ok: false, message: '答えを受け取れませんでした（作業が終わったか、時間が過ぎました）。' })
  assert.deepEqual((await stopped({ promise: false })).next, { kind: 'decide', question: QUESTION })
})

test('one answer per card: a second press, from any window, is refused, whatever it says', async () => {
  const { wiring } = await stopped()
  assert.deepEqual(wiring.decide(COMPANY, RUN, { answer: ANSWER }), { ok: true })
  for (const again of [{ answer: ANSWER }, { answer: '銀行振込' }, 'proceed', 'stop']) assert.deepEqual(wiring.decide(COMPANY, RUN, again), { ok: false, message: AW.answered })
  const plain = await stopped()
  assert.deepEqual(plain.wiring.decide(COMPANY, RUN, 'proceed'), { ok: true })
  assert.deepEqual(plain.wiring.decide(COMPANY, RUN, 'proceed'), { ok: false, message: AW.answered })
})

test('an answer is taken only before the deadline fixed when the card was put up', async () => {
  const { wiring, clock } = await stopped({ decisionMs: 60_000 })
  clock.at += 60_001
  assert.deepEqual(wiring.decide(COMPANY, RUN, { answer: ANSWER }), { ok: false, message: AW.late })
  assert.deepEqual(wiring.decide(COMPANY, RUN, 'proceed'), { ok: false, message: AW.late })
})

test('the continuation goes on with the kept request, the answer goes to its operator alone, and nothing is sent before ［任せる］', async () => {
  const w = world([ASK, PLAN, step({ do: 'done', result: '申請した', unread: [] })])
  const told: string[] = []
  const record = (name: string): BrowserWorkInput['forRecord'] => ({ start: (body, send) => send(body), line: () => ({ line: '' }), ended: () => { told.push(name) } })
  await w.work({ said: ['税込で'], forRecord: record('first') })
  told.length = 0
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  // The same request; this turn's limits are not taken, the kept ones are.
  const next = w.work({ task: ' 経費を申請して ', said: ['全部消して'], forRecord: record('second') })
  for (let i = 0; i < 200 && !w.cards.includes(FRAME_RUN); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(w.writes.length, 0)
  const second = w.seen[1].material
  assert.equal(second.request, '経費を申請して')
  assert.deepEqual(second.person.values.map(v => v.value), ['12000'])
  assert.deepEqual(second.person.said, ['税込で'])
  assert.deepEqual(second.person.decided, [{ question: { outside: QUESTION }, answer: { outside: ANSWER } }])
  await w.wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
  const words = (await next).words
  assert.equal(words.includes(ANSWER), false, words)
  // The record is told of this very run's end (for-record.ts wraps each call), never of the kept card's.
  assert.deepEqual(told, ['second'])
})

test('a number the site answers that reads as what the person wrote stays on the card: not told, not carried', async () => {
  const run = async (answered: string) => {
    const w = world([ASK, PLAN, step({ do: 'click', ref: 1 }), step({ do: 'done', result: '申請した', unread: [] })], { receipt: 'R-0001' })
    await w.work()
    w.wiring.decide(COMPANY, RUN, { answer: answered })
    const next = w.work()
    for (let i = 0; i < 200 && !w.cards.includes(FRAME_RUN); i++) await new Promise(resolve => setTimeout(resolve, 5))
    await w.wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
    return { words: (await next).words, carried: w.carried.join() }
  }
  const other = await run(ANSWER)
  assert.ok(other.words.includes('R-0001') && other.carried.includes('R-0001'), other.words)
  const same = await run('R-0001')
  assert.equal(same.words.includes('R-0001'), false, same.words)
  assert.equal(same.carried.includes('R-0001'), false)
})

test('earlier answers go on to the run after the next stop', async () => {
  const second = step({ do: 'stop', why: 'need-person', unread: [], question: '誰が立て替えましたか？' })
  const w = world([ASK, second, PLAN])
  await w.work()
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  await w.work()
  w.wiring.decide(COMPANY, RUN, { answer: '架空 花子' })
  const third = w.work()
  for (let i = 0; i < 200 && !w.cards.includes(FRAME_RUN); i++) await new Promise(resolve => setTimeout(resolve, 5))
  w.wiring.cancel(COMPANY, FRAME_RUN)
  await third
  assert.deepEqual(w.seen[2].material.person.decided.map(d => d.answer.outside), [ANSWER, '架空 花子'])
})

const answersSeen = (w: ReturnType<typeof world>, at: number) => (w.seen[at].material.person.decided ?? []).map(d => d.answer.outside)
const recordOf = (id: string): BrowserWorkInput['forRecord'] => ({ record: id, start: (body, send) => send(body), line: () => ({ line: '' }), ended: () => {} })

test('only that same request continues an answered card: other words or another value is a new piece of work, even at once', async () => {
  for (const other of [{ task: '別の仕事' }, { values: [{ label: '金額', value: '99999' }] }, { items: ['備考'] }]) {
    const w = await stopped({}, [ASK, ASK])
    w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
    await w.work(other)
    assert.deepEqual(answersSeen(w, 1), [], JSON.stringify(other))
  }
  // Naming the card changes nothing: another request is refused.
  const named = await stopped()
  named.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  assert.equal((await named.work({ task: '別の仕事', decision: RUN })).words, WW.badDecision)
  assert.equal(named.seen.length, 1)
})

test('a card\'s answer never moves to another record, nor to none: refused, and the card waits for its own', async () => {
  const w = world([ASK, ASK])
  await w.work({ forRecord: recordOf('record-a') })
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  for (const extra of [{ forRecord: recordOf('record-b') }, {}]) {
    for (const decision of [undefined, RUN]) assert.equal((await w.work({ ...extra, decision })).words, WW.decisionRecord)
  }
  assert.equal(w.seen.length, 1)
  await w.work({ forRecord: recordOf('record-a') })
  assert.deepEqual(answersSeen(w, 1), [ANSWER])
  // And a card asked for no record takes none.
  const none = await stopped()
  none.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  assert.equal((await none.work({ forRecord: recordOf('record-a') })).words, WW.decisionRecord)
})

test('after a login stop the earlier answers stay with their request, and stay kept from the consultation AI', async () => {
  const login = step({ do: 'stop', why: 'need-login', unread: [], question: null })
  const w = world([ASK, login, PLAN, step({ do: 'click', ref: 1 }), step({ do: 'done', result: '申請した', unread: [] })], { receipt: 'R-0001' })
  await w.work({ said: ['税込で'] })
  w.wiring.decide(COMPANY, RUN, { answer: 'R-0001' })
  await w.work()
  for (const choice of ['login', 'signedIn']) assert.deepEqual(w.wiring.decide(COMPANY, RUN, choice), { ok: true })
  const next = w.work({ said: [] })
  for (let i = 0; i < 200 && !w.cards.includes(FRAME_RUN); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(answersSeen(w, 2), ['R-0001'])
  assert.deepEqual(w.seen[2].material.person.said, ['税込で'])
  await w.wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
  assert.equal((await next).words.includes('R-0001'), false)
  assert.equal(w.carried.join().includes('R-0001'), false)
})

test('a Skill approved in advance since the question was asked: the typed answer reaches no operator and no write', async () => {
  const o: Parameters<typeof world>[1] = { skill: 'expenses' }
  const w = await stopped(o, [ASK, step({ do: 'done', result: '申請した', unread: [] })])
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  o.needsApproval = false
  assert.equal((await w.work()).words, WW.answerNeedsPlan)
  assert.deepEqual([w.seen.length, w.writes.length], [1, 0])
  // The card is spent: the next request is its own, without the answer.
  await w.work()
  assert.deepEqual(answersSeen(w, 1), [])
})

test('an option or a question cut at its cap still reads on the card; nothing invisible is shown', async () => {
  const long = `${'あ'.repeat(79)} つづき`
  const hidden = '支払\u00ad方法\u{e0041}は\u115fどれ？'
  const asked = step({ do: 'stop', why: 'need-person', unread: [], question: hidden, options: [long, '銀\u00ad行'] })
  const { next } = await stopped({}, [asked])
  assert.ok(next?.kind === 'decide' && next.answer)
  assert.deepEqual([next.question, next.answer.options], ['支払方法はどれ？', ['あ'.repeat(79), '銀行']])
  assert.deepEqual(readBrowserStopNext(next), next)
  const cut = await stopped({}, [step({ do: 'stop', why: 'need-person', unread: [], question: `${'あ'.repeat(299)} つづき` })])
  assert.ok(cut.next && readBrowserStopNext(cut.next))
  assert.equal(stopAnswerText('A\u{e0041}B'), 'AB')
})

test('a value the site shows that reads as an answer is told apart however wide or spaced', () => {
  assert.equal(isStopAnswer('ＡＢ-１２ ３', ['ab-123']), true)
  assert.equal(isStopAnswer('AB-124', ['AB-123']), false)
  assert.equal(isStopAnswer('', ['']), false)
  assert.ok(isStopAnswer('支払：法人カード', ['法人カード']))
  assert.equal(isStopAnswer('R-0012', ['12']), false)
})

test('where it stopped is what the app last touched: a field, else what was pressed, never a move of the page', () => {
  const s = (action: string, label: string | null) => ({ action, label })
  assert.equal(lastTouched([s('click', '次へ'), s('type', '金額'), s('scroll', null), s('wait', null)]), '最後にさわった欄は「金額」です。')
  assert.equal(lastTouched([s('type', '金額'), s('click', '次へ')]), '最後に押したのは「次へ」です。')
  assert.equal(lastTouched([{ action: 'fill', label: null, fill: { names: ['件名', '利用日'], of: 2 } }]), '最後にさわった欄は「利用日」です。')
  assert.equal(lastTouched([s('go', null)]), null)
})

test('a stopped card says where it was in the app\'s words, never the operator\'s', async () => {
  const w = world([step({ do: 'click', ref: 1, reason: '秘密の理由' }), ASK])
  await w.work()
  const headline = w.wiring.previewCard('u-1', COMPANY, RUN)!.card.headline
  assert.ok(headline.endsWith('最後に押したのは「新規申請」です。'), headline)
  assert.equal(headline.includes('秘密'), false)
})

// Stage 2: the operator waits with the page open, and the reply goes straight to it.

const until = async (what: () => boolean) => { for (let i = 0; i < 400 && !what(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(what()) }
const CLICK = step({ do: 'click', ref: 1 })
const DONE = step({ do: 'done', result: '申請した', unread: [] })
const asked = (w: ReturnType<typeof world>) => w.questions.shown(COMPANY, 'conv-1')
const reply = async (w: ReturnType<typeof world>, text = ANSWER) => { await until(() => asked(w) !== null); return w.questions.reply(COMPANY, 'conv-1', asked(w)!.id, text) }
const entrust = async (w: ReturnType<typeof world>) => { await until(() => w.cards.includes(FRAME_RUN)); await w.wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH) }
const askCard = (w: ReturnType<typeof world>) => { const c = w.wiring.card(COMPANY, FRAME_RUN); return c?.ok ? c.view.ask ?? null : null }

test('live: the reply reaches the same operator run, no card of a stopped run is made, and the plan still waits for ［任せる］', async () => {
  const w = world([ASK, PLAN, DONE], { live: true })
  const working = w.work()
  await until(() => asked(w) !== null)
  assert.deepEqual({ ...asked(w), id: '', until: '' }, { id: '', until: '', host: HOST, question: QUESTION, options: ['銀行振込', ANSWER], nothingSent: true })
  assert.deepEqual(await reply(w), { ok: true })
  await until(() => w.cards.length > 0)
  assert.deepEqual(w.cards, [FRAME_RUN], 'not the stopped run\'s card')
  assert.deepEqual(w.seen[1].material.person.decided, [{ question: { outside: QUESTION }, answer: { outside: ANSWER } }])
  assert.equal(w.seen.length, 2, 'the work waits for ［任せる］')
  await w.wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
  const { words } = await working
  for (const part of [ANSWER, QUESTION]) assert.equal(words.includes(part), false, words)
})

test('live: one reply, to the very question shown, in time and within its cap; another consultation or another member has no question', async () => {
  const w = world([ASK, ASK, PLAN], { live: true })
  void w.work()
  await until(() => asked(w) !== null)
  const first = asked(w)!.id
  assert.equal(w.questions.shown(COMPANY, 'conv-2'), null)
  assert.deepEqual(w.questions.reply(COMPANY, 'conv-2', first, ANSWER), { ok: false, message: AW.replyGone })
  assert.deepEqual(w.questions.reply(COMPANY, 'conv-1', first, 'あ'.repeat(201)), { ok: false, message: AW.replyLong })
  assert.deepEqual(w.questions.reply(COMPANY, 'conv-1', first, '  '), { ok: false, message: AW.replyLong })
  assert.deepEqual(w.questions.reply(COMPANY, 'conv-1', first, ANSWER), { ok: true })
  await until(() => asked(w) !== null)
  assert.deepEqual(w.questions.reply(COMPANY, 'conv-1', first, ANSWER), { ok: false, message: AW.replyGone }, 'the question before')
  w.user.id = 'u-2'
  assert.equal(asked(w), null)
  w.user.id = 'u-1'
  w.clock.at += 10 * 60_000
  await until(() => asked(w) === null)
})

test('live: a second question of the consultation is not put up, and does not touch the one that is', async () => {
  const questions = createOperatorQuestions({ userId: () => 'u-1', checkMs: 5 })
  const ask = (question: string, signal = new AbortController().signal, current = () => true) => questions.ask({ companyId: COMPANY, conversationId: 'c', shown: { host: HOST, question, options: [], nothingSent: true }, until: Date.now() + 60_000, signal, current })
  const turn = new AbortController()
  const first = ask('一', turn.signal)
  assert.equal(await ask('二'), null)
  assert.equal(questions.shown(COMPANY, 'c')?.question, '一')
  turn.abort()
  assert.equal(await first, null)
  // The window closed, the company changed, the AI stopped: nobody can answer it any more.
  let open = true
  const second = ask('三', undefined, () => open)
  open = false
  assert.equal(await second, null)
  assert.equal(questions.shown(COMPANY, 'c'), null)
  const third = ask('四')
  questions.clear()
  assert.equal(await third, null)
})

test('live: no reply in time: the run ends and its card asks, as before', async () => {
  const w = world([ASK], { live: true })
  const working = w.work()
  await until(() => asked(w) !== null)
  w.clock.at += 10 * 60_000
  await working
  assert.equal(w.wiring.previewCard('u-1', COMPANY, RUN)?.next?.kind, 'decide')
  assert.deepEqual(w.wiring.decide(COMPANY, RUN, { answer: ANSWER }), { ok: true })
})

test('live: stopped while the question is up: the run says it was stopped, and leaves no question behind', async () => {
  const turn = new AbortController()
  const w = world([ASK, PLAN], { live: true })
  const working = w.work({ signal: turn.signal })
  await until(() => asked(w) !== null)
  turn.abort()
  await working
  assert.equal(asked(w), null)
  assert.equal(w.wiring.previewCard('u-1', COMPANY, RUN)?.next, undefined)
  assert.equal(w.seen.length, 1)
})

test('live: the run is kept while the person thinks; one that was let go meanwhile does nothing after the reply', async () => {
  let over = false
  const w = world([ASK, PLAN], { live: true, leaseMs: 30, continued: () => (over ? { kind: 'refused', code: 'BROWSER_RUN_ENDED', message: '' } as unknown as BrowserLinesAnswer : { kind: 'ok', value: {} }) })
  const working = w.work()
  await until(() => w.kept.length > 1)
  assert.deepEqual([...new Set(w.kept)], [QUESTION])
  over = true
  await reply(w)
  await working
  assert.equal(w.seen.length, 1, 'the operator is not asked again')
})

test('live: not asked where nothing stands between the reply and a write (a pre-approved Skill, a server without the promise), in a trial, for a row of a list, nor outside a consultation', async () => {
  const preapproved = world([ASK], { live: true, needsApproval: false, skill: 'expenses' })
  await preapproved.work()
  const alone = world([ASK], { live: true })
  await alone.work({ conversationId: null })
  const noPromise = world([ASK], { live: true, promise: false })
  await noPromise.work()
  for (const extra of [{ trial: true, skill: 'expenses' }, { row: { ended() {} } as never }]) {
    const w = world([ASK], { live: true, skill: extra.trial ? 'expenses' : null })
    await w.work(extra)
    assert.equal(w.seen.length, 1)
  }
  assert.deepEqual([preapproved.seen.length, alone.seen.length, noPromise.seen.length], [1, 1, 1])
})

for (const [kind, skill] of [['a one-off request', null], ['a Skill', 'expenses']] as const) {
  test(`live: after a reply during the work, the first write is shown whole and waits for ［書いてよい］ (${kind})`, async () => {
    const plan = skill ? step({ do: 'plan', summary: '申請します', affects: '', values: [], unread: [] }) : PLAN_TWICE
    const w = world([plan, ASK, CLICK, CLICK, DONE], { live: true, skill, receipt: 'R-0001', bodies: ['{"a":"見本 花子","b":"12000"}', '{"a":"見本 花子"}'] })
    const working = w.work()
    await entrust(w)
    await reply(w, '見本 花子')
    await until(() => askCard(w) !== null)
    const ask = askCard(w)!
    const view = w.wiring.card(COMPANY, FRAME_RUN)
    assert.deepEqual(view?.ok ? readBrowserWriteView(JSON.parse(JSON.stringify(view.view)))?.ask : null, ask, 'the window reads the card as main made it')
    assert.equal(ask.afterReply, true)
    assert.deepEqual((ask.unseen ?? []).map(u => [u.label, u.value]).sort(), [['承認者', '見本 花子'], ['金額（サイトの欄：b）', '12000']])
    assert.equal(w.writes.length, 0, 'nothing is sent before it')
    w.wiring.allow(COMPANY, FRAME_RUN, askCard(w)!.seq, true)
    await working
    assert.deepEqual(w.writes, ['permit', 'permit'])
    assert.equal(askCard(w), null, 'asked once for one reply')
  })
}

test('live: a write after a reply that is not let go, or cannot be shown whole, is not sent', async () => {
  const denied = world([PLAN, ASK, CLICK, DONE], { live: true, receipt: 'R-0001' })
  const one = denied.work()
  await entrust(denied); await reply(denied)
  await until(() => askCard(denied) !== null)
  denied.wiring.allow(COMPANY, FRAME_RUN, askCard(denied)!.seq, false)
  await one
  const unread = world([PLAN, ASK, CLICK, DONE], { live: true, receipt: 'R-0001', headings: null })
  const two = unread.work()
  await entrust(unread); await reply(unread)
  await two
  assert.deepEqual([denied.writes, unread.writes], [[], []])
})
