/**
 * The words a site's work ends in (shared/core/browser-result.ts), shared by steps, business plugins and notices:
 * - a person's turn always says why, and a word that waits for nobody never does;
 * - the counts are of every row, once: parts that do not come to the whole are no result;
 * - what is not exactly a result is none, never the nearest one (an unknown word would otherwise pass for `done`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_RESULTS, BROWSER_WAITS, countBrowserRows, readBrowserResult, type BrowserResult } from '../../shared/core/browser-result'

test('the names business plugins and stored lists keep: added to, never renamed', () => {
  for (const name of ['done', 'already', 'refused', 'unknown', 'person', 'partial', 'absent', 'failed']) assert.ok((BROWSER_RESULTS as readonly string[]).includes(name), name)
  for (const name of ['sign_in', 'person_verification', 'missing_fact', 'permission', 'ambiguous_target', 'unknown_write']) assert.ok((BROWSER_WAITS as readonly string[]).includes(name), name)
})

test('every pair of a result and a reason: a person\'s turn needs one, unknown and partial may have one, the rest never', () => {
  for (const result of BROWSER_RESULTS) {
    const may = result === 'unknown' || result === 'partial'
    assert.equal(readBrowserResult({ result }) !== null, result !== 'person', result)
    for (const wait of BROWSER_WAITS) assert.equal(readBrowserResult({ result, wait }) !== null, may || result === 'person', `${result} ${wait}`)
  }
})

test('32 of 50 are in and the sign-in ran out: the whole, the reason and the rows, read back as they were said', () => {
  const said: BrowserResult = { result: 'partial', wait: 'sign_in', counts: countBrowserRows([...Array(32).fill('done'), 'left_out', ...Array(17).fill('not_yet')]) }
  assert.deepEqual(said.counts, { done: 32, already: 0, refused: 0, unknown: 0, person: 0, absent: 0, failed: 0, left_out: 1, not_yet: 17, total: 50 })
  assert.deepEqual(readBrowserResult(JSON.parse(JSON.stringify(said))), said)
})

test('counts that do not come to the whole, miss a part or hold no whole number are no result', () => {
  const counts = countBrowserRows(['done', 'unknown'])
  const missing = Object.fromEntries(Object.entries(counts).filter(([k]) => k !== 'unknown'))
  for (const bad of [{ ...counts, total: 3 }, missing, { ...counts, done: -1, unknown: 3 }, { ...counts, done: 0.5, unknown: 1.5 }, { ...counts, done: '1' }, { ...counts, name: 0 }, [], null]) {
    assert.equal(readBrowserResult({ result: 'partial', counts: bad }), null, JSON.stringify(bad))
  }
})

test('anything else is no result', () => {
  for (const bad of [null, 'done', [], {}, { result: 'ok' }, { result: 'Done' }, { result: 'toString' }, { result: 'person', wait: 'login' }, { result: 'partial', wait: null }, { result: 'done', line: 'text of the page' }]) {
    assert.equal(readBrowserResult(bad), null, JSON.stringify(bad))
  }
})

/** What the type itself refuses (typecheck fails when one of these becomes possible). */
export const refusedByType = (): BrowserResult[] => [
  // @ts-expect-error a person's turn without a reason
  { result: 'person' },
  // @ts-expect-error a reason to wait beside a word that waits for nobody
  { result: 'done', wait: 'permission' },
]
