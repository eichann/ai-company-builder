/**
 * How far one job goes through the app's real window: a list taken from a site, put in order, checked once and entered
 * into another site and a sheet. Every stage is written down with what it still lacks (browser-window-harness/
 * sample-stages.ts), and this run is held to that both ways: red when one stopped working, and red when one works that is
 * still written as missing. The table is on the run's page on GitHub. Runs where a window can be made (macOS in CI,
 * `client-tests.mjs` MACOS); never shown. A scripted operator, stood-in applications and fictional sites: it says nothing
 * of how well an AI works, nor of a real site.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SAMPLE_STAGES, stageProblems, stageTable, type StageRun } from './browser-window-harness/sample-stages'
import { runHarness } from './browser-window-harness/run'
import { electronPath, skip } from './real-electron'

type Whole = Record<string, StageRun> | { error: string }
const failed = (r: object): r is { error: string } => 'error' in r

test('the sample goes as far as its list of stages says, no less and no further', { skip }, async () => {
  const { goods, seats, ...ways } = await runHarness<Record<string, Whole | StageRun>>(electronPath(), 'sample-through.ts', 1_200_000)
  const ran: Record<string, StageRun> = {}
  for (const [id, r] of Object.entries(ways)) ran[id] = failed(r) ? { ok: false, saw: r.error } : r as StageRun
  // A stage of the whole works when it does for both subjects.
  for (const [name, whole] of Object.entries({ goods, seats })) {
    if (failed(whole)) { for (const id of ['2', '5a', '7', '10a']) ran[id] = { ok: false, saw: `${name}: ${whole.error}` }; continue }
    for (const [id, r] of Object.entries(whole as Record<string, StageRun>)) if (!ran[id] || ran[id].ok) ran[id] = { ok: r.ok, saw: `${name}: ${r.saw}` }
  }
  const table = stageTable(SAMPLE_STAGES, ran)
  console.log(table)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`)
  assert.deepEqual(stageProblems(SAMPLE_STAGES, ran), [])
})
