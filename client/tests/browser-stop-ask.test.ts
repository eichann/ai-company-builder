/**
 * The stopped card asks one thing (agent-browser.md "The stopped card asks one thing"; owner 2026-11-27: the operator's
 * question 「同名のタグが既にある。既存のタグを使ってよいか？」 was thrown away by the app, the reason was said three times and
 * there was no button to answer — 「最悪の UX」). Against fakes of the server's routes, the operator and the window; a
 * fictional site only.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - the operator's question of a `need-person` stop reaches the person's card as its `next` (preview and work), cleaned
 *   to one line within 300; an operator that put it in its stop `reason` is still heard;
 * - it never reaches the consultation AI's words (they only say the card asks) nor the server's run log;
 * - `need-login` asks for the window; every other stop, and a `need-person` the app turned into `refused`, asks nothing;
 * - the stop's reason is said once: no note repeating it, no 「機械で確かめた」 note on every card, no empty
 *   「読み取れませんでした」 summary on a stop (so nothing to frame as 「サイトから読み取った情報」);
 * - the renderer takes a `next` only in its exact shape;
 * - the buttons' words: going on names the question, stopping is fixed words.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import { wireBrowserWork } from '../electron/features/browser/work'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { readBrowserPageSnapshot, type BrowserBrowseSurface, type BrowserPageSnapshot } from '../shared/browser-browse'
import {
  BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_WORDS as WW, parseWorkAnswer, workPreviewStoppedCard, workResultCard, workStopNext,
  type BrowserWorkHooks,
} from '../shared/browser-frame-writes'
import { workEndAfterRefusals } from '../shared/browser-work-outcome'
import { BROWSER_INSPECTION_CARD_WORDS, readBrowserCard, readBrowserInspectionView } from '../shared/browser-inspection'
import { readBrowserWriteView } from '../shared/browser-line-writes'
import { BROWSER_TRAIL_LIMITS, readBrowserStopNext, stopAnswerMessage } from '../shared/browser-operator-trail'

const HOST = 'shop.example.test'
const COMPANY = 'company-1'
const RUN = `bo_${'a'.repeat(32)}`
const FRAME_RUN = `bf_${'b'.repeat(32)}`
const TOKEN = 'f'.repeat(64)
const PLAN_HASH = `sha256:${'c'.repeat(64)}`
const QUESTION = '同じ名前のタグ「冬セミナー参加」がもうあります。そのタグを使ってよいですか？'
const REASON = '同名のタグが既にある。既存のタグを使ってよいか？'

const page = (): BrowserPageSnapshot => readBrowserPageSnapshot(JSON.stringify({
  address: `https://${HOST}/tags`, title: 'タグ', text: '冬セミナー参加', truncated: false,
  elements: [{ ref: 1, role: 'button', name: '作成', logLabel: '作成' }],
}), HOST)!

const step = (o: Record<string, unknown>) => JSON.stringify(o)

function workWorld(answers: string[], skill: string | null, signingIn?: boolean) {
  // A click while the work runs makes the page hold one write (its permit never answers, so it is not sent).
  let hooks: BrowserWorkHooks | null = null
  const surface: BrowserBrowseSurface = {
    async enter(_stopped, h) { hooks = h ?? null; return signingIn === undefined }, async leave() {}, async snapshot() { return page() },
    ...(signingIn !== undefined ? { signingIn: () => signingIn } : {}),
    async act(a) {
      if (a.do === 'click' && hooks) {
        await hooks.holdWrite({ method: 'POST', url: `https://${HOST}/tags`, contentType: 'application/json', body: { kind: 'text', text: '{"name":"x"}' }, send: async () => ({ kind: 'not-sent' }) as never })
      }
      return { outcome: 'ok' }
    },
    pageClean: () => true, closed: () => false,
  }
  const finished: string[] = []
  const writes: string[] = []
  let n = 0
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step() { return { ok: true, text: answers[n++] ?? '{"do":"stop","why":"blocked","unread":[]}' } },
  }
  const api = {
    async runStart() { return { kind: 'ok', value: { runId: RUN, leaseMs: 120_000 } } as BrowserLinesAnswer },
    async runContinue() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async runFinish(_c: string, _r: string, body: unknown) { finished.push(JSON.stringify(body)); return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async frameStart(_c: string, body: unknown) {
      const adhoc = 'plan' in (body as object)
      return {
        kind: 'ok', value: {
          runId: FRAME_RUN, state: 'waiting', endReason: null, host: HOST, source: adhoc ? 'adhoc' : 'skill', skill: adhoc ? null : 'coupons', planHash: PLAN_HASH,
          needsApproval: true, approval: null, createdAt: '', expiresAt: '', endedAt: null, frames: [{ frame: 1, method: 'POST', path: '/tags', fields: {}, max: 1, used: 0, left: 1 }],
          writes: [], approvalToken: TOKEN, afterRead: [], neverRead: [],
        },
      } as BrowserLinesAnswer
    },
    async frameApprove() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async framePermit() { writes.push('permit'); return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameConfirm() { writes.push('confirm'); return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameReport() { writes.push('report'); return { kind: 'ok', value: {} } as BrowserLinesAnswer },
    async frameEnd() { return { kind: 'ok', value: {} } as BrowserLinesAnswer },
  }
  const wiring = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false,
    window: () => surface, registered: () => true, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }),
    api: api as never, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}),
  })
  const cards: string[] = []
  const work = () => wiring.work({
    companyId: COMPANY, conversationId: 'conv-1', companyRoot: null, site: HOST, task: 'タグを作って', skill, items: [],
    signal: new AbortController().signal, onCard: id => cards.push(id),
  })
  return { wiring, cards, finished, writes, work }
}

const occurrences = (s: string, part: string) => s.split(part).length - 1

test('the incident: a preview that stops for a person\'s decision puts the operator\'s question first on the card; the AI hears only that the card asks', async () => {
  for (const skill of [null, 'coupons']) {
    const { wiring, cards, finished, work } = workWorld([step({ do: 'stop', why: 'need-person', unread: [], question: QUESTION, reason: REASON })], skill)
    const said = await work()
    assert.deepEqual(cards, [RUN])
    const view = wiring.previewCard('u-1', COMPANY, RUN)
    assert.deepEqual(view?.next, { kind: 'decide', question: QUESTION })
    // The renderer takes it as it is.
    assert.deepEqual(readBrowserInspectionView(JSON.parse(JSON.stringify(view)))?.next, { kind: 'decide', question: QUESTION })
    // Never the consultation AI's words, nor the server's run log; the AI is told the card asks and to wait.
    assert.equal(said.words.includes(QUESTION), false)
    assert.equal(said.words.includes('タグ'), false)
    assert.ok(said.words.includes(WW.askedFooter), said.words)
    assert.equal(finished.join('\n').includes('冬セミナー'), false)
    // The reason once: the headline holds it, no note repeats it, nothing read is framed.
    const card = view!.card
    assert.equal(occurrences(JSON.stringify(card), '本人に決めてほしいことがある'), 1)
    assert.deepEqual(card.notes, [])
    assert.deepEqual(card.sections, [])
    assert.equal(card.account, undefined)
  }
})

test('an operator that put its question in its stop reason (as every one did before) is still heard; a question beats the reason', async () => {
  const old = workWorld([step({ do: 'stop', why: 'need-person', unread: [], reason: REASON })], null)
  const said = await old.work()
  assert.deepEqual(old.wiring.previewCard('u-1', COMPANY, RUN)?.next, { kind: 'decide', question: REASON })
  assert.equal(said.words.includes(REASON), false)
  const both = workWorld([step({ do: 'stop', why: 'need-person', unread: [], question: QUESTION, reason: REASON })], null)
  await both.work()
  assert.deepEqual(both.wiring.previewCard('u-1', COMPANY, RUN)?.next, { kind: 'decide', question: QUESTION })
})

test('need-login asks for the window; any other stop asks nothing, its question dropped', async () => {
  const login = workWorld([step({ do: 'stop', why: 'need-login', unread: [], question: QUESTION })], null)
  const loginSaid = await login.work()
  // A preview wrote nothing: the card goes on after the login (design memo 「ログインで止まったら続きから」 12-23).
  assert.deepEqual(login.wiring.previewCard('u-1', COMPANY, RUN)?.next, { kind: 'login', resume: true })
  assert.equal(loginSaid.words.includes(WW.askedFooter), false)
  assert.equal(loginSaid.words.includes(WW.loginFooter), true)
  for (const why of ['blocked', 'not-found']) {
    const w = workWorld([step({ do: 'stop', why, unread: [], question: QUESTION, reason: REASON })], null)
    const said = await w.work()
    const view = w.wiring.previewCard('u-1', COMPANY, RUN)
    assert.ok(view)
    assert.equal(view.next, undefined, why)
    assert.equal(JSON.stringify(view).includes(QUESTION), false, why)
    assert.equal(said.words.includes(WW.askedFooter), false, why)
  }
  // The app's own ending (two answers out of form) asks nothing either.
  const bad = workWorld(['x', 'y'], null)
  await bad.work()
  assert.equal(bad.wiring.previewCard('u-1', COMPANY, RUN)?.next, undefined)
  // The operator's question after a refused write is still asked; no ［そのまま進める］, which would meet the same refusal.
  assert.deepEqual(workStopNext(workEndAfterRefusals({ kind: 'stopped', why: 'need-person' }, ['refused']), QUESTION, 1), { kind: 'question', question: QUESTION })
  assert.equal(workStopNext(workEndAfterRefusals({ kind: 'stopped', why: 'blocked' }, ['refused']), QUESTION, 1), null)
})

test('a window on a company account screen (「ログインの時に移る先」) never gets the AI: the card asks for the login; refused otherwise, it asks nothing', async () => {
  const on = workWorld([], null, true)
  await on.work()
  assert.deepEqual(on.wiring.previewCard('u-1', COMPANY, RUN)?.next, { kind: 'login', resume: true })
  // The run's own reason says so too: the server tells an absent member only of a run that needs a sign-in.
  assert.equal((JSON.parse(on.finished[0]) as { reason?: string }).reason, 'need-login')
  const off = workWorld([], null, false)
  await off.work()
  assert.equal((JSON.parse(off.finished[0]) as { reason?: string }).reason, 'refused')
  assert.equal(off.wiring.previewCard('u-1', COMPANY, RUN)?.next, undefined)
})

test('a write run that stops for a decision: the question first on its card, the reason once, nothing written said plainly; never the AI\'s words or the log', async () => {
  const PLAN = step({ do: 'plan', summary: 'タグを作ります', affects: '', values: [], writes: [{ method: 'POST', path: '/tags', max: 1 }], unread: [] })
  const { wiring, cards, finished, writes, work } = workWorld([PLAN, step({ do: 'stop', why: 'need-person', unread: [], question: QUESTION })], null)
  const said = work()
  for (let i = 0; i < 100 && cards.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(cards, [FRAME_RUN])
  await wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
  const words = (await said).words
  const got = wiring.card(COMPANY, FRAME_RUN)
  assert.ok(got?.ok)
  const view = got.view
  assert.deepEqual(view.next, { kind: 'decide', question: QUESTION })
  assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify(view)), readBrowserCard)?.next, { kind: 'decide', question: QUESTION })
  // The reason once (the card's headline is the result's: the card shows it once), and nothing was written.
  assert.equal(view.result?.headline, `${WW.stoppedBy['need-person']}${CW.stoppedNothingSent}`)
  assert.equal(view.card?.headline, view.result?.headline)
  assert.deepEqual(view.card?.notes, [])
  assert.deepEqual(view.card?.sections, [], 'no empty summary row on a stop')
  assert.equal(view.message, null)
  assert.ok(words.includes(WW.askedFooter))
  assert.equal(words.includes(QUESTION), false)
  assert.equal(finished.join('\n').includes('冬セミナー'), false)
  assert.deepEqual(writes, [], 'no write, report or confirm')
})

test('the question is one clean line within 300 (cut, never refused); anything but a string refuses the stop; the renderer takes only the exact shape', () => {
  const ctx = { snapshot: page(), items: 0, phase: 'preview' as const, adhoc: false, domain: HOST }
  const long = parseWorkAnswer(step({ do: 'stop', why: 'need-person', unread: [], question: `一行目\n二行目‮${'あ'.repeat(400)}` }), ctx)
  assert.ok('answer' in long && long.answer.do === 'stop')
  const q = long.answer.question
  assert.ok(q !== null && q.length === BROWSER_TRAIL_LIMITS.question && q.startsWith('一行目 二行目あ') && !/[\n‮]/.test(q), q ?? '')
  const none = parseWorkAnswer(step({ do: 'stop', why: 'need-person', unread: [], question: null }), ctx)
  assert.ok('answer' in none && none.answer.do === 'stop' && none.answer.question === null)
  for (const bad of [3, ['x'], { q: 'x' }]) assert.deepEqual(parseWorkAnswer(step({ do: 'stop', why: 'need-person', unread: [], question: bad }), ctx), { problem: 'stop' })
  assert.deepEqual(readBrowserStopNext({ kind: 'decide', question: QUESTION }), { kind: 'decide', question: QUESTION })
  for (const login of [{ kind: 'login' }, { kind: 'login', resume: true }, { kind: 'login', look: true }]) assert.deepEqual(readBrowserStopNext(login), login)
  for (const bad of [
    { kind: 'decide', question: 'a\nb' }, { kind: 'decide', question: 'x'.repeat(301) }, { kind: 'decide', question: 'a‮b' }, { kind: 'decide', question: '' },
    { kind: 'decide', question: QUESTION, send: 'x' }, { kind: 'login', host: 'x' }, { kind: 'login', resume: true, look: true }, { kind: 'run' }, 'decide', null,
  ]) assert.equal(readBrowserStopNext(bad), null, JSON.stringify(bad))
  // A bad `next` is left off; the card itself still shows.
  const card = workPreviewStoppedCard({ kind: 'stopped', why: 'need-person' })
  const v = readBrowserInspectionView({ card, readAt: '2026-11-27T00:00:00.000Z', siteLabel: HOST, next: { kind: 'decide', question: 'a\nb' } })
  assert.ok(v)
  assert.equal(v.next, undefined)
})

test('the result card: a stop says its reason once and whether anything was sent; the machine note is no longer a note on every card', () => {
  const base = { inDoubt: [], afterReads: [], checks: [], comparedName: null }
  const none = workResultCard({ ...base, end: { kind: 'stopped', why: 'need-person', nothingWritten: true }, summary: null, writes: [] })
  assert.equal(none.headline, `${WW.stoppedBy['need-person']}${CW.stoppedNothingSent}`)
  assert.deepEqual(none.sections, [])
  assert.deepEqual(none.notes, [])
  const some = workResultCard({ ...base, end: { kind: 'stopped', why: 'blocked' }, summary: null, writes: [{ line: 'POST /tags', outcome: 'not-sent', status: null }] })
  assert.equal(some.headline, `${WW.stoppedBy.blocked}${CW.stoppedSplit}`)
  assert.equal(some.sections[0].heading, CW.writes, 'what was and was not sent stays on the card')
  // A finished run keeps its summary (and says when it has no words).
  const done = workResultCard({ ...base, end: { kind: 'done' }, summary: '', writes: [] })
  assert.equal(done.sections.at(-1)?.heading, CW.summary)
  // The one explanation of the marks, folded on the card body.
  assert.match(BROWSER_INSPECTION_CARD_WORDS.checkedBy.note, /「機械で確かめた」/)
})

test('after the run held a write, the card shows the question without its answers (a new run would start the work over); the AI is not told the card asks', async () => {
  const PLAN = step({ do: 'plan', summary: 'タグを作ります', affects: '', values: [], writes: [{ method: 'POST', path: '/tags', max: 1 }], unread: [] })
  const { wiring, cards, work } = workWorld([PLAN, step({ do: 'click', ref: 1 }), step({ do: 'stop', why: 'need-person', unread: [], question: QUESTION })], null)
  const said = work()
  for (let i = 0; i < 100 && cards.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5))
  await wiring.approve(COMPANY, FRAME_RUN, PLAN_HASH)
  const words = (await said).words
  const got = wiring.card(COMPANY, FRAME_RUN)
  assert.ok(got?.ok)
  assert.ok((got.view.result?.notDone.length ?? 0) + (got.view.result?.unknown.length ?? 0) + (got.view.result?.done.length ?? 0) > 0, 'the run held a write')
  assert.deepEqual(got.view.next, { kind: 'question', question: QUESTION })
  assert.equal(got.view.result?.headline.includes(CW.stoppedNothingSent), false)
  assert.equal(words.includes(WW.askedFooter), false)
  assert.equal(words.includes(QUESTION), false)
  assert.deepEqual(workStopNext({ kind: 'stopped', why: 'need-person' }, QUESTION, 1), { kind: 'question', question: QUESTION })
  assert.deepEqual(readBrowserStopNext({ kind: 'question', question: QUESTION }), { kind: 'question', question: QUESTION })
})

test('the buttons\' words: fixed plain words only — no card number, no tool word, never the operator\'s question (the member\'s own bubble)', () => {
  const go = stopAnswerMessage('proceed')
  assert.equal(/bo_|bf_|decision/.test(go), false, go)
  assert.match(go, /［そのまま進める］を押しました/)
  assert.equal(go.includes(QUESTION), false)
  const stop = stopAnswerMessage('cancel')
  assert.equal(stop.includes(QUESTION), false)
  assert.match(stop, /やめます/)
})

test('a read run\'s login card is taken like a write run\'s: it waits, goes on once when the person is back, and only with a consultation', () => {
  const w = workWorld([], null)
  const of = { companyId: COMPANY, conversationId: 'conv-1', host: HOST }
  assert.equal(w.wiring.loginAsk(of, RUN, null), true)
  assert.deepEqual(w.wiring.waiting(COMPANY).map(c => [c.cardId, c.kind]), [[RUN, 'login']])
  assert.equal(w.wiring.decide(COMPANY, RUN, 'returned')?.ok, false, 'not before ［開いてログインする］')
  assert.deepEqual(w.wiring.decide(COMPANY, RUN, 'login'), { ok: true })
  assert.deepEqual(w.wiring.decide(COMPANY, RUN, 'returned'), { ok: true })
  assert.equal(w.wiring.decide(COMPANY, RUN, 'returned')?.ok, false, 'one continuation')
  assert.deepEqual(w.writes, [])
})
