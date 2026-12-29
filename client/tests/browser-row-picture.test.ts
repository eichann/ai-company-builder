/** A row's picture (shared/browser-row-picture.ts): what was read off it must be in its own words; the answer that asks for one. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readRowPlace, rowSays } from '../shared/browser-row-picture'
import { parseBrowseAnswer, readBrowserPageSnapshot } from '../shared/browser-browse'

test('the day and the amount read off a row are in the row, each as a whole', () => {
  const row = '2026/12/3\tみほん商店\t１，２００円'
  assert.ok(rowSays(row, { date: '2026-12-03', amount: 1200 }))
  for (const text of ['12月3日 1,200', '12/3 ¥1200']) assert.ok(rowSays(text, { date: '2026-12-03', amount: 1200 }), text)
  for (const claim of [{ date: '2026-12-04', amount: null }, { date: '2025-12-03', amount: null }, { date: null, amount: 200 }, { date: null, amount: 12 }, { date: null, amount: 2026 }, { date: '2026-12-03', amount: 1300 }, { date: null, amount: null }]) assert.equal(rowSays(row, claim), false, JSON.stringify(claim))
})

test('a row is taken only with everything to be covered known', () => {
  const whole = { view: [800, 600], box: [0, 0, 600, 40], text: 'a', hidden: [{ whole: false, names: ['暗証番号'], box: [1, 1, 50, 20] }, { whole: false, names: ['個数'], box: [60, 1, 50, 20] }] }
  assert.deepEqual(readRowPlace(JSON.stringify(whole))?.covers, [[1, 1, 50, 20]])
  for (const bad of [{ ...whole, hidden: undefined }, { ...whole, box: [0, 0] }, { no: 'covered' }, null]) assert.equal(readRowPlace(JSON.stringify(bad)), null)
})

test('the answer names the row by one of the two, and says what was read off it', () => {
  const snapshot = readBrowserPageSnapshot(JSON.stringify({ address: 'https://op.test/', title: 't', text: 'x', truncated: false, elements: [{ ref: 1, role: 'link', name: '明細' }] }), 'op.test')!
  const read = (more: object) => parseBrowseAnswer(JSON.stringify({ do: 'keep_row', ...more }), { snapshot, items: 0 })
  assert.ok('answer' in read({ ref: 1, amount: 1200 }))
  assert.ok('answer' in read({ words: 'みほん商店', date: '2026-12-03' }))
  for (const bad of [{ amount: 1 }, { ref: 1, words: 'a', amount: 1 }, { ref: 9, amount: 1 }, { ref: 1 }, { ref: 1, date: '12/3' }, { words: ' ', amount: 1 }]) assert.ok('problem' in read(bad), JSON.stringify(bad))
})
