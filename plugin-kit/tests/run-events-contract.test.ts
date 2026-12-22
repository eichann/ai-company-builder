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
import { RUN_EVENTS_VERSION, RUN_OPS, mayWrite, parseRunEvent, parseRunOpArgs, runEventForScreen, runEventKindsFor, runEventsContract, runEventsProblems, type RunEvent } from '../src/contract'
// @ts-expect-error -- a plain .mjs module (no types): the same check CI runs against the base commit
import { runEventsBreaks } from '../../shared/guardrails/run-events-contract.mjs'

const COPY = resolve(dirname(fileURLToPath(import.meta.url)), '../../shared/types/run-events-contract.json')
const text = () => JSON.stringify(runEventsContract(), null, 2) + '\n'
if (process.env.ACB_UPDATE_RUN_EVENTS === '1') writeFileSync(COPY, text())

type Spec = Record<string, unknown> & { fields?: Record<string, Spec>; items?: Spec }
type Copy = {
  version: number; envelope: Record<string, Spec>
  kinds: Record<string, { since: number; writer: string; toScreen: boolean; closes?: string; fields: Record<string, Spec> }>
  ops: Record<string, { where: string; by: string[]; args: Record<string, Spec>; answer: Record<string, Spec> }>
}
const copy = (): Copy => JSON.parse(text())
const breaksOf = (change: (c: Copy) => void): string[] => { const c = copy(); change(c); return runEventsBreaks(copy(), c) }

test('出来事の約束の写しは、コードから作った物と同じ（変えたら写しも書き直す）', () => {
  assert.equal(readFileSync(COPY, 'utf8'), text(), 'ACB_UPDATE_RUN_EVENTS=1 npx tsx --test tests/run-events-contract.test.ts で書き直してください')
})

test('出した約束は足すだけ: 種類・欄・操作を消す／型・版・書く人・渡し先を変える／欄を必須にする・必須でなくすと落ちる', () => {
  assert.deepEqual(runEventsBreaks(copy(), copy()), [])
  assert.deepEqual(breaksOf(c => { delete c.kinds.ask }), ['ask: removed'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.since = 2; c.version = 2 }), ['said_ai: since changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.confirm.writer = 'core' }), ['confirm: writer changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.consult_asked.toScreen = true }), ['consult_asked: toScreen changed'])
  assert.deepEqual(breaksOf(c => { (c.kinds.deliverable as unknown as { sealed: string[] }).sealed.push('title') }), ['deliverable: sealed changed'])
  assert.deepEqual(breaksOf(c => { delete c.kinds.ask.fields.freeText }), ['ask.freeText: removed'])
  assert.deepEqual(breaksOf(c => { c.kinds.activity.fields.detail.required = true }), ['activity.detail: now required'])
  assert.deepEqual(breaksOf(c => { delete c.kinds.run_failed.fields.text.required }), ['run_failed.text: no longer always there'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.text.max = 4000 }), ['said_ai.text: max changed'])
  assert.deepEqual(breaksOf(c => { (c.kinds.confirm.fields.action.enum as string[]).push('pay') }), ['confirm.action: enum changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.ask.fields.question = { type: 'json', required: true, maxChars: 10 } }), ['ask.question: type string → json'])
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.tone = { type: 'string', required: true, max: 10 } }), ['said_ai.tone: added as required'])
  // Inside an object and a list too.
  assert.deepEqual(breaksOf(c => { c.kinds.confirm.fields.ref.fields!.id.max = 10 }), ['confirm.ref.id: max changed'])
  assert.deepEqual(breaksOf(c => { c.kinds.ask.fields.choices.items!.fields!.label.max = 10 }), ['ask.choices[].label: max changed'])
  // A field named like Object's own properties is still a field.
  assert.deepEqual(breaksOf(c => { (c.kinds.said_ai.fields as Record<string, unknown>)['constructor'] = { type: 'string', required: true, max: 1 } }), ['said_ai.constructor: added as required'])
})

test('封筒と操作も約束: 封筒の欄・操作の引数や答え・呼べる人・どこで動くかを変えると落ちる', () => {
  assert.deepEqual(breaksOf(c => { c.envelope.seq = { type: 'string', required: true, max: 5 } }), ['envelope.seq: type integer → string'])
  assert.deepEqual(breaksOf(c => { delete c.ops['runs.answer'] }), ['op runs.answer: removed'])
  assert.deepEqual(breaksOf(c => { c.ops['ui.confirm'].where = 'server' }), ['op ui.confirm: where core → server'])
  assert.deepEqual(breaksOf(c => { c.ops['runs.stop'].by = ['core'] }), ['op runs.stop: caller screen dropped'])
  assert.deepEqual(breaksOf(c => { c.ops['runs.events'].answer = {} }), ['op runs.events answer.events: removed', 'op runs.events answer.state: removed', 'op runs.events answer.retryAfterMs: removed'])
  assert.deepEqual(breaksOf(c => { c.ops['runs.start'].args.folder = { type: 'string', required: true, max: 5 } }), ['op runs.start args.folder: added as required'])
})

test('新しい種類は版を上げて足す。出した待ちを新しい種類で閉じるのは落ちる（古い画面では問いが開いたままになる）', () => {
  const kind = { since: RUN_EVENTS_VERSION, writer: 'runner', toScreen: true, about: '', fields: {} }
  const next = RUN_EVENTS_VERSION + 1
  assert.deepEqual(breaksOf(c => { c.kinds.wait = kind }), [`wait: a new kind takes a version above ${RUN_EVENTS_VERSION} (readers of ${RUN_EVENTS_VERSION} would meet it unannounced)`])
  assert.deepEqual(breaksOf(c => { c.kinds.wait = { ...kind, since: next } }), [`version ${RUN_EVENTS_VERSION} is not the newest kind's (${next})`])
  assert.deepEqual(breaksOf(c => { c.kinds.wait = { ...kind, since: next + 0.5 }; c.version = next + 0.5 }).slice(0, 2), [`version ${next + 0.5} is not a whole number from 1`, `wait: a new kind takes a version above ${RUN_EVENTS_VERSION} (readers of ${RUN_EVENTS_VERSION} would meet it unannounced)`])
  assert.deepEqual(breaksOf(c => { c.kinds.expired = { ...kind, since: next, closes: 'ask' }; c.version = next }), [`expired: a new kind may not close a released wait (ask); readers of ${RUN_EVENTS_VERSION} would never see it close`])
  assert.deepEqual(breaksOf(c => { c.kinds.wait = { ...kind, since: next }; c.version = next }), [])
  // An optional field is invisible to older readers: fine.
  assert.deepEqual(breaksOf(c => { c.kinds.said_ai.fields.tone = { type: 'string', max: 10 } }), [])
})

const at = '2026-12-21T09:00:00.000Z'
/** One stream's events, each read through the parser (so a test cannot hold an event the contract would refuse). */
function stream(runId: string | undefined, ...bodies: Array<Record<string, unknown>>): RunEvent[] {
  return bodies.map((b, i) => {
    const r = parseRunEvent({ seq: i + 1, at, ...(runId ? { runId } : {}), ...b })
    if (!r.ok) throw new Error(r.notYet ? `not yet: ${r.kind}` : r.problem)
    return r.event
  })
}
const STARTED = { kind: 'run_started', record: { id: 'show-000001' }, step: { name: 'topic', label: 'ネタ' } }
const ASK = { kind: 'ask', waitId: 'w1', question: 'どの案で進めますか？', choices: [{ id: 'a', label: '案1' }, { id: 'b', label: '案2' }], freeText: false }
const CONFIRM = { kind: 'confirm', waitId: 'w2', action: 'send', ref: { kind: 'mail_draft', id: 'd1' }, title: '依頼メールを送る' }

test('知らない種類や、読み手の版より新しい種類は「まだ無い」で返り、壊れた出来事とは分けて答える', () => {
  assert.deepEqual(parseRunEvent({ kind: 'wait', seq: 1, at, runId: 'r' }), { ok: false, notYet: true, kind: 'wait' })
  assert.deepEqual(parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: 'r', text: 'x' }, 0), { ok: false, notYet: true, kind: 'said_ai' })
  const bad = parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: 'r' })
  assert.equal(bad.ok || bad.notYet, false)
})

test('読み手には宣言した欄だけが渡る（後の版の欄・入れ子の知らない欄は落とす）', () => {
  const later = parseRunEvent({ kind: 'said_ai', seq: 1, at, runId: 'r', text: 'こんにちは', tone: 'soft' })
  assert.ok(later.ok)
  assert.deepEqual(later.event, { kind: 'said_ai', seq: 1, at, runId: 'r', text: 'こんにちは' })
  const nested = parseRunEvent({ ...CONFIRM, seq: 1, at, runId: 'r', ref: { kind: 'mail_draft', id: 'd1', body: '本文' } })
  assert.ok(nested.ok)
  assert.deepEqual((nested.event as { ref: unknown }).ref, { kind: 'mail_draft', id: 'd1' })
})

test('壊れた封筒・欄は断る: 時刻・番号・JSON にならない値・送ると承認の取り違え・答えの両方書き', () => {
  const refused = (v: Record<string, unknown>) => { const r = parseRunEvent(v); return !r.ok && !r.notYet }
  assert.ok(refused({ kind: 'said_ai', seq: 1, at: '2026-02-31T09:00:00Z', runId: 'r', text: 'x' }))
  assert.ok(refused({ kind: 'said_ai', seq: 2 ** 60, at, runId: 'r', text: 'x' }))
  assert.ok(refused({ kind: 'show', seq: 1, at, runId: 'r', shape: 'cards', data: { n: Infinity } }))
  assert.ok(refused({ kind: 'show', seq: 1, at, runId: 'r', shape: 'cards', data: { text: 'x'.repeat(40_000) } }))
  assert.ok(refused({ ...CONFIRM, seq: 1, at, runId: 'r', action: 'approve' }))
  assert.ok(refused({ kind: 'answered', seq: 1, at, runId: 'r', waitId: 'w1', choice: 'a', text: 'それと' }))
  assert.ok(refused({ kind: 'run_started', seq: 1, at, runId: 'r', record: { id: 'NOT A RECORD' }, step: { name: 'topic', label: 'ネタ' } }))
  // A record id as long as records.ts allows (73) is a record id.
  assert.ok(!refused({ kind: 'run_started', seq: 1, at, runId: 'r', record: { id: `${'a'.repeat(40)}-${'0'.repeat(32)}` }, step: { name: 'topic', label: 'ネタ' } }))
})

test('画面に渡すのは画面向けの種類だけ。メールを読む実行（封をした実行）では、決めた種類の決めた欄だけ', () => {
  // The consult is ACB's own chat: its words never reach a plugin screen, in any version.
  for (const v of [1, RUN_EVENTS_VERSION]) assert.ok(!runEventKindsFor('screen', v).some(k => k === 'consult_asked' || k === 'consult_answered'))
  assert.ok(runEventKindsFor('core').includes('consult_answered'))
  const [started, said, show, ask, answered, deliverable] = stream('r', STARTED, { kind: 'said_ai', text: '返信の中身の要約' },
    { kind: 'show', shape: 'cards', data: [1] }, ASK, { kind: 'answered', waitId: 'w1', choice: 'a' },
    { kind: 'deliverable', id: 'd1', form: 'mail_draft', title: '返信案: 本文の一部', preview: { lines: ['本文'] } })
  const open = { version: RUN_EVENTS_VERSION, sealed: false }
  const sealed = { version: RUN_EVENTS_VERSION, sealed: true }
  assert.deepEqual(runEventForScreen(said, open), said)
  // Whatever else the writer's object carries (a note, what it read) never reaches a screen.
  assert.deepEqual(runEventForScreen({ ...said, readText: '本文' } as unknown as RunEvent, open), said)
  for (const e of [said, show, ask, answered]) assert.equal(runEventForScreen(e, sealed), null, e.kind)
  assert.deepEqual(runEventForScreen(deliverable, sealed), { kind: 'deliverable', seq: 6, at, runId: 'r', id: 'd1', form: 'mail_draft', title: 'できました（中身は本体の画面で見られます）' })
  assert.deepEqual(runEventForScreen(started, sealed), started)
  assert.equal(runEventForScreen(said, { version: 0, sealed: false }), null)
})

test('書く人が決まっている: 実行係は答え・送った結果・成果物・止める・終わりを書けない', () => {
  for (const k of ['answered', 'confirmed', 'cancelled', 'confirm_unsure', 'deliverable', 'run_stopped', 'run_resumed', 'run_done', 'run_failed', 'run_started']) assert.equal(mayWrite('runner', k), false, k)
  for (const k of ['activity', 'said_ai', 'show', 'ask', 'confirm', 'milestone']) assert.equal(mayWrite('runner', k), true, k)
  assert.equal(mayWrite('server', 'consult_answered'), false)
})

test('実行の並び: 正しい1本は問題なし', () => {
  assert.deepEqual(runEventsProblems(stream('r', STARTED, { kind: 'activity', text: 'ニュースを探しています', icon: 'search' },
    ASK, { kind: 'answered', waitId: 'w1', choice: 'a' }, CONFIRM, { kind: 'confirm_unsure', waitId: 'w2' },
    { kind: 'run_stopped' }, { kind: 'confirmed', waitId: 'w2', outcome: 'sent' }, { kind: 'run_resumed' }, { kind: 'said_ai', text: '送りました' }, { kind: 'run_done' })), [])
  assert.deepEqual(runEventsProblems(stream(undefined, { kind: 'consult_asked', consultId: 'c1', text: '?' }, { kind: 'consult_answered', consultId: 'c1', text: '!' })), [])
})

test('実行の並び: 決まりを1つずつ破ると、それぞれ落ちる', () => {
  const p = (...bodies: Array<Record<string, unknown>>) => runEventsProblems(stream('r', ...bodies))
  assert.deepEqual(p({ kind: 'said_ai', text: 'x' }), ['1 番目（said_ai）: 実行は run_started から始まります'])
  assert.deepEqual(p(STARTED, STARTED), ['2 番目（run_started）: run_started は最初だけです'])
  const gap = stream('r', STARTED, { kind: 'said_ai', text: 'x' }); (gap[1] as { seq: number }).seq = 3
  assert.deepEqual(runEventsProblems(gap), ['2 番目（said_ai）: seq は 2 のはずです'])
  const mixed = [...stream('r', STARTED), ...stream('other', STARTED, { kind: 'said_ai', text: 'x' }).slice(1)]
  assert.deepEqual(runEventsProblems(mixed), ['2 番目（said_ai）: ほかの実行・相談の出来事が混ざっています'])
  assert.deepEqual(p(STARTED, ASK, { ...CONFIRM, waitId: 'w9' }), ['3 番目（confirm）: 待ち（w1）の間、AI は動いていません', '3 番目（confirm）: 前の待ち（w1）が閉じていません'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'answered', waitId: 'w1', choice: 'a' }, ASK), ['4 番目（ask）: waitId「w1」は使い終わっています'])
  assert.deepEqual(p(STARTED, { ...ASK, choices: [], freeText: false }, { kind: 'run_stopped' }), ['2 番目（ask）: 選ぶものも書く欄もない問いです'])
  assert.deepEqual(p(STARTED, { ...ASK, choices: [{ id: 'a', label: '1' }, { id: 'a', label: '2' }] }, { kind: 'run_stopped' }), ['2 番目（ask）: 選ぶものの id が重なっています'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'answered', waitId: 'w1', choice: 'z' }), ['3 番目（answered）: 答えは問いの選ぶもののどれかの1つです'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'answered', waitId: 'w1', text: '自由に' }), ['3 番目（answered）: 答えは問いの選ぶもののどれかの1つです'])
  // An answer to the screen's question never closes a confirm: only the service's result does, and it must match.
  assert.deepEqual(p(STARTED, CONFIRM, { kind: 'answered', waitId: 'w2', choice: 'a' }, { kind: 'run_failed', text: 'x' }), ['3 番目（answered）: 開いている問い（w2）がありません'])
  assert.deepEqual(p(STARTED, CONFIRM, { kind: 'confirmed', waitId: 'w2', outcome: 'approved' }), ['3 番目（confirmed）: send の結果は sent です'])
  assert.deepEqual(p(STARTED, { kind: 'confirm_unsure', waitId: 'w2' }), ['2 番目（confirm_unsure）: 開いている確かめ（w2）がありません'])
  assert.deepEqual(p(STARTED, { kind: 'run_stopped' }, { kind: 'said_ai', text: 'x' }), ['3 番目（said_ai）: 止めている間、AI は動いていません'])
  assert.deepEqual(p(STARTED, { kind: 'run_stopped' }, { kind: 'run_stopped' }), ['3 番目（run_stopped）: もう止まっています'])
  assert.deepEqual(p(STARTED, { kind: 'run_resumed' }), ['2 番目（run_resumed）: 止まっていません'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'run_done' }), ['3 番目（run_done）: 待ち（w1）が開いたまま終わっています'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'run_failed', text: '止まりました' }), [])
  assert.deepEqual(p(STARTED, { kind: 'run_done' }, { kind: 'milestone', text: 'x' }), ['3 番目（milestone）: 実行が終わった後です'])
  assert.deepEqual(runEventsProblems(stream(undefined, { kind: 'consult_answered', consultId: 'c1', text: '!' })), ['1 番目（consult_answered）: 聞かれていない相談への答えです'])
})

/** One valid event of every kind (a new kind fails here until it has one). */
const ONE_OF_EACH: Record<string, Record<string, unknown>> = {
  run_started: STARTED,
  activity: { kind: 'activity', text: '探しています', icon: 'search', detail: '3件' },
  said_ai: { kind: 'said_ai', text: 'こんにちは' },
  show: { kind: 'show', shape: 'cards', title: '候補', data: [{ a: 1 }] },
  ask: ASK,
  answered: { kind: 'answered', waitId: 'w1', choice: 'a' },
  deliverable: { kind: 'deliverable', id: 'd1', form: 'mail_draft', title: '返信案: 本文の一部', preview: { lines: ['本文'] }, recordId: 'show-000001' },
  confirm: CONFIRM,
  confirm_unsure: { kind: 'confirm_unsure', waitId: 'w2' },
  confirmed: { kind: 'confirmed', waitId: 'w2', outcome: 'sent' },
  cancelled: { kind: 'cancelled', waitId: 'w2', reason: 'discarded' },
  milestone: { kind: 'milestone', text: '区切り' },
  run_stopped: { kind: 'run_stopped', text: '止めました' },
  run_resumed: { kind: 'run_resumed' },
  run_done: { kind: 'run_done', text: '終わりました' },
  run_failed: { kind: 'run_failed', text: '返信の中身に触れた失敗の説明' },
  consult_asked: { kind: 'consult_asked', consultId: 'c1', text: '?' },
  consult_answered: { kind: 'consult_answered', consultId: 'c1', text: '!' },
  consult_show: { kind: 'consult_show', consultId: 'c1', shape: 'guest_cards', title: '相談から出た候補', data: [{ name: '見本 三郎' }] },
  consult_changed: { kind: 'consult_changed', consultId: 'c1', recordIds: ['show-000001'] },
}

test('画面に渡す形（封をした実行でも）は、どの種類も約束どおりに読める', () => {
  assert.deepEqual(Object.keys(ONE_OF_EACH).sort(), runEventKindsFor('core').sort())
  for (const [kind, body] of Object.entries(ONE_OF_EACH)) {
    const consult = kind.startsWith('consult_')
    const r = parseRunEvent({ seq: 1, at, ...(consult ? {} : { runId: 'r' }), ...body })
    assert.ok(r.ok, kind)
    for (const sealed of [false, true]) {
      const seen = runEventForScreen(r.event, { version: RUN_EVENTS_VERSION, sealed })
      if (kind === 'consult_asked' || kind === 'consult_answered') { assert.equal(seen, null, `${kind} never reaches a screen`); continue }
      if (seen) assert.ok(parseRunEvent(seen).ok, `${kind} (sealed: ${sealed}) as the screen gets it`)
    }
  }
  // Of a sealed run the run's own words never reach the screen: the core's fixed words stand in.
  const failed = parseRunEvent({ seq: 1, at, runId: 'r', ...ONE_OF_EACH.run_failed })
  assert.ok(failed.ok)
  assert.doesNotMatch(JSON.stringify(runEventForScreen(failed.event, { version: 1, sealed: true })), /返信の中身/)
  const draft = parseRunEvent({ seq: 1, at, runId: 'r', ...ONE_OF_EACH.deliverable })
  assert.ok(draft.ok)
  assert.doesNotMatch(JSON.stringify(runEventForScreen(draft.event, { version: 1, sealed: true })), /本文/)
})

test('送ったか分からないまま終われない・待ちの番号が違う結果では閉じない・相談は1問ずつ・穴のある並びは JSON ではない', () => {
  const p = (...bodies: Array<Record<string, unknown>>) => runEventsProblems(stream('r', ...bodies))
  assert.deepEqual(p(STARTED, CONFIRM, { kind: 'confirm_unsure', waitId: 'w2' }, { kind: 'run_failed', text: 'x' }), ['4 番目（run_failed）: 送ったか分からないまま（w2）終わっています。結果が分かるまで止まります'])
  assert.deepEqual(p(STARTED, CONFIRM, { kind: 'confirmed', waitId: 'w9', outcome: 'sent' }, { kind: 'run_failed', text: 'x' }), ['3 番目（confirmed）: 開いている確かめ（w9）がありません'])
  assert.deepEqual(p(STARTED, ASK, { kind: 'answered', waitId: 'w9', choice: 'a' }, { kind: 'run_failed', text: 'x' }), ['3 番目（answered）: 開いている問い（w9）がありません'])
  assert.deepEqual(runEventsProblems(stream(undefined, { kind: 'consult_asked', consultId: 'c1', text: '?' }, { kind: 'consult_asked', consultId: 'c2', text: '?' })), ['2 番目（consult_asked）: 前の相談（c1）にまだ答えていません'])
  const holes = [1, 2, 3]
  delete holes[1]
  assert.equal(parseRunEvent({ kind: 'show', seq: 1, at, runId: 'r', shape: 'cards', data: holes }).ok, false)
})

test('新しい種類で実行を終わらせない・操作の断りや封の言葉を変えない', () => {
  const next = RUN_EVENTS_VERSION + 1
  assert.deepEqual(breaksOf(c => { c.kinds.expired = { since: next, writer: 'server', toScreen: true, ends: true, about: '', fields: {} } as never; c.version = next }), [`expired: a new kind may not end a run; readers of ${RUN_EVENTS_VERSION} would never see it end`])
  assert.deepEqual(breaksOf(c => { (c.ops['runs.answer'] as unknown as { refusals: string[] }).refusals.pop() }), ['op runs.answer: refusals changed'])
  assert.deepEqual(breaksOf(c => { (c.kinds.run_failed as unknown as { sealedWords: Record<string, string> }).sealedWords.text = '本文' }), ['run_failed: sealedWords changed'])
})

test('画面向けのできごとは、サーバーの内部の記録（ai_run_events）と同じ名前を使わず、実行の居場所は ai_runs の状態から作る印がある', () => {
  // ai_run_events' kinds (server/src/db/schema/ai-runs.ts): one name for two meanings would make a screen say 「終わった」 wrongly.
  const internal = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../server/src/db/schema/ai-runs.ts'), 'utf8')
  const kinds: string[] = runEventKindsFor('core')
  const own = /event TEXT NOT NULL CHECK \(event IN \(([^)]*)\)\)/.exec(internal)
  assert.ok(own, 'ai_run_events lists its kinds in a CHECK')
  const internalKinds = own[1].split(',').map(k => k.trim().replace(/'/g, ''))
  assert.ok(internalKinds.includes('finished'))
  assert.deepEqual(kinds.filter(k => internalKinds.includes(k)), [])
  const fromState = kinds.filter(k => ((runEventsContract().kinds as Record<string, { fromRunState?: true }>)[k]).fromRunState)
  assert.deepEqual(fromState.sort(), ['run_done', 'run_failed', 'run_resumed', 'run_started', 'run_stopped'])
})

test('画面の回の呼び出しは、約束の引数だけを受ける（知らない欄・形の違い・答えの二重は断る）', () => {
  assert.deepEqual(parseRunOpArgs('runs.start', { recordId: 'deal-000001', step: 'write_proposal', requestId: 'req-00000001' }), { recordId: 'deal-000001', step: 'write_proposal', requestId: 'req-00000001' })
  assert.equal(parseRunOpArgs('runs.start', { recordId: 'deal-000001', step: 'write_proposal', requestId: 'req-00000001', pluginId: 'other' }), null)
  assert.equal(parseRunOpArgs('runs.start', { recordId: 'deal-000001', step: 'write_proposal' }), null)
  assert.equal(parseRunOpArgs('runs.events', { runId: 'r1', after: -1, version: 1 }), null)
  assert.deepEqual(parseRunOpArgs('runs.answer', { runId: 'r1', waitId: 'w1', choice: 'c1' }), { runId: 'r1', waitId: 'w1', choice: 'c1' })
  assert.equal(parseRunOpArgs('runs.answer', { runId: 'r1', waitId: 'w1', choice: 'c1', text: 'これ' }), null)
  assert.equal(parseRunOpArgs('runs.answer', { runId: 'r1', waitId: 'w1' }), null)
  assert.equal(parseRunOpArgs('runs.answer', { runId: 'r1', waitId: 'w1', text: '  ' }), null)
  assert.equal(parseRunOpArgs('runs.stop', null), null)
})

test('相談の AI の道具の結果（候補を出す・記録を変えた）だけが、版 2 の画面に届く。版 1 の画面には届かない', () => {
  assert.equal(RUN_EVENTS_VERSION, 2)
  const show = parseRunEvent({ seq: 2, at, ...ONE_OF_EACH.consult_show })
  assert.ok(show.ok)
  assert.deepEqual(runEventForScreen(show.event, { version: 2, sealed: false }), show.event)
  assert.equal(runEventForScreen(show.event, { version: 1, sealed: false }), null)
  assert.deepEqual(parseRunEvent({ seq: 2, at, ...ONE_OF_EACH.consult_show }, 1), { ok: false, notYet: true, kind: 'consult_show' })
})

test('相談の道具の結果は、その問いに答えている間だけ出る（ほかの問い・答えた後は落ちる）', () => {
  const asked = { kind: 'consult_asked', consultId: 'c1', text: '?' }
  const answered = { kind: 'consult_answered', consultId: 'c1', text: '!' }
  assert.deepEqual(runEventsProblems(stream(undefined, asked, ONE_OF_EACH.consult_show, ONE_OF_EACH.consult_changed, answered)), [])
  assert.deepEqual(runEventsProblems(stream(undefined, asked, answered, ONE_OF_EACH.consult_show)), ['3 番目（consult_show）: 答えている相談（c1）の道具の結果ではありません'])
  assert.deepEqual(runEventsProblems(stream(undefined, asked, { ...ONE_OF_EACH.consult_changed, consultId: 'c2' }, answered)), ['2 番目（consult_changed）: 答えている相談（c2）の道具の結果ではありません'])
})

test('画面が渡す「いま見せている物」は、記録の番号と欄の名前・選んでいる記録だけ（値は ACB が読み直す）', () => {
  assert.deepEqual(parseRunOpArgs('screen.context', { recordId: 'episode-000001', fields: ['topic', 'guest'], selected: ['episode-000002'] }), { recordId: 'episode-000001', fields: ['topic', 'guest'], selected: ['episode-000002'] })
  assert.equal(parseRunOpArgs('screen.context', { recordId: 'episode-000001', values: { topic: '本文' } }), null)
  assert.equal(parseRunOpArgs('screen.context', { fields: ['トピック'] }), null)
  assert.deepEqual(RUN_OPS['screen.context'].where, 'core')
  assert.deepEqual(RUN_OPS['consult.events'].where, 'core')
})
