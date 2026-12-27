/**
 * A company's Skill read into one record (`browser_browse` with `part`; features/browser/part.ts, shared/browser-part-read.ts),
 * whole: the tool → the record's own number → the made-up site → the app's own reading → the record's operation. Two sites
 * that share nothing (a list over two pages; a search and a page each) and two businesses on one of them.
 *
 * - the AI names the Skill and the record; the number is the record's, letter for letter, and never told to the AI;
 * - reading is the AI's, whatever the page's layout and words; the app refuses what a machine can tell is wrong (words or a
 *   number not on the page, the same number twice, another row's, a scale, not of its kind) and says which was not read;
 * - what the app cannot vouch for itself is told as the AI's reading, with the page's line, to the person alone;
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
import { askedLines, carriedNote, carriedToRecord, carriedWordsForAi, CARRIED_WORDS, splitCarriedNote, withCarriedValues } from '../shared/browser-carried'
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
        const answer = JSON.stringify({ answers: [2, 3, 4].map((c, i) => ({ item: i + 1, line: drawn.lines.indexOf(line) + 1, words: line.cells?.[c] || line.text, altered: false, means: 'shipped' })) })
        const got = readPart(answer, op, names, drawn, key)!
        if (own.length !== 1 || line !== own[0]) {
          // A line that is no order's row (a title) is for the AI to judge: never told as the app's own.
          assert.deepEqual(got.filter(g => g.value.kind !== 'unsure' && (own.length !== 1 || line.cells !== null || !g.byAi)), [], `${key} ${why} ${line.text}`)
        }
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

test('a page made in another way is read by the AI: other headings, a card of headings and values, a sentence, other words for a choice', () => {
  const op = operationOf(MADE_SITES.orders)
  const pages: Array<[PointPage, Array<[line: number, words: string]>]> = [
    [page(['番号', '配送ステータス', '発送日', '数量'], ['42', 'お届け中', '2026/12/20', '3個']), [[2, 'お届け中'], [2, '2026/12/20'], [2, '3']]],
    [page('注文番号', '42', '出荷状況', '発送しました', '出荷日', '2026/12/20', '個数', '3'), [[4, '発送しました'], [6, '2026/12/20'], [8, '3']]],
    [page('ご注文 42 は 2026/12/20 に発送しました。個数は3です。'), [[1, '発送しました'], [1, '2026/12/20'], [1, '3']]],
    [page(['注文番号', '#42'], ['配送', '出荷済み'], ['発送日', '2026/12/20'], ['数', '3']), [[2, '出荷済み'], [3, '2026/12/20'], [4, '3']]],
  ]
  const names = Object.keys(op.gives)
  const answer = (at: Array<[number, string]>, choice = 'shipped') => JSON.stringify({ answers: at.map(([line, words], i) => ({ item: i + 1, line, words, altered: false, ...(i === 0 ? { means: choice } : {}) })) })
  for (const [p, at] of pages) {
    assert.deepEqual(readPart(answer(at), op, names, p, '42')!.map(r => [(r.value as { value?: unknown }).value, !!r.byAi]), [['shipped', true], ['2026-12-20', true], [3, true]], p.lines[0].text)
    // Held to the page: words that are not there, a choice the company does not have, a number that is not on the page.
    assert.equal(readPart(answer([[at[0][0], '配達済み'], ...at.slice(1)] as typeof at), op, names, p, '42')![0].value.kind, 'unsure')
    assert.equal(readPart(answer(at, 'lost'), op, names, p, '42')![0].value.kind, 'unsure')
    assert.ok(readPart(answer(at), op, names, p, '43')!.every(r => r.why === 'not-there'))
  }
  // The company's own word for another choice is not read otherwise, and a part of a number is no number: the whole of it is read, or nothing.
  const said = page('注文 42', '未出荷', '1,200 個', '-3', 'A-3')
  assert.deepEqual(readPart(answer([[2, '未出荷'], [2, '出荷'], [4, '3'], [3, '200'], [5, '3'], [3, '1,200']]), op, ['ship_state', 'ship_state', 'pieces', 'pieces', 'pieces', 'pieces'], said, '42')!.map(r => (r.value as { value?: unknown }).value), [undefined, undefined, undefined, undefined, undefined, 1200])
})

test('the AI\'s reading goes in and is said as such to the person, with the line; the AI is not told the line', async () => {
  const w = await world({ files: { 'operation.yaml': MADE_SITES.orders.operation.replace('heading: [出荷状況]', 'heading: [配送]').replace('出荷日, kind: date', '出荷日, kind: date, heading: [出た日]') } },
    [go('/orders?page=1'), DONE, p => points(['42', '出荷済み'], ['42', '2026/12/20'], null)(p).replace('"altered":false}', '"altered":false,"means":"shipped"}')])
  const words = await w.ask()
  assert.equal(words.split(CARRIED_WORDS.byAi.whole).length, 3)
  assert.doesNotMatch(words, /あおば商店/)
  await w.put({ ship_state: '<<読んだ値1>>', shipped_on: '<<読んだ値2>>' })
  assert.deepEqual(w.writes[0].body.args, { ship_state: 'shipped', shipped_on: '2026-12-20' })
  assert.match(readCarriedRecordedCard(w.cards[0].data)!.items[0].aiLine!, /42 \| あおば商店 \| 出荷済み/)
  assert.deepEqual(splitCarriedNote(w.writes[0].body.note!).carried.map(c => c.byAi), ['whole', 'whole'])
})

test('without a kind the words go into a text field as they stand, and the AI is told only that there are some', async () => {
  const w = await world({ type: 'course', site: 'papers', fields: { trainee_no: 'T-0114' }, files: { 'operation.yaml': `contract: 0
label: コースを調べる
about: 受講番号の1人分について、コースの名前を答える
effect: read
site: training.example.test
takes: { trainee_no: { label: 受講番号, kind: code, key: true } }
gives: { course: { label: コース, required: true } }
` } }, [go('/results/8'), DONE, points(['コース', '溶接'])])
  const words = await w.ask({ with: { course: 'certificate_no' } })
  assert.match(words, new RegExp(CARRIED_WORDS.text))
  assert.doesNotMatch(words, /溶接/)
  await w.put({ certificate_no: '<<読んだ値1>>' })
  assert.deepEqual(w.writes[0].body.args, { certificate_no: '溶接' })
  // Never into a field of another kind.
  assert.ok((await w.put({ points: '<<読んだ値1>>' })).error)
})

test('a row of another thing and a scale over the number are refused however the number and the heading are written', () => {
  const op = operationOf(MADE_SITES.papers)
  const at = (line: number, words: string, means?: string) => JSON.stringify({ answers: [{ item: 1, line, words, altered: false, ...(means ? { means } : {}) }] })
  const points = (p: PointPage, key: string, line: number, words: string) => readPart(at(line, words), op, ['points'], p, key)![0]
  // Numbers of letters alone, in the first column or in a later one.
  assert.deepEqual([2, 3].map(l => points(page(['人', '点'], ['ABC', '88'], ['ABD', '72']), 'ABC', l, l === 2 ? '88' : '72').value.kind), ['number', 'unsure'])
  assert.deepEqual([2, 3].map(l => points(page(['名前', '人', '点'], ['あ', 'ABC', '88'], ['い', 'WXYZ', '72']), 'ABC', l, l === 2 ? '88' : '72').value.kind), ['number', 'unsure'])
  // Of two columns: beside another one's number, but not the second value of one page.
  assert.deepEqual([2, 3].map(l => points(page(['金額', '人'], ['1200', 'T-1'], ['3400', 'T-2']), 'T-1', l, l === 2 ? '1200' : '3400').value.kind), ['number', 'unsure'])
  // A thousand said by a heading the Skill does not know.
  assert.equal(points(page(['人', '点（千）'], ['T-1', '88']), 'T-1', 2, '88').why, 'altered')
  assert.equal(points(page('T-1', '点（千）', '88'), 'T-1', 3, '88').why, 'altered')
})

test('a day without its year is the AI\'s reading: its month and day are those written, and never another year than the one there', () => {
  const op = operationOf(MADE_SITES.papers)
  const day = (words: string, means?: string) => readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false, ...(means ? { means } : {}) }] }), op, ['passed_on'], page(['受講番号', 'T-1'], ['認定', words]), 'T-1')![0]
  for (const words of ['12月20日(日)', '12/20', '令和8年12月20日', '20/12']) assert.deepEqual([(day(words, '2026-12-20').value as { value?: string }).value, day(words, '2026-12-20').byAi], ['2026-12-20', 'whole'], words)
  for (const [words, means] of [['12/20', undefined], ['12/20', '2026-12-21'], ['12/20', '2026-11-20'], ['3月4日', '2026-04-03'], ['2/30', '2026-02-30'], ['12/12', '2026-12-11'], ['2025年度の12/20', '2026-12-20'], ['12', '2026-12-12'], ['あした', '2026-12-28']] as const) assert.equal(day(words, means).value.kind, 'unsure', words)
})

test('the same number in two rows is told in fixed words, to the person and to the AI, by the app where it reads and by the operator where it stops; under no known heading too', async () => {
  const op = operationOf(MADE_SITES.orders)
  const list = page(['番号', '配送'], ['42', '出荷済み'], ['42', '未出荷'], ['43', '出荷済み'])
  const read = (line: number | null, p = list, key = '42') => readPart(JSON.stringify({ answers: [{ item: 1, line, words: '出荷済み', altered: false, means: 'shipped' }] }), op, ['ship_state'], p, key)![0]
  assert.deepEqual([read(2), read(null)].map(r => [r.value.kind, r.why, r.twice]), [['unsure', 'several', true], ['unsure', 'several', true]])
  assert.deepEqual([read(4, list, '43').value.kind, read(null, list, '43').twice], ['choice', undefined])
  // A list of what was done to one thing on its own page is not two things.
  assert.equal(read(2, page(['番号', '42'], ['配送', '出荷済み'], ['番号', '日付', 'メモ'], ['42', '12/20', 'あ'], ['42', '12/21', 'い'])).value.kind, 'choice')

  const W = BROWSER_BROWSE_WORDS, stop = (more: string) => `{"do":"stop","why":"need-person","unread":[]${more}}`
  const byOperator = await world({}, [go('/orders?page=1'), stop(',"twice":true')])
  const told = await byOperator.ask()
  assert.match(told, /同じ番号の行が2つありました/)
  assert.ok(byOperator.card()!.card.headline.includes(W.stoppedTwice))
  assert.doesNotMatch(told, /42/)
  const other = await world({}, [go('/orders?page=1'), stop('')])
  assert.doesNotMatch(await other.ask(), /2つありました/)

  const byApp = await world({ fields: { order_no: '5007' } }, [go('/orders?page=1'), DONE, points(null, null, null)])
  assert.ok((await byApp.ask()).includes(W.twice))
  assert.ok(byApp.card()!.card.headline.includes(W.twice))
})

test('a scale right after the number, and the year right before a day, are not left out by pointing at less', () => {
  const op = operationOf(MADE_SITES.papers)
  const read = (item: string, text: string, words: string, means?: string) => readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false, ...(means ? { means } : {}) }] }), op, [item], page('T-1', text), 'T-1')![0]
  assert.deepEqual(['3万点', '88%', '88点'].map((t, i) => read('points', t, i === 0 ? '3' : '88').value.kind), ['unsure', 'unsure', 'number'])
  assert.deepEqual(['認定は2025年12月20日です', '認定は2026年12月20日です'].map(t => read('passed_on', t, '12月20日', '2026-12-20').value.kind), ['unsure', 'date'])
  // What the place says as a whole goes before what the AI takes it for.
  assert.deepEqual(read('passed_on', '2025年12月20日', '12月20日', '2026-12-20').value, { kind: 'date', value: '2025-12-20' })
})

test('what is told of a value is what stands there as a whole: the company\'s word around the pointed part, a longer word, another column\'s number, a number where words were asked for', () => {
  const op = operationOf(MADE_SITES.orders)
  const read = (item: string, p: PointPage, words: string, as = op) => readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false, means: 'shipped' }] }), as, [item], p, '42')![0]
  assert.deepEqual([['未出荷', '出荷'], ['出荷', '出荷'], ['unshipped', 'shipped'], ['shipped', 'shipped']].map(([there, words]) => read('ship_state', page('注文 42', there), words).value.kind), ['unsure', 'choice', 'unsure', 'choice'])
  // 42 pieces of another order is no second order 42.
  assert.equal(read('ship_state', page(['番号', '配送', '数'], ['42', 'お届け中', '5'], ['7', 'お届け中', '42']), 'お届け中').value.kind, 'choice')
  const free = { ...op, gives: { note: { label: '棚', kind: 'text' as const, required: true, heading: [], options: null } } }
  assert.deepEqual(read('note', page(['注文番号', '42'], ['棚', '88']), '88', free).value, { kind: 'text', value: '88' })
  assert.deepEqual(read('note', page('注文 42', '置いた所は 88 番'), '88', free).value, { kind: 'text', value: '88' })
})

test('a person asked before it is recorded is told that it is the AI\'s reading', () => {
  const value = { number: 1, label: '状態', kind: 'date' as const, text: '2026-12-20', from: { site: 'a.example.test', at: '2026-12-27T00:00:00.000Z', line: 'x' } }
  const [ai, app] = [{ ...value, byAi: 'whole' as const }, value].map(v => carriedToRecord([{ label: '出荷日', value: v }]))
  assert.deepEqual([ai.includes('AI の読み'), app.includes('AI の読み')], [true, false])
})

test('what the AI points at is taken as it is written there; where something else stands with it, that is told, to the AI, to the person and in the record, and it is never the app\'s own reading', () => {
  const op = operationOf(MADE_SITES.papers)
  const read = (item: string, heading: string, cell: string, words = cell) => {
    const [r] = readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false }] }), op, [item], page(['受講番号', 'T-1'], [heading, cell]), 'T-1')!
    return r.value.kind === 'unsure' ? null : [r.value.value, r.byAi]
  }
  const number = (cell: string, words?: string) => read('points', '得点', cell, words), code = (cell: string, words?: string) => read('certificate_no', '修了証番号', cell, words)
  assert.deepEqual([number('1,200'), number('1,200円'), number('1,200円', '1,200'), number('-3'), number('‹1,200›'), number('‹3件›')], [[1200, undefined], [1200, undefined], [1200, undefined], [-3, undefined], [1200, undefined], [3, undefined]])
  assert.deepEqual([number('1,200円(税込)', '1,200円'), number('取消 1,200円', '1,200円'), number('約3', '3')], [[1200, 'part'], [1200, 'part'], [3, 'part']])
  // Under another heading the AI's; the counter beside it is the number's own, not another word.
  assert.deepEqual([read('points', '点', '1,200円', '1,200'), read('certificate_no', '証書', 'No.1042 / A.1042', '1042')], [[1200, 'whole'], null])
  // A number with what makes it another one is none, however little of it is pointed at.
  assert.deepEqual([number('(3)'), number('(3)', '3'), number('▲3', '3'), number('3千円', '3'), number('取消 1,200円'), number('マイナス3', '3'), number('3割', '3'), number('500 K', '500'), number('得点 -3', '3')], Array(9).fill(null))
  assert.deepEqual([code('C-0001'), code('0012'), code('「C-0001」'), code('‹C-0001›')], [['C-0001', undefined], ['0012', undefined], ['C-0001', undefined], ['C-0001', undefined]])
  assert.deepEqual([code('No.1042'), code('No.1042', '1042'), code('第1042号'), code('第1042号', '1042'), code('取消 C-0001', 'C-0001'), code('なし')], [['No.1042', 'whole'], ['No.1042', 'whole'], ['第1042号', 'whole'], ['1042', 'part'], ['C-0001', 'part'], null])

  const value = { number: 1, label: '得点', kind: 'number' as const, text: '100', byAi: 'part' as const, from: { site: 'a.example.test', at: '2026-12-27T00:00:00.000Z', line: '得点 | 取消 100点' } }
  assert.ok(carriedWordsForAi([value]).includes(CARRIED_WORDS.byAi.part))
  assert.deepEqual(splitCarriedNote(carriedNote([{ label: '得点', value }])).carried.map(c => c.byAi), ['part'])
  assert.match(carriedToRecord([{ label: '得点', value }]), /前後に別の字/)
})

test('a day is the day with its weekday, a holiday or a time of here beside it, under a known heading or another: never by the clock of elsewhere', () => {
  const op = operationOf(MADE_SITES.papers), was = process.env.TZ
  process.env.TZ = 'Asia/Tokyo'
  try {
    const read = (heading: string, cell: string, words = cell) => {
      const { value } = readPart(JSON.stringify({ answers: [{ item: 1, line: 2, words, altered: false }] }), op, ['passed_on'], page(['受講番号', 'T-1'], [heading, cell]), 'T-1')![0]
      return value.kind === 'unsure' ? null : value.value
    }
    for (const heading of ['修了日', '認定']) {
      for (const cell of ['2026-12-24T10:12:00+09:00', '2026/12/24 10時12分', '2026/12/24(祝)', '2026/12/24（木・祝） 10:12', '2026年12月24日(木)']) assert.equal(read(heading, cell), '2026-12-24', cell)
      for (const cell of ['2026-12-24T23:12:00Z', '2026-12-24T23:12:00-05:00', '2026-12-24T23:12:00+00:00', '2026/12/24(仮)', '2026/12/24〜2026/12/26']) assert.equal(read(heading, cell), null, cell)
      assert.equal(read(heading, '2026-12-24T10:12:00+09:00', '2026-12-24'), '2026-12-24')
    }
  } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was }
})

test('a value under another number of the same heading is never taken: a longer number, a card after the thing\'s own, a cell with a name beside the number', () => {
  const read = (site: MadeSite, item: string, p: PointPage, key: string, line: number, words: string, means?: string) =>
    readPart(JSON.stringify({ answers: [{ item: 1, line, words, altered: false, ...(means ? { means } : {}) }] }), operationOf(site), [item], p, key)![0]
  const { orders, papers } = MADE_SITES
  // Searched for 1042, and the only row is 11042's.
  for (const head of [['注文番号', '会社', '配送'], ['会社', '注文番号', '配送']]) {
    const row = head[0] === '会社' ? ['あ', '11042', '出荷済み'] : ['11042', 'あ', '出荷済み']
    assert.equal(read(orders, 'ship_state', page('「1042」の検索結果', head, row), '1042', 3, '出荷済み', 'shipped').why, 'not-its-own')
  }
  // Cards one after another, however each writes its number.
  for (const number of [(n: string) => [['受講番号', n]], (n: string) => [`受講番号：${n}`], (n: string) => [`受講番号 ${n}`], (n: string) => ['受講番号', n]] as Array<(n: string) => Array<string | string[]>>) {
    for (const points of [['点', '88', '72'], ['得点', '88', '72']].map(([h, a, b]) => [[h, a], [h, b]])) {
      const p = page(...number('T-1'), points[0], ...number('T-2'), points[1])
      const at = (words: string) => p.lines.findIndex(l => l.cells?.[1] === words) + 1
      assert.equal(read(papers, 'points', p, 'T-1', at('72'), '72').value.kind, 'unsure')
      assert.deepEqual(points[0][0] === '点' ? read(papers, 'points', p, 'T-1', at('88'), '88').value : null, points[0][0] === '点' ? { kind: 'number', value: 88 } : null)
    }
  }
  // Two rows of T-1, a name beside it; a row whose number is said once for the rows under it; a note that names T-1.
  const named = page(['受講番号', '点', 'メモ'], ['T-1 佐藤', '88', ''], ['T-1 佐藤', '72', ''], ['T-2 田中', '60', ''], ['', '61', ''], ['T-3 鈴木', '50', 'T-1 の次'])
  assert.deepEqual([2, 3].map(l => { const r = read(papers, 'points', named, 'T-1', l, l === 2 ? '88' : '72'); return [r.why, r.twice] }), [['several', true], ['several', true]])
  assert.deepEqual([4, 5].map(l => read(papers, 'points', named, 'T-1', l, l === 4 ? '60' : '61').value.kind), ['unsure', 'unsure'])
  assert.equal(read(papers, 'points', named, 'T-2', 4, '60').twice, true)
  assert.deepEqual(read(papers, 'points', named, 'T-3', 6, '50').value, { kind: 'number', value: 50 })
})

test('the page\'s line is not kept with the AI\'s reading when something else on it is a secret: only that it is the AI\'s', () => {
  const op = operationOf(MADE_SITES.papers)
  const kept = (...lines: Array<string | string[]>) => {
    const p = page(...lines), line = p.lines.findIndex(l => l.text.includes('88')) + 1
    const read = readPart(JSON.stringify({ answers: [{ item: 1, line, words: '88', altered: false }] }), op, ['points'], p, 'T-1')!
    return createCarriedValues({ first: 1 }).keep({ userId: 'u', companyId: 'c', conversationId: 'v' }, 'x.test', ['点数'], read).map(v => [v.byAi, v.from.line])
  }
  assert.deepEqual(kept(['受講番号', '点', '仮パスワード'], ['T-1', '88', 'abcd']), [['whole', '']])
  assert.deepEqual(kept(['受講番号', 'T-1'], ['点', '88', '仮パスワード', 'abcd']), [['whole', '']])
  assert.deepEqual(kept(['受講番号', '点', 'メモ'], ['T-1', '88', `ghp_${'a'.repeat(36)}`]), [['whole', '']])
  assert.deepEqual(kept(['受講番号', '点', 'メモ'], ['T-1', '88', 'abcd']), [['whole', 'T-1 | 88 | abcd']])
  const card = readCarriedRecordedCard({ id: 'c', companyId: 'c', items: [{ label: '点数', value: '88', site: 'x.test', at: '2026-12-27T00:00:00Z', aiRead: 'whole' }] })!
  assert.equal(card.items[0].aiRead, 'whole')
})

test('two rows of the number stop it though only a search field has its declared heading', () => {
  const op = operationOf(MADE_SITES.orders)
  for (const search of [['注文番号', '1042'], ['注文番号：1042'], ['注文番号', '']]) for (const head of ['注文No', '注文番号(No.)']) for (const state of ['配送', '出荷状況']) {
    const read = (...rows: string[][]) => readPart(JSON.stringify({ answers: [{ item: 1, line: 3, words: '出荷済み', altered: false, means: 'shipped' }] }), op, ['ship_state'], page(search, [head, '会社', state], ...rows), '1042')![0]
    const two = read(['1042', 'あ', '出荷済み'], ['1042', 'い', '未出荷'])
    assert.deepEqual([two.value.kind, two.why, two.twice], ['unsure', 'several', true], `${search} ${head} ${state}`)
    assert.equal(read(['1042', 'あ', '出荷済み'], ['1043', 'い', '未出荷']).value.kind, 'choice')
  }
})

test('whether the thing\'s number was found with the value is told apart from who read it, and never where another thing\'s may stand between', () => {
  const read = (site: MadeSite, item: string, key: string, words: string, means: string | undefined, ...lines: Array<string | string[]>) => {
    const p = page(...lines), line = p.lines.findIndex(l => l.text.includes(words)) + 1
    return readPart(JSON.stringify({ answers: [{ item: 1, line, words, altered: false, ...(means ? { means } : {}) }] }), operationOf(site), [item], p, key)![0]
  }
  const { orders, papers } = MADE_SITES
  const points = (...lines: Array<string | string[]>) => read(papers, 'points', 'T-1', '88', undefined, ...lines)
  const shipped = (...lines: Array<string | string[]>) => read(orders, 'ship_state', '1042', '出荷済み', 'shipped', ...lines)
  const sure = (r: ReturnType<typeof points>) => [r.value.kind !== 'unsure', r.byAi, r.numberSure]
  assert.deepEqual(sure(points(['受講番号', '得点'], ['T-1', '88'], ['T-2', '72'])), [true, undefined, true])
  assert.deepEqual(sure(points(['受講番号', '点'], ['T-1', '88'], ['T-2', '72'])), [true, 'whole', true])
  assert.deepEqual(sure(points(['受講番号', 'T-1'], ['修了日', '2026/12/20'], ['点', '88'])), [true, 'whole', true])
  assert.deepEqual(sure(shipped(['注文No', '会社', '配送'], ['1042', 'あ', '出荷済み'])), [true, 'whole', true])
  assert.deepEqual(sure(shipped(['注文番号', '1042'], ['数', '1,200'], ['配送', '出荷済み'])), [true, 'whole', true])
  // Below what was searched for, a list that writes no such number.
  for (const list of [[['あ', '初', '88']], [['名前', '級', '点'], ['あ', '初', '88']], [['名前', '級', 'メモ'], ['あ', '初', ''], ['点', '88']]]) assert.deepEqual(sure(points(['受講番号', 'T-1'], ...list)), [true, 'whole', undefined])
  // The number is on the page and the value is read, but nothing says that they are one thing's.
  assert.deepEqual(sure(points(['修了者', 'T-1'], ['点', '88'])), [true, 'whole', undefined])
  for (const between of [[['注文No', '会社', '配送'], ['11042', 'あ', '出荷済み']], [['注文No', '配送'], ['11042', '出荷済み']], [['注文No', '2077'], ['配送', '出荷済み']], ['注文No：11042', '配送：出荷済み'], ['11042', '出荷済み']]) {
    assert.equal(shipped(['注文番号', '1042'], ...between).numberSure, undefined, JSON.stringify(between))
  }
})

test('the person sees the nearest numbers with a value whose own line says none, unless one of those lines holds a secret', () => {
  const op = operationOf(MADE_SITES.papers)
  const kept = (words: string, ...lines: Array<string | string[]>) => {
    const p = page(...lines), line = p.lines.findIndex(l => l.text.includes(words)) + 1
    const read = readPart(JSON.stringify({ answers: [{ item: 1, line, words, altered: false }] }), op, ['points'], p, 'T-1')!
    return createCarriedValues({ first: 1 }).keep({ userId: 'u', companyId: 'c', conversationId: 'v' }, 'x.test', ['点数'], read).map(v => v.from.line)
  }
  // Numbers that come after their values: the app cannot tell, the person can.
  assert.deepEqual(kept('72', ['点', '88'], ['受講番号', 'T-1'], ['点', '72'], ['受講番号', 'T-2']), ['受講番号 | T-1 … 点 | 72 … 受講番号 | T-2'])
  assert.deepEqual(kept('88', '受講番号', 'T-1', ['点', '88']), ['T-1 … 点 | 88'])
  assert.deepEqual(kept('88', ['受講番号', '点'], ['T-1', '88'], ['T-2', '72']), ['T-1 | 88'])
  assert.deepEqual(kept('88', ['受講番号', 'T-1', '仮パスワード', 'abcd'], ['点', '88']), [''])
  assert.deepEqual(kept('88', ['受講番号', 'T-1'], ['点', '88'], ['受講番号', 'T-2', '仮パスワード', 'abcd']), [''])
})
