/**
 * The run-event contract (shared/core/run-events.ts) is what the kit's demos and the real run engine (stream B) both
 * conform to. Its released copy (shared/types/run-events-contract.json) is written from the code and only grows
 * (shared/guardrails/run-events-contract.mjs compares it with the base commit's in CI).
 *
 *   ACB_UPDATE_RUN_EVENTS=1 npx tsx --test tests/run-events-contract.test.ts   # write the copy after a kind changed
 */
import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { RUN_EVENTS_VERSION, parseRunEvent, runEventKindsFor, runEventsContract, runEventsProblems, type RunEvent } from '../src/contract'
// @ts-expect-error -- a plain .mjs module (no types): the same check CI runs against the base commit
import { runEventsBreaks } from '../../shared/guardrails/run-events-contract.mjs'

const COPY = resolve(dirname(fileURLToPath(import.meta.url)), '../../shared/types/run-events-contract.json')
const text = () => JSON.stringify(runEventsContract(), null, 2) + '\n'
if (process.env.ACB_UPDATE_RUN_EVENTS === '1') writeFileSync(COPY, text())

type Copy = { version: number; kinds: Record<string, { since: number; writer: string; toScreen: boolean; fields: Record<string, Record<string, unknown>> }>; ops: Record<string, unknown> }
const copy = (): Copy => JSON.parse(text())
const breaksOf = (change: (c: Copy) => void): string[] => { const c = copy(); change(c); return runEventsBreaks(copy(), c) }

test('出来事の約束の写しは、コードから作った物と同じ（変えたら写しも書き直す）', () => {
  assert.equal(readFileSync(COPY, 'utf8'), text(), 'ACB_UPDATE_RUN_EVENTS=1 npx tsx --test tests/run-events-contract.test.ts で書き直してください')
})

test('出した約束は足すだけ: 種類・欄・操作を消す／型・版・書く人・渡し先を変える／欄を必須にすると落ちる', () => {
  assert.deepEqual(runEventsBreaks(copy(), copy()), [])
  assert.deepEqual(breaksOf(c => { delete c.kinds.ask }), ['ask: removed'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.since = 2; c.version = 2 }), ['said_ai: since changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.confirm.writer = 'core' }), ['confirm: writer changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.consult_asked.toScreen = true }), ['consult_asked: toScreen changed'])
  assert.deepEqual(breaksOf(c => { delete c.kinds.ask.fields.freeText }), ['ask.freeText: removed'])
  assert.deepEqual(breaksOf(c => { c.kinds.activity.fields.detail.required = true }), ['activity.detail: now required'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.text.max = 4000 }), ['said_ai.text: max changed'])
  assert.deepEqual(breaksOf(c => { (c.kinds.confirm.fields.action.enum as string[]).push('pay') }), ['confirm.action: enum changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.ask.fields.question = { type: 'json', required: true, maxChars: 10 } }), ['ask.question: type string → json'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.tone = { type: 'string', required: true, max: 10 } }), ['said_ai.tone: added as required'])
  assert.deepEqual(breaksOf(c => { delete c.ops['runs.answer'] }), ['op runs.answer: removed'])
})

test('新しい種類は版を上げて足す（同じ版に足すと、その版の読み手が知らない種類に出会うので落ちる）', () => {
  const kind = { since: RUN_EVENTS_VERSION, writer: 'runner', toScreen: true, about: '', fields: {} }
  assert.deepEqual(breaksOf(c => { c.kinds.wait = kind }), [`wait: a new kind takes a version above ${RUN_EVENTS_VERSION} (readers of ${RUN_EVENTS_VERSION} would meet it unannounced)`])
  assert.deepEqual(breaksOf(c => { c.kinds.wait = { ...kind, since: RUN_EVENTS_VERSION + 1 } }), [`version ${RUN_EVENTS_VERSION} is not the newest kind's (${RUN_EVENTS_VERSION + 1})`])
  assert.deepEqual(breaksOf(c => { c.kinds.wait = { ...kind, since: RUN_EVENTS_VERSION + 1 }; c.version = RUN_EVENTS_VERSION + 1 }), [])
  // An optional field is invisible to older readers: fine.
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.tone = { type: 'string', max: 10 } }), [])
})

const at = '2026-12-21T09:00:00.000Z'
const run = 'run-1'
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ seq: ++seq, at, runId: run, ...e }) as RunEvent
const fresh = () => { seq = 0 }
const ask = { kind: 'ask', waitId: 'w1', question: 'どの案で進めますか？', choices: [{ id: 'a', label: '案1' }, { id: 'b', label: '案2' }], freeText: false }

test('知らない種類や、読み手の版より新しい種類は「まだ無い」で返り、壊れた出来事とは分けて答える', () => {
  assert.deepEqual(parseRunEvent({ kind: 'wait', seq: 1, at, runId: run }), { ok: false, notYet: true, kind: 'wait' })
  assert.deepEqual(parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: run, text: 'x' }, 0), { ok: false, notYet: true, kind: 'said_ai' })
  const bad = parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: run })
  assert.equal(bad.ok || bad.notYet, false)
  // A later optional field is dropped for an older reader, not refused.
  const later = parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: run, text: 'こんにちは', tone: 'soft' })
  assert.ok(later.ok)
  assert.deepEqual(later.event, { kind: 'said_ai', seq: 1, at, runId: run, text: 'こんにちは' })
})

test('横の相談は実行の一部ではなく、プラグインの画面には渡さない', () => {
  assert.equal(parseRunEvent({ kind: 'consult_asked', seq: 1, at, runId: run, consultId: 'c1', text: '?' }).ok, false)
  assert.ok(parseRunEvent({ kind: 'consult_asked', seq: 1, at, consultId: 'c1', text: '?' }).ok)
  assert.ok(!runEventKindsFor('screen').some(k => k.startsWith('consult_')))
  assert.ok(runEventKindsFor('core').includes('consult_answered'))
})

test('show のデータは大きさに上限がある（ACB は中身を見ないが、大きさは守る）', () => {
  const big = parseRunEvent({ kind: 'show', seq: 1, at, runId: run, shape: 'guest_cards', data: { text: 'x'.repeat(40_000) } })
  assert.equal(big.ok, false)
  assert.ok(parseRunEvent({ kind: 'show', seq: 1, at, runId: run, shape: 'guest_cards', data: [{ name: '見本 太郎' }] }).ok)
})

test('実行の並び: started で始まり、待ちは1つずつ、答えは問いの選ぶものだけ、確かめは送信・承認の結果でだけ閉じ、終わった後は何も無い', () => {
  fresh()
  const good = [
    ev({ kind: 'started', record: { id: 'rec-1' }, step: { name: 'topic', label: 'ネタ' } }),
    ev({ kind: 'activity', text: 'ニュースを探しています', icon: 'search' }),
    ev(ask), ev({ kind: 'answered', waitId: 'w1', choice: 'a' }),
    ev({ kind: 'confirm', waitId: 'w2', action: 'send', ref: { kind: 'mail_draft', id: 'd1' }, title: '依頼メールを送る' }),
    ev({ kind: 'confirmed', waitId: 'w2', outcome: 'sent' }),
    ev({ kind: 'finished' }),
  ]
  assert.deepEqual(runEventsProblems(good), [])

  fresh()
  const wrong = [
    ev({ kind: 'started', record: { id: 'rec-1' }, step: { name: 'topic', label: 'ネタ' } }),
    ev(ask),
    ev({ kind: 'answered', waitId: 'w1', choice: 'z' }),
    ev({ kind: 'confirm', waitId: 'w2', action: 'send', ref: { kind: 'mail_draft', id: 'd1' }, title: '送る' }),
    // An answer to the screen's question never closes a confirm: only the service's result does.
    ev({ kind: 'answered', waitId: 'w2', choice: 'a' }),
    ev({ kind: 'finished' }),
    ev({ kind: 'said_ai', text: 'まだ話す' }),
  ]
  assert.deepEqual(runEventsProblems(wrong), [
    '3 番目（answered）: 答えは問いの選ぶもののどれかです',
    '5 番目（answered）: 開いている問い（w2）がありません',
    '6 番目（finished）: 待ち（w2）が開いたまま終わっています',
    '7 番目（said_ai）: 実行が終わった後です',
  ])
})

test('書く人が決まっている: 実行係は答え・送った結果・成果物・終わりを書けない', () => {
  fresh()
  const byRunner = [ev({ kind: 'said_ai', text: 'x' }), ev({ kind: 'confirmed', waitId: 'w', outcome: 'sent' })]
  const problems = runEventsProblems(byRunner, { writer: 'runner' })
  assert.ok(problems.includes('2 番目（confirmed）: この種類を書くのは server です'))
})
