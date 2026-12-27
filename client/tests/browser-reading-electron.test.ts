/**
 * What the AI that reads a page for the person is given, through the app's real window (tests/browser-window-harness/
 * reading.ts): the words and the picture are of the page the run ended on, not of the one it started on nor of one half
 * drawn. A scripted operator and a fictional site. Runs where a window can be made (`client-tests.mjs`); never shown.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { runHarness } from './browser-window-harness/run'
import { READING_CASES } from './browser-window-harness/reading-pages'
import { electronPath, skip } from './real-electron'

interface Reading { id: string; words: string; lines: string | null; middle: string | null; ground: string | null; at: string | null; pictured: boolean }
let readings: Reading[]
before(async () => { if (!skip) ({ readings } = await runHarness<{ readings: Reading[] }>(electronPath(), 'reading.ts', 180_000)) })

test('the reading is given the words and the picture of the page the run ended on, and the card keeps that picture', { skip }, () => {
  assert.equal(readings.length, READING_CASES.length, JSON.stringify(readings))
  for (const [i, c] of READING_CASES.entries()) {
    const r = readings[i]
    const all = JSON.stringify(r)
    assert.equal(r.at, `https://op.test/reading/${c.id}`, all)
    assert.ok(r.lines?.includes(c.words), all)
    assert.equal(r.middle, c.colour, all)
    assert.equal(r.pictured, true, all)
    assert.ok(!r.words.includes('音楽室'), all)
  }
})
