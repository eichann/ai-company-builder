/**
 * A company's Skill read into one record (`browser_browse` with `part`; features/browser/part.ts, shared/browser-part-read.ts),
 * whole: the tool → the record's own number → the made-up site → the app's own reading → the record's operation. Two sites
 * that share nothing (a list over two pages; a search and a page each) and two businesses on one of them.
 *
 * - the AI names the Skill and the record; the number is the record's, letter for letter, and never told to the AI;
 * - a value is taken only of that very thing, under its heading and of its kind; an unknown word, the same number twice, a
 *   number that is only like it and a signed-out page give none, and the AI is told what was not read;
 * - it goes into that record, at the version it was read for, into the field it was read for, of the same kind: nowhere else;
 * - the AI never gets a number (an identifier) or a line of the page: a number, a date and the company's own option alone.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserBrowseTool, browserBrowseSchema } from '../electron/browser-request/inspect-tool'
import { wireBrowserBrowse } from '../electron/features/browser/browse'
import { createCarriedValues } from '../electron/features/browser/carried-values'
import { createBrowserContext } from '../electron/features/browser/context'
import { createOpenPart, PART_WORDS } from '../electron/features/browser/part'
import { sharedSkillPart } from '../electron/features/browser/skill-steps'
import { createRecordTools } from '../electron/records/tools'
import { createRecordsApi } from '../electron/records/api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { BROWSER_BROWSE_WORDS } from '../shared/browser-browse'
import { askedLines, CARRIED_WORDS, withCarriedValues } from '../shared/browser-carried'
import { readCarriedRecordedCard } from '../shared/carried-recorded-card'
import type { AppCardPart } from '../shared/app-card'
import { pointPage, type PointPage } from '../shared/browser-point'
import { readPart } from '../shared/browser-part-read'
import { parseBrowserSkillOperation } from '../../shared/core/browser-skill-operation'
import { parseTypeFile } from '../../shared/core/record-types'
import { MADE_SITES, madeWindow, type MadeSite } from './browser-part-sites'

const typeOf = (name: string, label: string, fields: string, args: string) => {
  const parsed = parseTypeFile(name, `---
label: ${label}
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
${fields}states: [open]
initial: open
actions:
  set_result: { label: 調べた事を入れる, from: [open], who: [ai], args: { ${args} }, optional: [${args.split(', ').map(a => a.split(':')[0]).join(', ')}] }
---
`)
  assert.ok('definition' in parsed && parsed.definition, JSON.stringify(parsed))
  return parsed.definition
}
const f = (name: string, label: string, kind: string, more = '') => `  ${name}: { label: ${label}, kind: ${kind}, source: server${more} }\n`
const TYPES = {
  delivery: typeOf('delivery', '納品', f('order_no', '注文番号', 'text') + f('ship_state', '出荷の状態', 'choice', ', options: [waiting, partly, shipped], option_labels: { waiting: これから, partly: 一部だけ, shipped: 出た }') + f('shipped_on', '出荷日', 'date') + f('arrives_on', '着く日', 'date') + f('pieces', '個数', 'number'),
    'ship_state: choice, shipped_on: date, arrives_on: date, pieces: number'),
  /** Another business on the same Skill, whose fields have names of their own and one option fewer. */
  claim: typeOf('claim', '問い合わせ', f('their_order', '相手の注文', 'text') + f('ship_state', '荷物', 'choice', ', options: [waiting, shipped]') + f('left_on', '出た日', 'date'), 'ship_state: choice, left_on: date'),
  course: typeOf('course', '受講', f('trainee_no', '受講番号', 'text') + f('verdict', '判定', 'choice', ', options: [passed, failed]') + f('passed_on', '修了日', 'date') + f('points', '点数', 'number') + f('certificate_no', '修了証の番号', 'text'),
    'verdict: choice, passed_on: date, points: number, certificate_no: text'),
}
const COMPANY = 'company-1', RECORD = 'delivery-abcdef12'
const SKILL = { orders: 'ship-check', papers: 'result-check' } as const

interface World { type?: keyof typeof TYPES; fields?: Record<string, unknown>; version?: number; site?: keyof typeof MADE_SITES; signedOut?: boolean; files?: Record<string, string>; old?: boolean; frames?: boolean; /** What the server answers for the record instead of it. */ fails?: 'offline' | 500 | 404 }
/** Everything but the site, the server and the AI (`answers`: the operator's, in turn) is the app's own. */
async function world({ type = 'delivery', fields, version = 4, site = 'orders', signedOut = false, files, old = false, frames = false, fails }: World, answers: (string | ((page: PointPage) => string))[]) {
  const made: MadeSite = MADE_SITES[site]
  const { surface } = madeWindow(made, signedOut)
  if (frames) { const { words } = surface; surface.words = async () => ({ ...(await words!())!, frames: true }) }
  const materials: unknown[] = []
  const scopes: string[] = []
  const read: string[] = []
  const writes: Array<{ path: string; body: { args: Record<string, unknown>; note?: string } }> = []
  const cards: AppCardPart[] = []
  const shared = files ?? { 'operation.yaml': made.operation, 'SKILL.md': made.steps }
  const carried = createCarriedValues({ first: 1 })
  const record = { id: RECORD, type, version, fields: fields ?? { [made.key]: made.cases[0].key }, state: 'open', ...(old ? { fromOldConnection: true } : {}) }
  const fetch = (async (url: string, init: RequestInit) => {
    const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 })
    const path = new URL(url).pathname
    if (path.endsWith('/me/record-tokens')) {
      const { scope } = JSON.parse(init.body as string) as { scope: string }
      scopes.push(scope)
      return new Response(JSON.stringify({ success: true, data: { token: `acb_rec_co.${'a'.repeat(64)}`, tokenId: 'tok-1', scope, expiresAt: 'x' } }), { status: 201 })
    }
    if (path === '/api/records-ai/types') return json({ types: Object.values(TYPES).map(definition => ({ definition })) })
    if (path === '/api/records-ai/plugins') return json({ plugins: [] })
    if (path === `/api/records-ai/item/${RECORD}`) {
      read.push(path)
      if (fails === 'offline') throw new TypeError('fetch failed')
      return fails ? new Response('{}', { status: fails }) : json({ record })
    }
    if (path.startsWith('/api/records-ai/item/') && init.method === 'POST') { writes.push({ path, body: JSON.parse(init.body as string) }); return json({ record, entry: { version: version + 1, changes: [] } }) }
    return json({})
  }) as unknown as typeof globalThis.fetch
  const records = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['better-auth.session_token=SECRET.sig'], fetch })
  const skill = (companyId: string, name: string) => sharedSkillPart({
    async get(_c: string, _what: string, q: { path: string }) {
      const [, own, file] = /^\.claude\/skills\/([^/]+)\/(.+)$/.exec(q.path) ?? []
      const text = own === SKILL[site] ? shared[file] : undefined
      if (text === undefined) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' })
      // As the server answers: lines without their \r and without the last break, and the file's own size.
      return { content: text.replace(/\r/g, '').replace(/\n$/, ''), size: Buffer.byteLength(text), hasMore: false, truncated: false }
    },
  } as never, companyId, name)
  let at = 0
  const operator: PreviewOperator = {
    model: 'm', async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) {
      materials.push(job.material)
      const a = answers[at++] ?? '{"do":"stop","why":"blocked","unread":[]}'
      return { ok: true, text: typeof a === 'string' ? a : a(pointPage(await surface.words!() as never)) }
    },
  }
  const wiring = wireBrowserBrowse({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false,
    window: () => surface, registered: (_c, host) => host === made.host, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}), carried,
    part: createOpenPart({ records, agent: () => 'claude-code', skill }),
    api: { async runStart() { return { kind: 'ok', value: { runId: `bo_${'a'.repeat(32)}`, leaseMs: 120_000 } } }, async runContinue() { return { kind: 'ok', value: { leaseMs: 120_000 } } }, async runFinish() { return { kind: 'ok', value: {} } } },
  })
  const shown: string[] = []
  const tool = createBrowserBrowseTool(input => wiring.browse({ companyId: COMPANY, conversationId: 'conv-1', signal: new AbortController().signal, ...input }), id => shown.push(id), [made.host])
  const access = await records.openTurn(COMPANY, { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
  const tools = (await createRecordTools(access!, undefined, {
    companyId: COMPANY, conversationId: 'conv-1', onAppCard: c => cards.push(c), newId: () => 'card-1', carriedValue: n => carried.find({ userId: 'u-1', companyId: COMPANY, conversationId: 'conv-1' }, n),
  }))!
  return {
    materials, read, scopes, writes, cards, carried, tools, shown,
    ask: (more: Record<string, unknown> = {}) => tool.execute({ part: SKILL[site], record: RECORD, ...more }),
    put: async (args: Record<string, unknown>, more: Record<string, unknown> = {}) => JSON.parse(await tools.execute(`${type}__set_result`, { id: RECORD, expectedVersion: version, ...args, ...more })) as { error?: string },
    card: () => wiring.card('u-1', COMPANY, shown[0]),
  }
}
const go = (path: string) => JSON.stringify({ do: 'go', path })
const DONE = JSON.stringify({ do: 'done', result: '読みました', unread: [] })
/** The pointing AI: for each item, the line with these texts on it and the words there. */
const points = (...where: Array<[onLine: string, words: string] | null>) => (page: PointPage) => JSON.stringify({
  answers: where.map((w, i) => ({ item: i + 1, line: w ? page.lines.findIndex(l => (l.cells ?? [l.text]).includes(w[0])) + 1 : null, words: w?.[1] ?? '', altered: false })),
})

test('the order\'s row is read into its record: the number from the record, each value into its own field, the source in the note', async () => {
  const w = await world({}, [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3'])])
  const words = await w.ask()
  assert.match(words, /<<読んだ値1>>「出荷の状態」：shipped（欄 ship_state に入れる）/)
  assert.match(words, /<<読んだ値2>>「出荷日」：2026-12-20（欄 shipped_on に入れる）/)
  assert.match(words, new RegExp(`id: ${RECORD}、version: 4`))
  assert.deepEqual(await w.put({ ship_state: '<<読んだ値1>>', shipped_on: '<<読んだ値2>>', pieces: '<<読んだ値3>>' }).then(r => r.error), undefined)
  assert.deepEqual(w.writes[0].body.args, { ship_state: 'shipped', shipped_on: '2026-12-20', pieces: 3 })
  assert.equal(w.writes[0].body.note?.split('\n').length, 3)
  // The person is shown the field's own name of the choice, and the line of the page.
  assert.deepEqual(readCarriedRecordedCard(w.cards[0].data)?.items.map(i => [i.label, i.value, i.site]), [['出荷の状態', '出た', 'orders.example.test'], ['出荷日', '2026-12-20', 'orders.example.test'], ['個数', '3', 'orders.example.test']])
  assert.match(JSON.stringify(w.card()), /出荷済み（画面の行：「42 \| あおば商店/)
  // The company's own way through the site went to the operator, and the number as it stands in the record.
  assert.match(JSON.stringify(w.materials[0]), /注文番号の行を探す/)
  assert.match(JSON.stringify(w.materials[0]), /注文番号：42/)
})

test('another business on the same Skill gives its own names of the fields; an option it does not have is refused, not turned into another', async () => {
  const names = { order_no: 'their_order', shipped_on: 'left_on' }
  const answers = (state: string, no: string) => [go('/orders?page=1'), DONE, points([no, state], [no, no === '42' ? '2026/12/20' : '2026/12/23'], null)]
  const w = await world({ type: 'claim', fields: { their_order: '42' } }, answers('出荷済み', '42'))
  await w.ask({ with: names })
  await w.put({ ship_state: '<<読んだ値1>>', left_on: '<<読んだ値2>>' })
  assert.deepEqual(w.writes[0].body.args, { ship_state: 'shipped', left_on: '2026-12-20' })
  const partly = await world({ type: 'claim', fields: { their_order: '5010' } }, answers('一部出荷', '5010'))
  await partly.ask({ with: names })
  assert.equal((await partly.put({ ship_state: '<<読んだ値1>>' })).error, CARRIED_WORDS.ownKind('荷物'))
  assert.deepEqual(partly.writes, [])
})

test('the training result, a search and a page of its own: the identifier goes in as it stands, and the AI is never told it, nor the page\'s words', async () => {
  const w = await world({ type: 'course', site: 'papers', fields: { trainee_no: 'T-0114' } }, [go('/results/8'), DONE, points(['判定', '合格'], ['修了日', '2026年11月6日'], ['得点', '100'], ['修了証番号', '00915'])])
  const words = await w.ask()
  assert.doesNotMatch(words, /00915|T-0114|合格|溶接/)
  await w.put({ verdict: '<<読んだ値1>>', passed_on: '<<読んだ値2>>', points: '<<読んだ値3>>', certificate_no: '<<読んだ値4>>' })
  assert.deepEqual(w.writes[0].body.args, { verdict: 'passed', passed_on: '2026-11-06', points: 100, certificate_no: '00915' })
})

test('a value goes into the record, the version and the field it was read for alone, and a choice into no site', async () => {
  const w = await world({}, [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3'])])
  await w.ask()
  const own = { record: RECORD, version: 4, field: 'shipped_on' }
  for (const [args, more] of [
    [{ shipped_on: '<<読んだ値2>>' }, { expectedVersion: 5 }], [{ shipped_on: '<<読んだ値2>>' }, { id: 'delivery-zzzzzz99' }], [{ arrives_on: '<<読んだ値2>>' }, {}],
  ] as const) assert.equal((await w.put(args, more)).error, CARRIED_WORDS.ownOther(own), JSON.stringify([args, more]))
  // A new record, a note and a title take none of it.
  assert.ok(JSON.parse(await w.tools.execute('records_create', { type: 'delivery', title: '<<読んだ値2>>', fields: {} })).error)
  assert.ok((await w.put({ note: '<<読んだ値2>>' })).error)
  assert.deepEqual(w.writes, [])
  const find = (n: number) => w.carried.find({ userId: 'u-1', companyId: COMPANY, conversationId: 'conv-1' }, n)
  assert.deepEqual(withCarriedValues({ task: '入れる', items: [], values: [{ label: '状態', value: '<<読んだ値1>>' }] }, find), { refused: CARRIED_WORDS.choiceToSite })
})

test('a value read without a record goes into a text field as before, never into a number, a date or a choice', async () => {
  const w = await world({}, [])
  const [n] = w.carried.keep({ userId: 'u-1', companyId: COMPANY, conversationId: 'conv-1' }, 'orders.example.test', ['個数'], [{ value: { kind: 'number', value: 3 }, line: '3' }])
  assert.equal((await w.put({ pieces: `<<読んだ値${n.number}>>` })).error, CARRIED_WORDS.recordMisplaced)
  assert.deepEqual(w.writes, [])
})

test('what is not read is said by its name and never emptied: an unknown word gives no choice, the rest still goes in', async () => {
  const w = await world({ fields: { order_no: '5009' } }, [go('/orders?page=1'), DONE, points(['5009', '保留中'], null, ['5009', '5'])])
  const words = await w.ask()
  assert.ok(words.includes(BROWSER_BROWSE_WORDS.unread(['出荷の状態', '出荷日'])), words)
  // Nor does the card say of them that they were read, though the operator did.
  assert.deepEqual(w.card()?.card.sections[1].rows.map(r => r.value.status), ['unreadable', 'unreadable', 'read'])
  assert.doesNotMatch(words, /保留中/)
  await w.put({ pieces: '<<読んだ値1>>' })
  assert.deepEqual(w.writes[0].body.args, { pieces: 5 })
})

test('signed out: the site is not read and the AI is told of the login alone', async () => {
  const w = await world({ signedOut: true }, [])
  const words = await w.ask()
  assert.ok(words.includes(BROWSER_BROWSE_WORDS.stoppedBy['need-login']), words)
  assert.doesNotMatch(words, /読んだ値/)
  assert.deepEqual(w.materials, [])
})

test('nothing is opened when the call, the Skill or the record does not say which thing: each says what is wrong', async () => {
  const orders = MADE_SITES.orders
  const cases: Array<[World, Record<string, unknown>, string]> = [
    [{}, { site: orders.host }, BROWSER_BROWSE_WORDS.badPart], [{}, { task: '注文 42 を見て' }, BROWSER_BROWSE_WORDS.badPart], [{}, { record: undefined }, BROWSER_BROWSE_WORDS.badPart],
    [{}, { part: 'no-such' }, PART_WORDS.noSkill], [{ files: { 'SKILL.md': 'x' } }, {}, PART_WORDS.noSkill], [{ files: { 'operation.yaml': 'contract: 9' } }, {}, PART_WORDS.broken],
    [{ files: { 'operation.yaml': orders.operation, 'SKILL.md': 'あ'.repeat(30_000) } }, {}, PART_WORDS.broken],
    [{ files: { 'operation.yaml': orders.operation, 'SKILL.md': 'a\r\nb\r\nc\nd' } }, {}, PART_WORDS.broken],
    [{ files: { 'operation.yaml': orders.operation.replace('\n', '\r\n').replace('\nabout', '\r\nabout') } }, {}, PART_WORDS.broken],
    [{ fails: 'offline' }, {}, PART_WORDS.recordUnread], [{ fails: 500 }, {}, PART_WORDS.recordUnread], [{ fails: 404 }, {}, PART_WORDS.noRecord],
    [{ files: { 'operation.yaml': 'contract: 0\nlabel: 入れる\nabout: 入れる\neffect: write\ntakes: { no: { label: 番号, kind: code } }\n' } }, {}, PART_WORDS.notRead],
    [{ fields: { order_no: '' } }, {}, PART_WORDS.empty('注文番号', 'order_no')], [{ fields: { order_no: 42 } }, {}, PART_WORDS.empty('注文番号', 'order_no')], [{ fields: {} }, {}, PART_WORDS.empty('注文番号', 'order_no')],
    [{}, { with: { shipped: 'shipped_on' } }, PART_WORDS.badWith], [{}, { with: { shipped_on: 'pieces' } }, PART_WORDS.badWith], [{ old: true }, {}, PART_WORDS.oldRecord],
  ]
  for (const [made, more, said] of cases) {
    const w = await world(made, [])
    assert.equal(await w.ask(more), said, JSON.stringify([made, more]).slice(0, 200))
    assert.deepEqual([w.materials, w.shown], [[], []])
  }
  const w = await world({ files: { 'operation.yaml': orders.operation.replace('site: orders', 'site: elsewhere') } }, [])
  assert.equal(await w.ask(), BROWSER_BROWSE_WORDS.notAllowed, 'a site the company did not register')
  assert.ok(browserBrowseSchema.safeParse({ part: 'a', record: 'b' }).success)
})

// ── What may be read off a page, for every case of both sites ──

const operationOf = (site: MadeSite) => { const p = parseBrowserSkillOperation(site.operation); assert.ok(p.ok, JSON.stringify(p)); return p.value }
const page = (...lines: Array<string | string[]>): PointPage => pointPage({ lines: lines.map(l => (typeof l === 'string' ? { row: false, places: [l] } : { row: true, places: l })), truncated: false })

test('whatever row the AI points at, a value of another order is never taken: every row of the list, for every number', () => {
  const op = operationOf(MADE_SITES.orders), names = Object.keys(op.gives)
  for (const path of ['/orders?page=1', '/orders?page=2']) {
    const drawn = pointPage({ lines: MADE_SITES.orders.screen({ path, typed: '', signedOut: false }).lines.map(l => (typeof l === 'string' ? { row: false, places: [l] } : { row: true, places: l })), truncated: false })
    for (const { key, why } of MADE_SITES.orders.cases) {
      const own = drawn.lines.filter(l => l.cells?.[0] === key)
      for (const line of drawn.lines) {
        const answer = JSON.stringify({ answers: [2, 3, 4].map((c, i) => ({ item: i + 1, line: drawn.lines.indexOf(line) + 1, words: line.cells?.[c] || line.text, altered: false })) })
        const got = readPart(answer, op, names, drawn, key)!
        if (own.length !== 1 || line !== own[0]) assert.ok(got.every(g => g.value.kind === 'unsure'), `${key} ${why} ${line.text}`)
      }
    }
  }
})

test('a page cut short, a scale and the AI\'s own doubt give no number; the other values of the page still stand', () => {
  const op = operationOf(MADE_SITES.papers)
  const lines = [['受講番号', 'T-1'], ['判定', '合格'], ['得点', '88']]
  const answer = (altered: boolean) => JSON.stringify({ answers: [{ item: 1, line: 2, words: '合格', altered: false }, { item: 2, line: 3, words: '88', altered }] })
  const read = (p: PointPage, altered = false) => readPart(answer(altered), op, ['verdict', 'points'], p, 'T-1')!.map(r => [r.value.kind, r.why])
  assert.deepEqual(read(page(...lines)), [['choice', null], ['number', null]])
  assert.deepEqual(read(page(...lines), true), [['choice', null], ['unsure', 'altered']])
  assert.deepEqual(read({ ...page(...lines), truncated: true }), [['unsure', 'cut-short'], ['unsure', 'cut-short']])
  // 88 in thousands is not 88.
  const scaled = { ...op, gives: { ...op.gives, points: { ...op.gives.points, heading: ['得点（千）'] } } }
  // Said by the heading that stands there, not by another the site uses elsewhere.
  const either = { ...op, gives: { ...op.gives, points: { ...op.gives.points, heading: ['得点', '得点（千）'] } } }
  assert.deepEqual(readPart(answer(false), either, ['points', 'points'], page(...lines), 'T-1')!.map(r => r.value), [{ kind: 'unsure' }, { kind: 'number', value: 88 }])
  const list = page(['受講番号', '判定', '得点（千）'], ['T-1', '合格', '88'])
  const both = JSON.stringify({ answers: [{ item: 1, line: 2, words: '合格', altered: false }, { item: 2, line: 2, words: '88', altered: false }] })
  assert.deepEqual(readPart(both, scaled, ['verdict', 'points'], list, 'T-1')!.map(r => r.why), [null, 'altered'])
})

test('a number of letters alone names its thing by the declared heading, letter for letter, on a page of its own', () => {
  const op = operationOf(MADE_SITES.papers)
  const read = (name: string) => readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words: '合格', altered: false }] }), op, ['verdict'], page(['受講番号', name], ['判定', '合格'], ['メモ', 'ABC']), 'ABC')![0].why
  assert.deepEqual([read('ABC'), read('ABD'), read('')], [null, 'not-its-own', 'not-its-own'])
})

test('a value under a heading that names a secret is not carried, whatever the Skill calls it', () => {
  const op = operationOf(MADE_SITES.papers), scope = { userId: 'u', companyId: 'c', conversationId: 'v' }
  const own = [{ own: { record: 'r', version: 1, field: 'certificate_no' }, shown: (c: string) => c }]
  const kept = (over: string) => {
    const read = readPart(JSON.stringify({ answers: [{ item: 1, line: 3, words: 'C-0001', altered: false }] }), op, ['certificate_no'], page(['受講者', over, over], ['受講番号', '修了証番号', '得点'], ['T-1', 'C-0001', '88']), 'T-1')!
    return [read[0].value.kind, createCarriedValues({ first: 1 }).keep(scope, 'training.example.test', ['修了証の番号'], read, own).length]
  }
  assert.deepEqual([kept('結果'), kept('仮パスワード')], [['code', 1], ['code', 0]])
})

test('the person\'s card says by which field of the record it was looked up; the AI is not told it', async () => {
  const w = await world({}, [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3'])])
  const words = await w.ask()
  await w.put({ ship_state: '<<読んだ値1>>', shipped_on: '<<読んだ値2>>' })
  const card = readCarriedRecordedCard(w.cards[0].data)!
  assert.deepEqual(askedLines(card.items), ['調べた番号：注文番号＝42'])
  assert.doesNotMatch(words, /調べた|42/)
})

test('a value no longer held is said to be gone, in a field of any kind: never that the field is a wrong one', async () => {
  const w = await world({}, [])
  for (const field of ['ship_state', 'shipped_on', 'pieces']) assert.equal((await w.put({ [field]: '<<読んだ値7>>' })).error, CARRIED_WORDS.recordGone(7), field)
  assert.deepEqual(w.writes, [])
})

test('a Skill whose lines end in the Windows way is read as any other', async () => {
  const { operation, steps } = MADE_SITES.orders
  const w = await world({ files: { 'operation.yaml': operation.replace(/\n/g, '\r\n'), 'SKILL.md': steps.replace(/\n/g, '\r\n') } }, [go('/orders?page=1'), DONE, points(['42', '出荷済み'], null, null)])
  assert.match(await w.ask(), /：shipped/)
})

test('the record is opened to be read alone, and a page with a frame of its own gives no value: what is in it is not seen', async () => {
  const w = await world({ frames: true }, [go('/orders?page=1'), DONE, points(['42', '出荷済み'], ['42', '2026/12/20'], ['42', '3'])])
  assert.doesNotMatch(await w.ask(), /読んだ値1/)
  // Before the world's own tools (`act`) nothing else was asked for.
  assert.deepEqual(w.scopes, ['act', 'read'])
})

test('two rows under the same heading that say different days or numbers, and a sign in the place before a number, give none', () => {
  const op = operationOf(MADE_SITES.papers)
  const read = (item: string, p: PointPage, line: number, words: string) => readPart(JSON.stringify({ answers: [{ item: 1, line, words, altered: false }] }), op, [item], p, 'T-1')![0]
  const twice = (heading: string, a: string, b: string) => page(['受講番号', 'T-1'], [heading, a], 'これまで', [heading, 'メモ', '担当'], [b, 'なし', '山'])
  assert.deepEqual([read('passed_on', twice('修了日', '2026/12/20', '2026/12/21'), 2, '2026/12/20').why, read('points', twice('得点', '88', '72'), 2, '88').why], ['several', 'several'])
  assert.equal(read('points', twice('得点', '88', '88'), 2, '88').why, null)
  const signed = (mark: string) => read('points', page(['受講番号', '増減', '得点'], ['T-1', mark, '1,200']), 2, '1,200')
  assert.deepEqual([signed('▲').why, signed('').why, signed('-').why], ['altered', null, null])
})

test('the AI\'s word that a value is not what it says as it stands stops a day, an identifier and a number alike; a choice is by its word', () => {
  const op = operationOf(MADE_SITES.papers), names = ['verdict', 'passed_on', 'points', 'certificate_no']
  const p = page(['受講番号', 'T-1'], ['判定', '合格'], ['修了日', '2026/12/20'], ['得点', '88'], ['修了証番号', 'C-0001'])
  const read = (altered: boolean) => readPart(JSON.stringify({ answers: ['合格', '2026/12/20', '88', 'C-0001'].map((words, i) => ({ item: i + 1, line: i + 2, words, altered })) }), op, names, p, 'T-1')!.map(r => r.why)
  assert.deepEqual(read(false), [null, null, null, null])
  assert.deepEqual(read(true), [null, 'altered', 'altered', 'altered'])
})

test('a number, a day or an identifier with anything beside it in its cell is unread, never a part of it nor the other way round', () => {
  const op = operationOf(MADE_SITES.papers)
  const read = (item: string, heading: string, cell: string, words = cell) => {
    const [r] = readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false }] }), op, [item], page(['受講番号', 'T-1'], [heading, cell]), 'T-1')!
    return r.value.kind === 'unsure' ? r.why : r.value.value
  }
  for (const [cell, value] of [['1,200', 1200], ['1,200円', 1200], ['-3', -3], ['‹1,200›', 1200], ['‹3件›', 3]] as const) assert.equal(read('points', '得点', cell), value, cell)
  for (const cell of ['(3)', '取消 1,200円', '1,200円（税込）', '▲3', '約3', '3千円']) assert.equal(read('points', '得点', cell), 'other-words', cell)
  // Pointing at the number inside it alone does not make it one.
  assert.deepEqual([read('points', '得点', '(3)', '3'), read('points', '得点', '取消 1,200円', '1,200円')], ['other-words', 'other-words'])
  assert.equal(read('passed_on', '修了日', '‹2026/12/20›'), '2026-12-20')
  assert.deepEqual([read('passed_on', '修了日', '2026/12/20（日）'), read('passed_on', '修了日', '取消 2026/12/20'), read('passed_on', '修了日', '2026/12/20〜2026/12/22')], ['2026-12-20', 'other-words', 'other-words'])
  assert.equal(read('certificate_no', '修了証番号', '‹C-0001›'), 'C-0001')
  assert.deepEqual(['C-0001', '0012', '「C-0001」', 'No.1042', '第1042号', '取消 C-0001'].map(c => read('certificate_no', '修了証番号', c)), ['C-0001', '0012', 'C-0001', 'other-words', 'other-words', 'other-words'])
})
