/**
 * A business plugin's step started by a time reads a site with nobody there (features/browser/step-site-reads.ts), whole: the
 * run's one tool → the record, with the run's own token → a made-up site → the app's reading → the record's operation. Two
 * sites that share nothing.
 *
 * - the AI gives a Skill and a record, nothing else; the Skill as it is now must still be what was accepted;
 * - asked for several at once, they are read one after another, and only a window a read opened is closed after it;
 * - a site the person has open is not read even when they pressed to let the run start despite it; one they come to is let
 *   go of, and neither is gone back to in the run;
 * - no login costs no run, and is told until the telling arrived; a required value that was not read leaves none to write,
 *   while the AI's reading of a value it could do without leaves only that field out;
 * - a number not yet on the site is an ordinary result; what was asked for and not read is known when the run ends (`left`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import { createCarriedValues } from '../electron/features/browser/carried-values'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { createStepSiteReads, goesOnAlone, SITE_READ_AGAIN_MS, SITE_READS_PER_RUN, SITE_READ_WORDS as W, SITE_WINDOW_AGAIN_MS } from '../electron/features/browser/step-site-reads'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import type { StepSiteRead } from '../../shared/core/step-site-reads'
import { parseBrowserSkillOperation } from '../../shared/core/browser-skill-operation'
import { parseTypeFile } from '../../shared/core/record-types'
import { pointPage, type PointPage } from '../shared/browser-point'
import { MADE_SITES, madeWindow } from './browser-part-sites'

const typeOf = (name: string, fields: string, args: string) => {
  const parsed = parseTypeFile(name, `---
label: ${name}
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
${fields}states: [open]
initial: open
actions:
  note_result: { label: 調べた事を入れる, from: [open], who: [ai], args: { ${args} }, optional: [${args.split(', ').map(a => a.split(':')[0]).join(', ')}] }
---
`)
  assert.ok('definition' in parsed && parsed.definition, JSON.stringify(parsed))
  return parsed.definition
}
const f = (name: string, kind: string, more = '') => `  ${name}: { label: ${name}, kind: ${kind}, source: server${more} }\n`
const TYPES = {
  delivery: typeOf('delivery', f('their_no', 'text') + f('ship_state', 'choice', ', options: [waiting, partly, shipped]') + f('left_on', 'date') + f('pieces', 'number'), 'ship_state: choice, left_on: date, pieces: number'),
  trainee: typeOf('trainee', f('trainee_no', 'text') + f('verdict', 'choice', ', options: [passed, failed]') + f('passed_on', 'date') + f('points', 'number') + f('certificate_no', 'text'), 'verdict: choice, passed_on: date, points: number, certificate_no: text'),
}
const READS: Record<keyof typeof TYPES, StepSiteRead> = {
  delivery: { skill: 'ship-check', site: 'orders.example.test', record: 'delivery', takes: { order_no: 'their_no' }, gives: { shipped_on: 'left_on' } },
  trainee: { skill: 'result-check', site: 'training.example.test', record: 'trainee', takes: { trainee_no: 'trainee_no' } },
}
const COMPANY = 'company-1', CONVERSATION = 'conv-run-1'
type Way = 'free' | 'window-open' | 'need-login' | 'not-listed'

/** Everything but the site's window, the server and the AI is the app's own. */
async function world(type: keyof typeof TYPES, answers: (string | ((page: PointPage) => string))[], over: { key?: string; operation?: (yaml: string) => string; signedOut?: boolean; lent?: boolean; /** How long the operator takes for each answer (ms). */ pace?: number; recordType?: string; onStep?: (w: { person: boolean }) => void } = {}) {
  const made = MADE_SITES[type === 'delivery' ? 'orders' : 'papers']
  const read = READS[type]
  const id = `${type}-abcdef12`
  const { surface } = madeWindow(made, over.signedOut)
  const now = { way: 'free' as Way, person: false, pc: true, on: true, agent: true, closed: 0, opened: 0, /** The window is there (the person's, or one a read opened). */ there: false, told: 'waiting' as 'waiting' | 'told' | 'no', met: 0, since: undefined as number | undefined }
  const materials: unknown[] = [], runs: string[] = [], ends: Array<{ outcome: string; reason?: string }> = [], tokens: string[] = [], writes: Array<Record<string, unknown>> = []
  const record = { id, type: over.recordType ?? type, version: 4, fields: { [Object.values(read.takes)[0]]: over.key ?? made.cases[0].key }, state: 'open' }
  const fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 })
    if (path.endsWith('/me/record-tokens')) { tokens.push(path); return new Response(JSON.stringify({ success: true, data: { token: `acb_rec_co.${'a'.repeat(64)}`, tokenId: 'tok-1', scope: 'act', expiresAt: 'x' } }), { status: 201 }) }
    if (path === '/api/records-ai/types') return json({ types: Object.values(TYPES).map(definition => ({ definition })) })
    if (path === '/api/records-ai/plugins') return json({ plugins: [] })
    if (init.method === 'POST') { writes.push((JSON.parse(init.body as string) as { args: Record<string, unknown> }).args); return json({ record, entry: { version: 5, changes: [] } }) }
    return json({ record })
  }) as unknown as typeof globalThis.fetch
  const operation = parseBrowserSkillOperation((over.operation ?? (y => y))(made.operation))
  assert.ok(operation.ok, JSON.stringify(operation))
  let at = 0
  const operator: PreviewOperator = {
    model: 'm', async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) {
      materials.push(job.material)
      over.onStep?.(now)
      if (now.person) await new Promise<void>(resolve => job.signal.addEventListener('abort', () => resolve(), { once: true }))
      if (over.pace) await new Promise(r => setTimeout(r, over.pace))
      const a = answers[at++] ?? '{"do":"stop","why":"blocked","unread":[]}'
      return { ok: true, text: typeof a === 'string' ? a : a(pointPage(await surface.words!() as never)) }
    },
  }
  const carried = createCarriedValues({ first: 1 })
  const busyWindows = new Set<string>()
  const reads = createStepSiteReads({
    browse: {
      aiSwitch: () => now.on, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false, busyWindows, carried,
      window: () => surface, loginAsk: () => { throw new Error('nobody is there to press it') }, openWindow: async () => {
        if (now.there) return { kind: 'open' }
        now.opened++; now.there = true
        return { kind: 'opened' }
      }, registered: (_c, host) => host === made.host, operator: () => (now.agent ? operator : null), cliPath: () => '/bin/claude', parentEnv: () => ({}),
      api: {
        async runStart(_c, { host }) { runs.push(host); return { kind: 'ok', value: { runId: `bo_${'a'.repeat(32)}`, leaseMs: 120_000 } } },
        async runContinue() { return { kind: 'ok', value: { leaseMs: 120_000 } } }, async runFinish(_c, _id, body) { ends.push(body); return { kind: 'ok', value: {} } },
      },
    },
    // As the controller answers: a window that is there and was not left by finished work is in use.
    windows: {
      siteForRun: () => (now.there ? 'window-open' : now.way), personAt: (_c, _h, since) => { now.since = since; return now.person },
      letGo: () => { now.closed++; now.there = false }, loginMet: () => { now.met++ },
    },
    loginWaits: { settled: () => now.told },
    pcUsable: async () => now.pc, agent: () => 'claude-code', skill: async (_c, name) => (name === read.skill ? { operation: operation.value, steps: made.steps } : 'absent'),
  })
  const records = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['better-auth.session_token=SECRET.sig'], fetch })
  const access = await records.openTurn(COMPANY, { conversationId: CONVERSATION, agent: 'claude-code', scope: 'act' })
  const site = reads.toolOf({ companyId: COMPANY, conversationId: CONVERSATION, reads: [read], ...(over.lent ? { lent: new Set([made.host]) } : {}) })
  const tools = (await createRecordTools(access!, new AbortController().signal, {
    companyId: COMPANY, conversationId: CONVERSATION, toolProviders: [site.tool],
    carriedValue: n => carried.find({ userId: 'u-1', companyId: COMPANY, conversationId: CONVERSATION }, n),
  }))!
  return {
    now, reads, read, id, left: site.left, materials, runs, ends, tokens, writes, busyWindows,
    ask: (args: Record<string, unknown> = { skill: read.skill, record: id }) => tools.execute('site_read', args),
    put: async (args: Record<string, unknown>) => (JSON.parse(await tools.execute(`${type}__note_result`, { id, expectedVersion: 4, ...args })) as { error?: string }).error,
  }
}
const go = (path: string) => JSON.stringify({ do: 'go', path })
const DONE = JSON.stringify({ do: 'done', result: '読みました', unread: [] })
const points = (...where: Array<[onLine: string, words: string] | null>) => (page: PointPage) => JSON.stringify({
  answers: where.map((w, i) => ({ item: i + 1, line: w ? page.lines.findIndex(l => (l.cells ?? [l.text]).includes(w[0])) + 1 : null, words: w?.[1] ?? '', altered: false })),
})
const ORDER = [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3'])]

test('an order: read by the run\'s own token, into the fields the step says; the window is given up after', async () => {
  const w = await world('delivery', ORDER)
  const words = await w.ask()
  assert.match(words, /<<読んだ値2>>「出荷日」：2026-12-20（欄 left_on に入れる）/)
  assert.doesNotMatch(words, /カード|42/)
  assert.equal(await w.put({ ship_state: '<<読んだ値1>>', left_on: '<<読んだ値2>>', pieces: '<<読んだ値3>>' }), undefined)
  assert.deepEqual(w.writes, [{ ship_state: 'shipped', left_on: '2026-12-20', pieces: 3 }])
  assert.deepEqual([w.tokens.length, w.runs, w.now.closed], [1, ['orders.example.test'], 1])
  assert.match(JSON.stringify(w.materials[0]), /注文番号：42/)
})

test('a training result on another site, nothing renamed: the certificate\'s number goes in and is never said', async () => {
  const w = await world('trainee', [go('/results/8'), DONE, points(['判定', '合格'], ['修了日', '2026年11月6日'], ['得点', '100'], ['修了証番号', '00915'])], { key: 'T-0114' })
  assert.doesNotMatch(await w.ask(), /00915|T-0114|合格/)
  assert.equal(await w.put({ verdict: '<<読んだ値1>>', certificate_no: '<<読んだ値4>>' }), undefined)
  assert.deepEqual(w.writes, [{ verdict: 'passed', certificate_no: '00915' }])
})

test('the AI gives a Skill and a record alone: a site, a task, a field, another Skill or another type opens nothing', async () => {
  const w = await world('delivery', [])
  const own = { skill: 'ship-check', record: 'delivery-abcdef12' }
  for (const args of [{ ...own, site: 'orders.example.test' }, { ...own, task: '全部見て' }, { ...own, with: { order_no: 'title' } }, { ...own, skill: 'result-check' }, { ...own, record: 'trainee-abcdef12' }, { skill: 'ship-check' }]) {
    const said = await w.ask(args)
    assert.ok(said === W.badAsk([w.read]) || JSON.parse(said).error, said)
  }
  assert.deepEqual([w.runs, w.now.opened], [[], 0])
  // A record that says another type of itself than its id does.
  const other = await world('delivery', ORDER, { recordType: 'trainee' })
  assert.match(await other.ask(), /記録を読めませんでした/)
  assert.deepEqual(other.runs, [])
})

test('the Skill changed since: another site, or one more thing handed over (one it could do without too), reads nothing; its other words may change', async () => {
  const site = await world('delivery', ORDER, { operation: y => y.replace('site: orders', 'site: elsewhere') })
  assert.ok((await site.ask()).startsWith(W.changed.site))
  const takes = await world('delivery', ORDER, { operation: y => y.replace('takes: { ', 'takes: { memo: { label: メモ, kind: text, required: false }, ') })
  assert.ok((await takes.ask()).startsWith(W.changed.takes))
  assert.deepEqual([site.runs, takes.runs, site.materials, takes.materials], [[], [], [], []])
  const words = await world('delivery', ORDER, { operation: y => y.replace('label: 出荷の状況を調べる', 'label: 出荷を見る') })
  assert.match(await words.ask(), /読んだ値1/)
})

test('a value the Skill requires was not read for certain: the others are not handed on either', async () => {
  const w = await world('delivery', [go('/orders?page=1'), DONE, points(['5009', '保留中'], null, ['5009', '5'])], { key: '5009' })
  const words = await w.ask()
  assert.equal(words, W.notWhole(['出荷の状態']))
  assert.doesNotMatch(words, /読んだ値/)
  // Nor is one held under a number the AI could guess.
  for (const n of [1, 2, 3]) assert.ok(await w.put({ pieces: `<<読んだ値${n}>>` }), String(n))
  assert.deepEqual(w.writes, [])
})

test('the site is in use by the person: not begun on, and not gone back to in this run', async () => {
  const w = await world('delivery', ORDER)
  w.now.way = 'window-open'
  assert.equal(await w.ask(), W.personHere)
  w.now.way = 'free'
  assert.equal(await w.ask(), W.personHere)
  assert.deepEqual([w.runs, w.now.opened], [[], 0])
})

test('the person comes to the window meanwhile: the AI\'s step ends at once, nothing is read, and the run stays away', async () => {
  const w = await world('delivery', ORDER, { onStep: now => { now.person = true } })
  const began = Date.now()
  assert.equal(await w.ask(), W.personHere)
  assert.ok(Date.now() - began < 5_000)
  w.now.person = false
  assert.equal(await w.ask(), W.personHere)
  assert.equal(w.runs.length, 1)
})

test('signed out on the way: said, ended as a login that is needed (which the person is told of), and the run stays away', async () => {
  const w = await world('delivery', [], { signedOut: true })
  assert.equal(await w.ask(), W.needLogin)
  assert.equal(w.ends[0].reason, 'need-login')
  assert.equal(await w.ask(), W.needLogin)
  assert.equal(w.runs.length, 1)
})

test('a run reads so many records at most, and a call that opens nothing is none of them', async () => {
  const w = await world('delivery', Array.from({ length: SITE_READS_PER_RUN }, () => ORDER).flat())
  await w.ask({ skill: 'ship-check' })
  for (let i = 0; i < SITE_READS_PER_RUN; i++) assert.match(await w.ask(), /読んだ値/)
  assert.equal(await w.ask(), W.tooMany)
  assert.equal(w.runs.length, SITE_READS_PER_RUN)
})

test('before the run is taken: free = now; in use, held by another run or off the list = later, and nothing is opened', async () => {
  const w = await world('delivery', [])
  assert.equal(await w.reads.wait(COMPANY, [w.read]), null)
  const host = 'orders.example.test'
  // Which site, and what the person could do about it.
  w.now.way = 'window-open'
  assert.deepEqual(await w.reads.wait(COMPANY, [w.read]), { retryAfterMs: SITE_WINDOW_AGAIN_MS, waits: { host, for: 'window' } })
  assert.equal(await w.reads.wait(COMPANY, [w.read], new Set([host])), null, 'they pressed to let this run start despite it')
  assert.ok(await w.reads.wait(COMPANY, [w.read], new Set(['training.example.test'])), 'another site\'s press is not this one\'s')
  w.now.way = 'not-listed'
  assert.deepEqual(await w.reads.wait(COMPANY, [w.read], new Set([host])), { retryAfterMs: SITE_READ_AGAIN_MS, waits: { host, for: 'not-listed' } })
  w.now.way = 'free'
  w.busyWindows.add(`${COMPANY}\0${host}`)
  assert.deepEqual(await w.reads.wait(COMPANY, [w.read]), { retryAfterMs: SITE_WINDOW_AGAIN_MS })
  w.now.way = 'window-open'
  assert.deepEqual(await w.reads.wait(COMPANY, [w.read], new Set([host])), { retryAfterMs: SITE_WINDOW_AGAIN_MS }, 'an AI at work there: not the person\'s to give')
  assert.deepEqual([w.runs, w.now.opened], [[], 0])
})

test('no login: later, and the person is told until the telling arrived — then not again until the login is there', async () => {
  const w = await world('delivery', [])
  w.now.way = 'need-login'
  const waiting = { retryAfterMs: SITE_READ_AGAIN_MS, waits: { host: 'orders.example.test', for: 'login' } }
  for (const told of ['waiting', 'told', 'told'] as const) { w.now.told = told; assert.deepEqual(await w.reads.wait(COMPANY, [w.read]), waiting) }
  assert.deepEqual(w.ends.map(e => [e.outcome, e.reason]), [['stopped', 'need-login']])
  w.now.way = 'free'
  assert.equal(await w.reads.wait(COMPANY, [w.read]), null)
  w.now.way = 'need-login'
  await w.reads.wait(COMPANY, [w.read])
  assert.equal(w.ends.length, 2)
  // It never arrived (nobody was asked, or the server was not reached): told anew.
  w.now.told = 'no'
  await w.reads.wait(COMPANY, [w.read])
  assert.equal(w.ends.length, 3)
})

test('asked for several at once: one after another, each read whole, and the window each opened is closed after it', async () => {
  for (const [n, apart] of [[2, 0], [3, 0], [2, 60]] as const) {
    const w = await world('delivery', Array.from({ length: n }, () => ORDER).flat(), { pace: 40 })
    // The others are asked for while the first is still being read.
    const said = await Promise.all(Array.from({ length: n }, async (_, i) => { if (i * apart > 0) await new Promise(r => setTimeout(r, i * apart)); return w.ask() }))
    for (const words of said) assert.match(words, /<<読んだ値\d+>>「出荷日」/, `${n} / ${apart}: ${words}`)
    assert.deepEqual([w.runs.length, w.now.opened, w.now.closed, w.left()], [n, n, n, null])
  }
})

test('a consultation\'s AI works in the site\'s window: said as what it is, its window is not closed, and it is read once that ended', async () => {
  const w = await world('delivery', ORDER)
  w.now.there = true
  w.busyWindows.add(`${COMPANY}\0orders.example.test`)
  assert.equal(await w.ask(), W.busy)
  assert.deepEqual([w.runs, w.now.closed, w.left()], [[], 0, 'unread'])
  w.busyWindows.clear()
  w.now.there = false
  assert.match(await w.ask(), /読んだ値/)
  assert.equal(w.left(), null)
})

test('a window they let the run start despite is still not read while it is open; once none is there, what they do from the press on counts', async () => {
  const w = await world('delivery', ORDER, { lent: true })
  w.now.there = true
  assert.equal(await w.ask(), W.personHere)
  w.now.there = false
  assert.equal(await w.ask(), W.personHere, 'not gone back to in this run')
  assert.deepEqual([w.runs, w.now.opened, w.now.closed, w.left()], [[], 0, 0, 'unread'])

  const free = await world('delivery', ORDER, { lent: true })
  const before = Date.now()
  assert.match(await free.ask(), /読んだ値/)
  assert.ok(free.now.since !== undefined && free.now.since <= before, 'what counts is what they did from the press on')
})

test('what the run asked for and did not read is known at its end: a login that is gone by its name, anything else as not read', async () => {
  const none = await world('delivery', [])
  assert.equal(none.left(), null)
  await none.ask({ skill: 'ship-check' })
  assert.equal(none.left(), null, 'a call of another shape asked for no record')
  const out = await world('delivery', [], { signedOut: true })
  await out.ask()
  assert.deepEqual([out.left(), out.now.met], ['signed-out', 1])
  const lacks = await world('delivery', [go('/orders?page=1'), DONE, points(['5009', '保留中'], null, ['5009', '5'])], { key: '5009' })
  await lacks.ask()
  assert.deepEqual([lacks.left(), lacks.now.met], ['unread', 0])
})

test('a value it could do without was not read: the others go in, and which field to leave is said', async () => {
  const w = await world('delivery', [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], null)])
  const words = await w.ask()
  assert.ok(words.endsWith(W.partly(['個数'])), words)
  assert.equal(w.left(), null)
})

// Nobody is there to see a mark (`byAi`): whether a page says it as the Skill does decides what becomes of the value.
/** The operator's own word for what a choice it points at means, as it gives it where the words are not the Skill's. */
const meant = (path: string, ...where: Parameters<typeof points>) => [go(path), DONE, (page: PointPage) => points(...where)(page).replace('"altered":false}', '"altered":false,"means":"shipped"}')]

test('read where the page is written another way than the Skill says: with nobody there it is not read, and what can be put right in the Skill is said', async () => {
  const w = await world('delivery', meant('/orders?page=1', ['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3']), { operation: y => y.replace('heading: [出荷状況]', 'heading: [配送]') })
  assert.equal(await w.ask(), `${W.notWhole(['出荷の状態'])}\n${W.otherwiseWords(['出荷の状態'])}`)
  assert.equal(w.left(), 'unread')
  assert.deepEqual(w.writes, [])
  assert.deepEqual([{}, { byAi: 'whole' as const }, { byAi: 'part' as const }].map(goesOnAlone), [true, false, false])
})

test('something else is written beside it: not passed on — none to write when it is required, the others alone when it is not', async () => {
  // The company's word is 「出荷」; the page says 「出荷済み」.
  const only = (y: string) => y.replace('shipped: [出荷済み]', 'shipped: [出荷]')
  const operator = meant('/orders?page=1', ['42', '出荷'], ['42', '2026/12/20'], ['42', '3'])
  const must = await world('delivery', operator, { operation: only })
  assert.equal(await must.ask(), `${W.notWhole(['出荷の状態'])}\n${W.otherwiseValue(['出荷の状態'])}`)
  const may = await world('delivery', operator, { operation: y => only(y).replace('kind: choice, required: true', 'kind: choice').replace('出荷日, kind: date', '出荷日, kind: date, required: true') })
  const words = await may.ask()
  assert.ok(words.includes(W.partly(['出荷の状態'])) && words.includes(W.otherwiseValue(['出荷の状態'])) && !words.includes('（欄 ship_state に入れる）'), words)
  assert.match(words, /「出荷日」/)
  assert.match(words, /出荷の状態は変えていません/)
  assert.deepEqual([must.left(), may.left()], ['unread', null])
})

test('a value written in another form is not wording guidance though it is the whole of its place', async () => {
  const w = await world('trainee', [go('/search?q=T-0123'), JSON.stringify({ do: 'click', ref: 2 }), DONE, points(['判定', '合格'], ['修了日', '2026年11月12日'], ['得点', '90'], ['修了証番号', 'No.1042'])], { key: 'T-0123' })
  const words = await w.ask()
  assert.ok(words.includes(W.otherwiseValue(['修了証の番号'])), words)
  assert.ok(!words.includes(W.otherwiseWords(['修了証の番号'])), words)
  assert.ok(!words.includes('（欄 certificate_no に入れる）'), words)
  assert.equal(w.left(), null)
})

test('a number not yet on the site is an ordinary result: a record read lets the run end done', async () => {
  const missing = JSON.stringify({ do: 'stop', why: 'not-found', unread: [] })
  const w = await world('delivery', [missing, missing, ...ORDER])
  const other = { skill: w.read.skill, record: 'delivery-bcdef123' }
  const first = await w.ask()
  assert.equal(first, W.notFound)
  assert.match(first, /まだ載っていません/)
  assert.equal(await w.ask(other), W.notFound)
  assert.equal(w.left(), 'not-found-only', 'only once every record tried was so does a person look')
  assert.match(await w.ask(), /読んだ値/)
  assert.equal(w.left(), null, 'one read later is the record\'s latest answer')
})

test('two things on the site have the number: said as that, not as a thing that was not found', async () => {
  const w = await world('delivery', [JSON.stringify({ do: 'stop', why: 'need-person', unread: [], twice: true })])
  assert.equal(await w.ask(), W.twice)
  assert.match(W.twice, /同じ番号の行が2つ/)
  assert.equal(w.left(), 'unread')
})

test('only a PC and an AI that can read a site take such a step', async () => {
  const w = await world('delivery', [])
  assert.equal(await w.reads.able(COMPANY), true)
  for (const [off, back] of [[{ pc: false }, { pc: true }], [{ on: false }, { on: true }], [{ agent: false }, { agent: true }]]) {
    Object.assign(w.now, off)
    assert.equal(await w.reads.able(COMPANY), false, JSON.stringify(off))
    Object.assign(w.now, back)
  }
})
