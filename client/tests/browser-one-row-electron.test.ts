/**
 * One row through the app's real window, from the page it stands on to the page it goes into, and asked for twice
 * (tests/browser-window-harness/one-row.ts). A scripted AI, stood-in applications and a fictional site: it says nothing of
 * how well an AI works, nor of a real site. Runs where a window can be made (`client-tests.mjs`); never shown.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { runHarness } from './browser-window-harness/run'
import { electronPath, skip } from './real-electron'

interface Read { values: Array<{ label: string; text: string }>; words: string }
interface Row {
  error?: string; from: Read; back: Read
  written: { atPress: number | null; phase: string; states: string[]; presses: number; site: string[] }
  again: { phase: string; states: string[]; presses: number; site: number }
}
let row: Row
const READ = [{ label: '品番', text: 'R-1042' }, { label: '金額', text: '12000' }]

before(async () => { if (!skip) ({ row } = await runHarness<{ row: Row }>(electronPath(), 'one-row.ts', 300_000)) })

test('a row read off a page is entered once, after the member\'s press, and reads the same where it was entered', { skip }, () => {
  assert.equal(row.error, undefined, row.error)
  const all = JSON.stringify(row)
  assert.deepEqual(row.from.values, READ, all)
  assert.deepEqual([row.written.atPress, row.written.presses, row.written.phase, row.written.states], [0, 1, 'finished', ['done']], all)
  assert.deepEqual(row.written.site.map(b => new URLSearchParams(b)).map(f => ['nm', 'plc', 'amt'].map(k => f.get(k))), [['R-1042', '会議室', '12000']])
  assert.deepEqual(row.back.values, READ, all)
})

test('the same request again enters nothing: the site still has the one row', { skip }, () => {
  assert.equal(row.error, undefined, row.error)
  assert.deepEqual([row.again.site, row.again.presses], [1, 1], JSON.stringify(row.again))
})
