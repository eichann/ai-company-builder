/**
 * Long text and line breaks into a site's field (owner 2026-12-23, real forms): the person's value goes in exactly as
 * they gave it, through `<<値N>>` (the operator names it; main types it), never retyped by the operator. What is protected:
 * - the marker names the person's value N and nothing else; a missing N types nothing;
 * - a one-line field that drops the line breaks says so (`line-breaks-dropped`), never "the same";
 * - a form's `\r\n` and the person's `\n` are the same value for the promise's digest, the person's card and the read-back,
 *   so a long value with line breaks is neither refused as outside the promise nor shown as different.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workValueNamed, afterReadSection, pressCardItems, readBackLanded, BROWSER_OPERATOR_WORK_PROMPT } from '../shared/browser-frame-writes'
import { typedResult } from '../shared/browser-browse'
import { browserPromiseValueKey, browserValueText } from '../../shared/core/browser-run-promise'

const BODY = `お世話になっております。\n${'見積りの件です。'.repeat(100)}\nよろしくお願いいたします。`
const VALUES = [{ label: '氏名', value: '架空 太郎' }, { label: 'ご相談の内容', value: BODY }]

test('<<値N>> types the person\'s value N exactly; any other text is typed as written; a missing N types nothing', () => {
  assert.equal(workValueNamed('<<値2>>', VALUES), BODY)
  assert.equal(workValueNamed('＜＜値２＞＞', VALUES), BODY, 'full-width spelling too')
  assert.equal(workValueNamed('<<値3>>', VALUES), null)
  assert.equal(workValueNamed('<<値0>>', VALUES), null)
  assert.equal(workValueNamed('架空 太郎', VALUES), '架空 太郎')
  assert.equal(workValueNamed('前に <<値2>>', VALUES), '前に <<値2>>', 'only the whole text names a value')
  assert.match(BROWSER_OPERATOR_WORK_PROMPT, /<<値N>>/)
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
