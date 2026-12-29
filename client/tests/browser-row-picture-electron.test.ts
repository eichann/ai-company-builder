/**
 * A picture of one row through the app's real window (tests/browser-window-harness/row.ts): that row and no other, its secret
 * covered. A fictional page. Runs where a window can be made (`client-tests.mjs`); never shown.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { runHarness } from './browser-window-harness/run'
import { electronPath, skip } from './real-electron'

interface Seen { text: string; width: number; height: number; colours: string[]; jpeg: boolean }
let rows: { first: Seen | null; secret: Seen | null; two: Seen | null; none: Seen | null; covered: Seen | null }
before(async () => { if (!skip) ({ rows } = await runHarness<{ rows: typeof rows }>(electronPath(), 'row.ts', 180_000)) })

test('the picture is a JPEG of the named row alone, though it was off the screen', { skip }, () => {
  const { first } = rows
  assert.ok(first, JSON.stringify(rows))
  assert.equal(first.jpeg, true)
  assert.ok(first.height / first.width < 0.1, JSON.stringify(first))
  assert.deepEqual(first.colours, ['1,0,0', '1,0,0', '1,0,0'], 'no edge of the next row')
  assert.match(first.text, /みほん商店/); assert.doesNotMatch(first.text, /となりの行/)
})

test('a password field in the row is covered; a row something lies over, and words that name two rows or none, take nothing', { skip }, () => {
  assert.ok(rows.secret, JSON.stringify(rows))
  assert.equal(rows.secret.colours[0], '0,0,0', 'the cover\'s grey, not the field\'s red')
  assert.equal(rows.two, null)
  assert.equal(rows.none, null)
  assert.equal(rows.covered, null)
})
