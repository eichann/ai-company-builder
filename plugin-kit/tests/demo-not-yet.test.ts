/**
 * A demo may play what today's app does not do yet; then the FDE is told, with the step (src/demo/not-yet.ts). What the app
 * does is the app's own list, so a kind it starts to send is no longer said — nothing here names which kinds those are.
 */
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { APP_RUN_EVENT_KINDS } from '../src/contract'
import { AFTER_SEND, createNotYetMarks, notYet, notYetInScript } from '../src/demo/not-yet'
import { SCRIPT_KINDS } from '../src/demo/run-script'
import type { DemoStep } from '../src/demo/script'
import type { RunScript } from '../src/run-player'

const events = (...kinds: string[]) => kinds.map(kind => ({ kind }))
/** A kind a script may write and the app does not send, if one is left. */
const later = SCRIPT_KINDS.find(k => !(APP_RUN_EVENT_KINDS as readonly string[]).includes(k)) ?? 'not_a_kind_yet'

test('アプリが出している出来事には何も言わず、出していない出来事だけを言う', () => {
  for (const k of APP_RUN_EVENT_KINDS) assert.equal(notYet(k, false), null, k)
  assert.ok(notYet(later, false))
})

test('印が付くのは、その出来事を出した押しの手順だけ。画面に出るまでに次の手順へ進んでも、動かない', () => {
  const marks = createNotYetMarks()
  marks.saw([{ runId: 'r1', events: events('run_started', 'activity') }], 0)
  // The guide went on to step 1 before the rest came out: it is still what step 0's press let out.
  marks.saw([{ runId: 'r1', events: events('run_started', 'activity', later, 'ask') }], 1)
  marks.saw([{ runId: 'r1', events: events('run_started', 'activity', later, 'ask', 'answered', 'activity') }], 2)
  assert.equal(marks.of(0).length, 1)
  assert.deepEqual([marks.of(1), marks.of(2)], [[], []])
})

test('送った後に AI が続きを進める所は、出来事の種類がアプリにあっても、まだ動かないと言う。次の送る確かめと終わりは言わない', () => {
  const sent = events('run_started', 'confirm', 'confirmed')
  const marks = createNotYetMarks()
  marks.saw([{ runId: 'r1', events: sent }], 0)
  marks.saw([{ runId: 'r1', events: [...sent, ...events('confirm', 'confirmed', 'run_done')] }], 1)
  assert.deepEqual(marks.of(1), [])
  marks.saw([{ runId: 'r2', events: [...sent, ...events('activity')] }], 3)
  assert.deepEqual(marks.of(3), [AFTER_SEND])
  // A record changed after the send says so too, though it leaves no event; one before it does not.
  marks.saw([{ runId: 'r3', events: sent, acts: [2] }, { runId: 'r4', events: sent, acts: [3] }], 4)
  assert.deepEqual(marks.of(4), [AFTER_SEND])
  marks.saw([{ runId: 'r5', events: sent, acts: [2] }], 5)
  assert.deepEqual(marks.of(5), [])
})

const step = (title: string, then: string, already?: string) => ({ title, press: { button: '次へ' }, shows: [], then: [{ text: then }], ...(already ? { already } : {}) }) as unknown as DemoStep
const run = {
  step: 'plan', label: '企画', items: [
    { pause: 0, event: { kind: 'activity', text: 'しらべています' } },
    { pause: 0, event: { kind: later, title: '候補', data: { cards: [{ name: '駅前の案' }] } } },
    { pause: 0, event: { kind: 'ask', question: 'どれにしますか？', choices: [{ id: 'a', label: 'これ' }], freeText: false } },
    { pause: 0, event: { kind: 'activity', text: '書いています' } },
  ],
} as unknown as RunScript

test('check は、台本を動かさずに、見える文字から手順の番号を言う。見つからなければ番号を作らない', () => {
  const [found, ...rest] = notYetInScript([run], [step('はじめ', 'なにも'), step('考えてもらう', '駅前の案'), step('待つ', '書いています')])
  assert.deepEqual([found.run, found.steps, rest], ['plan', [2], []])
  assert.deepEqual(notYetInScript([run], [step('はじめ', 'なにも')])[0].steps, [])
})

test('理由を書いて印を外した手順も、まだ動かない所は手順の番号つきで残す（別の実行の分を黙って消さない）', () => {
  assert.deepEqual(notYetInScript([run], [step('考えてもらう', '駅前の案', '来週の版で動く')])[0].steps, [1])
})

test('枝の中で送った後に、枝の外で AI が続きを進める所も言う', () => {
  const later = { step: 's', label: 's', items: [
    { pause: 0, event: { kind: 'ask', question: 'どれ', choices: [], freeText: false }, branches: { a: [{ pause: 0, event: { kind: 'confirm', action: 'send', title: '送る' } }], b: [] } },
    { pause: 0, event: { kind: 'activity', text: '続き' } },
  ] } as unknown as RunScript
  assert.deepEqual(notYetInScript([later], []).map(n => n.what), [[AFTER_SEND]])
})
