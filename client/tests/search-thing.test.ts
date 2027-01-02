/**
 * The search of a reminder's thing on a site (features/browser/search-thing.ts), whole but for the AI and the window: the
 * read task → the page it stopped on → one pointing step → the app's reading. A made-up site.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_RUN_BUDGETS } from '../../shared/core/browser-run-budget'
import { LOOK_FRESH_MS, LOOK_SEARCH_MS } from '../../shared/core/entrusted-reminders'
import { createBrowserContext } from '../electron/features/browser/context'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { createThingSearch } from '../electron/features/browser/search-thing'
import { pointPage, type PointPage } from '../shared/browser-point'
import { MADE_SITES, madeWindow } from './browser-part-sites'

const made = MADE_SITES.orders
const go = JSON.stringify({ do: 'go', path: '/orders?page=1' })
const DONE = JSON.stringify({ do: 'done', result: '見つけました', unread: [] })
const shipped = (page: PointPage) => JSON.stringify({ state: { line: page.lines.findIndex(l => (l.cells ?? []).includes('42')) + 1, words: '出荷済み', means: 'done' }, waitingFor: [], askedBy: null })

function world(answers: Array<string | ((page: PointPage) => string)> = [go, DONE, shipped], signedOut = false, timed?: { now(): number; operateMs: number; steps?: number; step(job: { prompt?: string; timeoutMs: number }): void }) {
  const { surface } = madeWindow(made, signedOut)
  const now = { met: 0, way: 'free' as 'free' | 'window-open' | 'need-login', person: false, on: true, opened: 0, closed: 0, there: false }
  const materials: string[] = [], prompts: Array<string | undefined> = [], runs: string[] = []
  let at = 0
  const operator: PreviewOperator = {
    model: 'm', async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) {
      materials.push(JSON.stringify(job.material)); prompts.push(job.prompt)
      timed?.step(job as { prompt?: string; timeoutMs: number })
      const a = answers[at++] ?? '{"do":"stop","why":"blocked","unread":[]}'
      return { ok: true, text: typeof a === 'string' ? a : a(pointPage(await surface.words!() as never)) }
    },
  }
  const search = createThingSearch({
    browse: {
      aiSwitch: () => now.on, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false, busyWindows: new Set<string>(),
      ...(timed ? { now: timed.now } : {}),
      window: () => surface, openWindow: async () => { if (now.there) return { kind: 'open' }; now.opened++; now.there = true; return { kind: 'opened' } },
      registered: (_c, host) => host === made.host, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}),
      api: {
        async runStart(_c, { host }) { runs.push(host); return { kind: 'ok', value: { runId: `bo_${'a'.repeat(32)}`, leaseMs: 120_000, ...(timed ? { budget: 'standard', steps: timed.steps ?? 60, operateMs: timed.operateMs } : {}) } } },
        async runContinue() { return { kind: 'ok', value: { leaseMs: 120_000 } } }, async runFinish() { return { kind: 'ok', value: {} } },
      },
    },
    windows: { siteForRun: () => (now.there ? 'window-open' : now.way), personAt: () => now.person, letGo: () => { now.closed++; now.there = false }, loginMet: () => { now.met++; now.way = 'need-login' } },
  })
  const ask = (asked = false, number = '42') => search.search({ companyId: 'co', host: made.host, number, asked, signal: new AbortController().signal })
  const find = (asked = false) => search.find({ companyId: 'co', host: made.host, asked, signal: new AbortController().signal, key: 'k', prompt: 'watch', task: () => 't', material: () => ({}), read: () => ({ kind: 'unsure' as const }) })
  return { now, ask, find, materials, prompts, runs }
}

test('found: read by the app off the page the AI stopped on, and the window it opened is closed', async () => {
  const w = world()
  assert.deepEqual(await w.ask(), { kind: 'read', state: '出荷済み', askedBy: null, standing: { is: 'done', said: '出荷済み' } })
  assert.deepEqual([w.prompts.at(-1), w.runs, w.now.opened, w.now.closed], ['chase', [made.host], 1, 1])
  assert.match(w.materials[0], /番号「42」/)
})

test('not found is 「分からない」, and where it was found before is handed on the next time', async () => {
  assert.deepEqual(await world([DONE, '{"state":null}']).ask(), { kind: 'unsure' })
  const w = world([go, DONE, shipped, DONE, '{"state":null}'])
  await w.ask()
  await w.ask()
  assert.doesNotMatch(w.materials[0], /前はこのアドレス/)
  assert.match(w.materials[3], /前はこのアドレスで見つかった（違うこともある）：\/orders/)
})

test('with nobody asking, the person’s open window is not gone to; asked in front of the PC, it is used and left open', async () => {
  const w = world()
  w.now.way = 'window-open'
  assert.deepEqual(await w.ask(false), { kind: 'not-looked', why: 'window-open' })
  assert.deepEqual([w.runs, w.materials], [[], []])
  const theirs = world()
  theirs.now.there = true
  assert.equal((await theirs.ask(true)).kind, 'read')
  assert.equal(theirs.now.closed, 0)
})

test('one who comes to the window while nobody asked ends the search: nothing read is handed on', async () => {
  const w = world()
  w.now.person = true
  assert.deepEqual(await w.ask(false), { kind: 'not-looked', why: 'window-open' })
})

test('only a look that opened nothing says so: a run that was made may not be tried again the next minute', async () => {
  const closed = world()
  closed.now.way = 'window-open'
  assert.deepEqual(await closed.find(), { kind: 'not-looked', why: 'window-open', unopened: true })
  // Someone came while it ran: a run was made.
  const ran = world()
  ran.now.person = true
  assert.deepEqual(await ran.find(), { kind: 'not-looked', why: 'window-open' })
})

test('switched off, or a site the company does not allow: nothing is started', async () => {
  const w = world()
  w.now.on = false
  assert.deepEqual(await w.ask(), { kind: 'not-looked', why: 'not-allowed' })
  assert.deepEqual(w.runs, [])
})

test('with nobody asking, a site that asked for a login is not gone to again until the member came back', async () => {
  const w = world([], true)
  assert.deepEqual(await w.ask(false), { kind: 'not-looked', why: 'need-login' })
  assert.deepEqual([w.now.met, w.runs.length], [1, 1])
  w.now.there = false
  assert.deepEqual(await w.ask(false), { kind: 'not-looked', why: 'need-login' })
  assert.deepEqual([w.runs.length, w.now.opened], [1, 1])
})

test('a search nobody is waiting for is cut well before its answer would be too old; one the member asked for keeps the whole run', async () => {
  for (const [asked, left] of [[false, 30_000], [true, 90_000]] as const) {
    let clock = 0
    const pointing: number[] = []
    const w = world([() => { clock = LOOK_SEARCH_MS - 30_000; return go }, DONE, shipped], false, {
      now: () => clock, operateMs: BROWSER_RUN_BUDGETS.standard.operateMs, step: job => { if (job.prompt === 'chase') pointing.push(job.timeoutMs) },
    })
    await w.ask(asked)
    assert.deepEqual(pointing, [left], `asked: ${asked}`)
  }
  assert.ok(LOOK_SEARCH_MS <= LOOK_FRESH_MS - 2 * 60_000, 'room to open the window, answer and send')
})

test('a search nobody waits for that runs out of time or of steps is a search that read nothing, not one to try the next minute', async () => {
  for (const [why, operateMs, steps] of [['time', 60_000, 60], ['steps', BROWSER_RUN_BUDGETS.standard.operateMs, 1]] as const) {
    let clock = 0
    const w = world([() => { if (why === 'time') clock = operateMs + 1; return go }, go, go], false, { now: () => clock, operateMs, steps, step: () => {} })
    assert.deepEqual(await w.ask(), { kind: 'unsure' }, why)
    assert.equal(w.runs.length, 1)
  }
})
