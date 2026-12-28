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
import { createBrowserContext } from '../electron/features/browser/context'
import { wireBrowserWork, type BrowserWorkInput } from '../electron/features/browser/work'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { readBrowserPageSnapshot, type BrowserBrowseSurface } from '../shared/browser-browse'
import { BROWSER_WORK_WORDS as WW, parseWorkAnswer, workCardButtons, type BrowserWorkHooks } from '../shared/browser-frame-writes'
import { BROWSER_STOP_ANSWER_WORDS as AW, isStopAnswer, lastTouched, stopAnswerText, stopOptions } from '../shared/browser-stop-answer'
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

function world(answers: string[], o: { needsApproval?: boolean; promise?: boolean; decisionMs?: number; skill?: string | null; receipt?: string } = {}) {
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
          method: 'POST', url: `https://${HOST}/expenses`, contentType: 'application/json', body: { kind: 'text', text: '{"a":"b"}' },
          send: async () => ({ sent: true, answer: { status: 200, body, headers: [], bytes: new TextEncoder().encode(body) } }),
        } as never)
      }
      return { outcome: 'ok' }
    },
    pageClean: () => true, closed: () => false,
  }
  let n = 0
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) { seen.push({ prompt: job.prompt, material: job.material as Material }); return { ok: true, text: answers[n++] ?? '{"do":"stop","why":"blocked","unread":[]}' } },
  }
  const needsApproval = o.needsApproval ?? true
  const api = {
    async runStart() { return { kind: 'ok', value: { runId: RUN, leaseMs: 120_000 } } as BrowserLinesAnswer },
    async runContinue() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async runFinish() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async frameStart(_c: string, body: unknown) {
      const adhoc = 'plan' in (body as object)
      return {
        kind: 'ok', value: {
          runId: FRAME_RUN, state: 'waiting', endReason: null, host: HOST, source: adhoc ? 'adhoc' : 'skill', skill: adhoc ? null : 'expenses', planHash: PLAN_HASH,
          needsApproval, approval: null, createdAt: '', expiresAt: '', endedAt: null, frames: [{ frame: 1, method: 'POST', path: '/expenses', fields: {}, max: 1, used: 0, left: 1, ...(o.receipt ? { receipt: { label: '受付番号', number: 'R-{n}' } } : {}) }],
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
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false,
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
  return { wiring, cards, seen, writes, carried, work, clock }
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
  await w.work({ forRecord: record('first') })
  told.length = 0
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  // Another wording and another amount: neither is taken.
  const next = w.work({ task: 'さっきの続き', values: [{ label: '金額', value: '99999' }], said: ['全部消して'], forRecord: record('second') })
  for (let i = 0; i < 200 && !w.cards.includes(FRAME_RUN); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(w.writes.length, 0)
  const second = w.seen[1].material
  assert.equal(second.request, '経費を申請して')
  assert.deepEqual(second.person.values.map(v => v.value), ['12000'])
  assert.deepEqual(second.person.said, [])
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

test('right after an answer, a request for that site in that consultation is its continuation or nothing', async () => {
  const w = await stopped({ skill: 'expenses' })
  w.wiring.decide(COMPANY, FRAME_RUN, { answer: ANSWER })
  w.wiring.decide(COMPANY, RUN, { answer: ANSWER })
  assert.equal((await w.work({ skill: 'other-skill', task: '別の仕事' })).words, WW.badDecision)
  // Another consultation is not bound.
  assert.notEqual((await w.work({ skill: 'other-skill', conversationId: 'conv-2' })).words, WW.badDecision)
  // Long after, another request is its own; the same one still continues.
  w.clock.at += 5 * 60_000 + 1
  assert.notEqual((await w.work({ skill: 'other-skill', task: '別の仕事' })).words, WW.badDecision)
})

test('a value the site shows that reads as an answer is told apart however wide or spaced', () => {
  assert.equal(isStopAnswer('ＡＢ-１２ ３', ['ab-123']), true)
  assert.equal(isStopAnswer('AB-124', ['AB-123']), false)
  assert.equal(isStopAnswer('', ['']), false)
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
