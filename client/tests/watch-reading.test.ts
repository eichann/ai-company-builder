/**
 * `watch.yaml` (shared/core/watch-reading.ts): what a reading that no business type declares must hold before anything can be
 * sent on it. Two unlike businesses; headings and names are made up.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWatchReading, watchReadingCanonical, WATCH_READING_LIMIT } from '../../shared/core/watch-reading'

const REQUEST = `words: { waiting: [承認待ち], done: [承認済み], cannot_go_on: [差戻] }
state_heading: [状態]
key_heading: [申請番号]
turn: { step: [段階], who: [承認者] }
`
const LENDING = `screen: https://work.example.jp/lending/list
words: { waiting: [Out on loan] }
state_heading: [Status]
key_heading: [Loan no]
turn: { who: [Held by] }
`
const refused = (text: string) => { const r = parseWatchReading(text); assert.equal(r.ok, false, text); return r.ok ? '' : r.problem }

test('two unlike businesses are read by their files alone; a word says the thing it is written under', () => {
  const request = parseWatchReading(REQUEST), lending = parseWatchReading(LENDING)
  assert.ok(request.ok && lending.ok)
  assert.deepEqual(request.reading.means, { waiting: 'waiting', done: 'done', cannot_go_on: 'cannot_go_on' })
  assert.equal(request.reading.screen, undefined)
  assert.deepEqual([lending.reading.screen, lending.reading.turn.who], ['https://work.example.jp/lending/list', ['Held by']])
})

test('without the names of whom it waits for, nothing is read: a step keeps its name when another takes it over', () => {
  for (const turn of ['{ step: [段階] }', '{ only_one: true }']) refused(REQUEST.replace('{ step: [段階], who: [承認者] }', turn))
  refused(REQUEST.replace(/^turn:.*$/m, ''))
})

test('one screen only: no list of pages, and nothing this file does not know', () => {
  refused(`${REQUEST}lists: [https://work.example.jp/list]\n`)
  refused(`${REQUEST}screen: [https://work.example.jp/a, https://work.example.jp/b]\n`)
  refused(`${REQUEST}screen: http://work.example.jp/a\n`)
  // Nor a record's own field names, which the app puts in.
  refused(`${REQUEST}page: url\n`)
  refused(`${REQUEST}means: { waiting: done }\n`)
})

test('the number\'s heading and a word for waiting are a must, and a word is of one of the three only', () => {
  refused(REQUEST.replace(/^key_heading:.*\n/m, ''))
  refused(REQUEST.replace('waiting: [承認待ち], ', ''))
  refused(REQUEST.replace('cannot_go_on:', 'returned:'))
  refused(REQUEST.replace('[差戻]', '[承認待ち]'))
  assert.match(refused(REQUEST.replace(/^state_heading:.*\n/m, '')), /^watch\.yaml .*state_heading/)
  refused(`${REQUEST}# ${'x'.repeat(WATCH_READING_LIMIT)}\n`)
})

test('the fingerprint is of how it is read: one word more is another, the order of the lines is not', () => {
  const of = (text: string) => { const r = parseWatchReading(text); assert.ok(r.ok, text); return watchReadingCanonical(r.reading) }
  assert.equal(of(REQUEST), of(REQUEST.split('\n').filter(Boolean).reverse().join('\n')))
  assert.notEqual(of(REQUEST), of(REQUEST.replace('[承認待ち]', '[承認待ち, 審査中]')))
  assert.notEqual(of(LENDING), of(LENDING.replace('/lending/list', '/lending/all')))
})
