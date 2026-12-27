/**
 * Long text and line breaks into a site's field (owner 2026-12-23, real forms): the person's value goes in exactly as
 * they gave it, through `<<値N>>` (the operator names it; main types it), never retyped by the operator. What is protected:
 * - the marker names the person's value N and nothing else; a missing N, or the marker among other text, types nothing;
 * - a preview value is promised only whole (a marker as the person's value, a shortened one never);
 * - the after-read compares whole texts (the card shortens for display only);
 * - the cards refuse a character that hides or turns text (an emoji's joiner stays); the entry normalises \r\n once;
 * - a one-line field that drops the line breaks says so (`line-breaks-dropped`), never "the same";
 * - a form's `\r\n` and the person's `\n` are the same value for the promise's digest, the person's card and the read-back,
 *   so a long value with line breaks is neither refused as outside the promise nor shown as different.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  workValueNamed, workPlanPromiseValues, afterReadSection, parseWorkAnswer, pressCardItems, pressValueShowable, readBackLanded, topFields, BROWSER_OPERATOR_WORK_PROMPT, BROWSER_WORK_WORDS,
} from '../shared/browser-frame-writes'
import { readBrowserWriteView } from '../shared/browser-line-writes'
import { workPersonOf } from '../electron/browser-request/inspect-tool'
import { readBrowserWriteView } from '../shared/browser-line-writes'
import { typedResult } from '../shared/browser-browse'
import { browserPromiseValueKey, browserValueText } from '../../shared/core/browser-run-promise'

const BODY = `お世話になっております。\n${'見積りの件です。'.repeat(100)}\nよろしくお願いいたします。`
const VALUES = [{ label: '氏名', value: '架空 太郎' }, { label: 'ご相談の内容', value: BODY }]

test('<<値N>> types the person\'s value N exactly; any other text is typed as written; a missing N or a number among other text types nothing', () => {
  assert.deepEqual(workValueNamed('<<値2>>', VALUES), { text: BODY })
  assert.deepEqual(workValueNamed('＜＜値２＞＞', VALUES), { text: BODY }, 'full-width spelling too')
  assert.deepEqual(workValueNamed('<<値3>>', VALUES), { refused: 'no-value' })
  assert.deepEqual(workValueNamed('<<値0>>', VALUES), { refused: 'no-value' })
  assert.deepEqual(workValueNamed('架空 太郎', VALUES), { text: '架空 太郎' })
  for (const mixed of ['前に <<値2>>', '件名：<<値1>>', '<<値1>> ', '<<値 1>>', '<<値>>']) assert.deepEqual(workValueNamed(mixed, VALUES), { refused: 'value-mixed' }, mixed)
  // The person's own value that looks like a number is theirs: typed as said.
  assert.deepEqual(workValueNamed('<<値 1>>', [{ value: '<<値 1>>' }]), { text: '<<値 1>>' })
  assert.match(BROWSER_OPERATOR_WORK_PROMPT, /<<値N>>/)
})

test('a preview value is promised only whole: a number stands for the person\'s value, a shortened one or a number naming nothing is not promised', () => {
  const person = [{ value: '一行目\n二行目' }]
  assert.deepEqual(workPlanPromiseValues([
    { label: '名前', value: '<<値1>>' }, { label: '説明', value: 'あ…', shortened: true }, { label: '番号', value: '<<値7>>' }, { label: '回', value: '冬の回' },
  ], person), [{ label: '名前', value: '一行目\n二行目' }, { label: '回', value: '冬の回' }])
  // The plan's value longer than the card's 200 characters is marked so when it is read.
  const parsed = parseWorkAnswer(JSON.stringify({ do: 'plan', summary: 's', affects: '', values: [{ label: '説明', value: 'あ'.repeat(201) }, { label: '回', value: '冬の回' }], unread: [] }), { snapshot: null, items: 0, phase: 'preview', adhoc: false, domain: 'shop.example.test' })
  assert.ok('answer' in parsed && parsed.answer.do === 'plan')
  const values = (parsed as { answer: { values: Array<{ shortened?: true }> } }).answer.values
  assert.deepEqual(values.map(v => v.shortened === true), [true, false])
})

test('the after-read compares the site\'s whole text with what was promised, from the JSON answer on; only the card\'s display is shortened', () => {
  const long = `${'長い本文です。'.repeat(120)}\n最後の行`
  const top = topFields(JSON.stringify({ note: long.replace(/\n/g, '\r\n'), id: 7 }))
  assert.ok(top)
  const section = afterReadSection({ pattern: '/form', before: null, after: top, sent: null, promised: { note: long }, from: 0 })
  assert.deepEqual(section.differs, [])
  const row = section.section.rows[0] as { mark?: string; after: { status: string; text?: string } }
  assert.equal(row.mark, 'ok')
  assert.ok((row.after.text ?? '').length <= 300, 'the card shows it shortened')
  // A difference past the card's 300 characters is still a difference.
  const other = topFields(JSON.stringify({ note: `${long}。` }))
  assert.deepEqual(afterReadSection({ pattern: '/form', before: null, after: other, sent: null, promised: { note: long }, from: 0 }).differs, ['note'])
})

test('the cards show no character that hides or turns text around; an emoji\'s joiner stays', () => {
  for (const bad of ['a\u2028b', 'a\u2029b', 'a\u00adb', 'a\u2060b', 'a\u061cb', 'a\u200db', '\u200d👩', '👩\u200d']) assert.equal(pressValueShowable(bad), false, JSON.stringify(bad))
  for (const good of ['👩\u200d💻', '👩🏽\u200d💻', '🏳️\u200d🌈', '一行目\n二行目\tタブ']) assert.equal(pressValueShowable(good), true, JSON.stringify(good))
})

test('the tool takes a value\'s \\r\\n as \\n once at the entry, and says so in words when a value holds a hidden character', () => {
  assert.deepEqual(workPersonOf([], [{ label: '本文', value: '一行目\r\n二行目\r三行目' }]), { said: [], values: [{ label: '本文', value: '一行目\n二行目\n三行目' }] })
  assert.equal(workPersonOf([], [{ label: '本文', value: '冬の\u200bクーポン' }]), 'hidden')
  assert.match(BROWSER_WORK_WORDS.valueHidden, /見えない文字/)
})

test('the renderer takes a ［書いてよい］ item as long as the write holds it, never dropping the question for its length', () => {
  const item = `項目「note」に「${'あ'.repeat(6000)}」を入れます`
  const view = readBrowserWriteView({ title: 't', siteLabel: 's', phase: 'running', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null, ask: { does: 'd', address: 'a', items: [item] } }, () => null)
  assert.deepEqual(view?.ask?.items, [item])
})

test('a one-line field that drops the line breaks says so; the same text is the same', () => {
  assert.deepEqual(typedResult('一行目\n二行目', '一行目二行目'), { result: 'line-breaks-dropped' })
  assert.deepEqual(typedResult('一行目\n二行目', '一行目 二行目'), { result: 'line-breaks-dropped' })
  assert.deepEqual(typedResult('一行目\n二行目', '一行目\r\n二行目'), { result: 'value-same' })
  assert.equal(typedResult('一行目二行目', '一行目 二行目').result, 'value-changed', 'no line break asked: not this result')
})

test('a form\'s \\r\\n is the person\'s \\n: for the digest\'s text, the person\'s card and the read-back', () => {
  assert.equal(browserValueText('a\r\nb\rc\nd'), 'a\nb\nc\nd')
  // The promise: the person's value and the field the form sends make the same digest (else the write is refused).
  assert.equal(browserPromiseValueKey(BODY.replace(/\n/g, '\r\n')), browserPromiseValueKey(BODY))
  assert.equal(browserPromiseValueKey('Cafe\u0301'), browserPromiseValueKey('Café'))
  const sent = BODY.replace(/\n/g, '\r\n')
  // The person's card shows the value with its line breaks (a \r would refuse the card, and the write with it).
  const items = pressCardItems({ path: '/form', bind: { note: 'ご相談の内容' } }, { path: '/form', fields: new Map([['note', [sent]]]) } as never)
  assert.ok(items)
  assert.equal(items?.[0].value, BODY)
  // The after-read compares what the person promised with what the site shows, line breaks as one.
  const section = afterReadSection({ pattern: '/form', before: null, after: [['note', sent]], sent: { note: sent }, promised: { note: BODY }, from: 0 } as never)
  assert.deepEqual(section.differs, [])
  assert.equal(readBackLanded({ note: sent }, JSON.stringify({ note: '' }), JSON.stringify({ note: BODY })), true)
})

test('as many values as a request takes reach their card, every one; the card of one more is no card, never one without them', () => {
  const given = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `寸法${i + 1}`, value: String(1200 + i) }))
  const taken = workPersonOf([], given(40))
  assert.deepEqual(taken, { said: [], values: given(40) })
  assert.equal(workPersonOf([], given(41)), null)
  const view = (mine: unknown) => readBrowserWriteView({
    title: 't', siteLabel: 'op.test', phase: 'ready', values: [], sentences: ['書く'], card: null, readAt: null, message: null, result: null, contentHash: `sha256:${'a'.repeat(64)}`, ...(mine === undefined ? {} : { mine }),
  }, () => null)
  assert.deepEqual(view(given(40))?.mine, given(40))
  assert.equal(view(undefined)?.phase, 'ready')
  for (const unread of [given(41), [{ label: '寸法1' }], 'x']) assert.equal(view(unread), null)
})
