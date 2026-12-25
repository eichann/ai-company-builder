/**
 * A 業務の関数's answer into the company's record by its number (`<<計算の答えN>>`; shared/browser-carried.ts,
 * electron/records/tools.ts). Two unlike subjects by their declarations alone: who a discount needs the OK of (a table, into
 * a new record) and how far a bill is from its order (a function over records, by an action).
 *
 * Guards:
 * - the app sends which value goes into which field (`computed`) and never the value itself; the server puts it in;
 * - a server that does not say it does so (`intoRecords`) is never sent one, and the AI is told to write the answer;
 * - never into a title, a note, a person, another record or a field of another kind, mixed with words, two computations at once, from another
 *   consultation or once it is old: nothing is sent;
 * - a refusal of the server's tells the AI nothing was kept and never to write the answer itself;
 * - whoever is asked before the write sees the field, the value, the function and what it was asked on;
 * - the consultation says a value is in only when the server wrote it; it and 経緯 say which function's answer it is; its name stays out for who does not use its plugin.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools, recordToolId } from '../electron/records/tools'
import { createClaudeConnection } from '../electron/agents/claude'
import { createCarriedValues } from '../electron/features/browser/carried-values'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { CARRIED_WORDS } from '../shared/browser-carried'
import { readCarriedRecordedCard } from '../shared/carried-recorded-card'
import { historyLines } from '../shared/record-views'
import type { AppCardPart } from '../shared/app-card'
import { parseTypeFile } from '../../shared/core/record-types'
import type { LedgerEntry } from '../../shared/core/record-ledger'

const typeOf = (name: string, label: string, fields: string, actions: string) => {
  const parsed = parseTypeFile(name, `---
label: ${label}
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
${fields}states: [open, closed]
initial: open
final: [closed]
actions:
${actions}---
`)
  assert.ok('definition' in parsed && parsed.definition, JSON.stringify(parsed))
  return parsed.definition
}
const BILL = typeOf('bill', '請求', '  difference: { label: 差額, kind: number, source: server }\n  due: { label: 期日, kind: date, source: server }\n  receipt: { label: 受付番号, kind: text, source: server }\n',
  '  set_difference: { label: 差額を入れる, from: [open], who: [ai], args: { difference: number, due: date, receipt: text }, optional: [due, receipt] }\n')
const DISCOUNT = typeOf('discount', '値引き', '  approver: { label: 承認する人, kind: text, source: server }\n  owner: { label: 担当, kind: person, source: server }\n',
  '  close: { label: 終える, from: [open], to: closed, who: [ai] }\n')

const APPROVER = {
  name: 'approver_of', label: '値引きの承認', readsRecords: false, intoRecords: true, inputs: [{ name: 'rate', kind: 'number', label: '値引き率（%）' }],
  outputs: [{ name: 'needed', kind: 'boolean' }, { name: 'approver', kind: 'text', label: '承認する人' }],
}
const DIFFERENCE = {
  name: 'difference', label: '発注との差', readsRecords: true, intoRecords: true, inputs: [{ name: 'number', kind: 'text', label: '発注番号' }],
  outputs: [{ name: 'difference', kind: 'number', label: '差' }, { name: 'last', kind: 'date', label: '最後の日' }, { name: 'bills', kind: 'list', of: { bill: 'record' } }],
}
const ANSWERS: Record<string, unknown> = { approver_of: { needed: true, approver: '部長' }, difference: { difference: 500, last: '2026-12-25', bills: [{ bill: 'bill-abcdef12' }] } }
const SCOPE = { userId: 'u1', companyId: 'co', conversationId: 'conv-1' }

interface World { computes?: unknown[]; refuse?: { status: number; code: string; error: string }; wrote?: boolean; putsIn?: boolean; sites?: boolean; scope?: 'act' | 'read' }
async function world({ computes = [APPROVER, DIFFERENCE], refuse, wrote = true, putsIn = true, sites = false, scope = 'act' }: World = {}) {
  let t = Date.parse('2026-12-25T01:00:00Z')
  const carried = createCarriedValues({ now: () => t, first: 1 })
  const writes: Array<{ path: string; body: Record<string, unknown> }> = []
  const cards: AppCardPart[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
    const path = new URL(url).pathname
    if (path.endsWith('/me/record-tokens')) return json(201, { token: 'acb_rec_co.' + 'a'.repeat(64), tokenId: 'tok-1', scope, expiresAt: 'x' })
    if (path === '/api/records-ai/types') return json(200, { types: [{ definition: BILL }, { definition: DISCOUNT }] })
    if (path === '/api/records-ai/plugins') return json(200, { plugins: [{ id: 'sample-flow', label: '見本の業務', operations: [], computes }] })
    const body = init.body ? JSON.parse(init.body as string) : {}
    if (path.endsWith('/ops/compute.run')) return json(200, { answer: ANSWERS[body.name] })
    if (path.startsWith('/api/records-ai/item')) {
      writes.push({ path, body })
      return refuse ? new Response(JSON.stringify({ success: false, error: refuse.error, code: refuse.code }), { status: refuse.status }) : json(200, { record: { id: 'bill-abcdef12' }, entry: wrote ? { version: 2, changes: putsIn ? Object.keys(body.computed?.fields ?? {}).map(field => ({ field })) : [] } : null })
    }
    return json(200, {})
  }) as unknown as typeof globalThis.fetch
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['better-auth.session_token=SECRET.sig'], fetch })
  const access = await api.openTurn('co', { conversationId: 'conv-1', agent: scope === 'act' ? 'claude-code' : 'codex', scope })
  const open = async (conversationId: string) => (await createRecordTools(access!, undefined, {
    companyId: 'co', conversationId, answersToSites: sites, onAppCard: c => cards.push(c), newId: () => 'card-1',
    carriedValue: n => carried.find({ ...SCOPE, conversationId }, n), keepAnswers: a => carried.keepAnswers({ ...SCOPE, conversationId }, a),
  }))!
  const tools = await open('conv-1')
  const call = async (name: string, input: unknown, by = tools) => JSON.parse(await by.execute(name, input))
  return {
    tools, carried, writes, cards, call, open, later: (ms: number) => { t += ms },
    approver: () => call('sample-flow__calc-approver_of', { rate: 16 }), difference: () => call('sample-flow__calc-difference', { number: 'P-1' }),
    act: (args: Record<string, unknown>) => call('bill__set_difference', { id: 'bill-abcdef12', expectedVersion: 1, ...args }),
    create: (fields: Record<string, unknown>, rest = {}) => call('records_create', { type: 'discount', title: '値引き', fields, ...rest }),
  }
}

test('the answer goes in by its number: the body says which value into which field, never the value (a table into a new record, a function by an action)', async () => {
  const w = await world()
  const said = await w.approver()
  assert.deepEqual(said.carry, { approver: '<<計算の答え1>>' })
  assert.equal(said.carryNote, CARRIED_WORDS.calcRecordIntro, 'no site is spoken of where none can be written')
  await w.create({ approver: '<<計算の答え1>>' })
  assert.deepEqual((await w.difference()).carry, { difference: '<<計算の答え2>>', last: '<<計算の答え3>>' })
  await w.act({ difference: '<<計算の答え2>>', due: ' <<計算の答え3>> ', note: '確かめました' })
  assert.deepEqual(w.writes, [
    { path: '/api/records-ai/item', body: { type: 'discount', title: '値引き', fields: {}, computed: { plugin: 'sample-flow', name: 'approver_of', input: { rate: 16 }, answer: ANSWERS.approver_of, fields: { approver: 'approver' } } } },
    { path: '/api/records-ai/item/bill-abcdef12/actions/set_difference', body: { expectedVersion: 1, note: '確かめました', args: {}, computed: { plugin: 'sample-flow', name: 'difference', input: { number: 'P-1' }, answer: ANSWERS.difference, fields: { difference: 'difference', due: 'last' } } } },
  ])
  // Said in the consultation once the server took it.
  const shown = w.cards.map(c => readCarriedRecordedCard(c.data))
  assert.deepEqual(shown.map(c => [c?.items, c?.computed]), [
    [[], [{ label: '承認する人', value: '部長', calc: '値引きの承認' }]],
    [[], [{ label: '差額', value: '500', calc: '発注との差' }, { label: '期日', value: '2026-12-25', calc: '発注との差' }]],
  ])
})

test('when the server wrote nothing (made before, or nothing to change), no value is said to be in the record', async () => {
  const w = await world({ wrote: false })
  await w.approver()
  await w.difference()
  await w.create({ approver: '<<計算の答え1>>' })
  await w.act({ difference: '<<計算の答え2>>' })
  assert.deepEqual([w.writes.length, w.cards], [2, []])
  // Nor one read off a site.
  const [read] = w.carried.keep(SCOPE, 'a.example.test', ['受付番号'], [{ value: { kind: 'code', value: 'R-1' }, line: 'R-1' }])
  await w.act({ difference: 1, receipt: `<<読んだ値${read.number}>>` })
  assert.deepEqual([w.writes.length, (w.writes[2].body.args as { receipt: unknown }).receipt, w.cards], [3, 'R-1', []])
  // A server gone back to a version that leaves `computed` unread made the record with the field empty.
  const older = await world({ putsIn: false })
  await older.approver()
  await older.create({ approver: '<<計算の答え1>>' })
  assert.deepEqual([older.writes.length, older.cards], [1, []])
})

test('a server that does not put an answer in itself is sent none: the AI is told to write the answer, and the field takes no number', async () => {
  const w = await world({ computes: [{ ...APPROVER, intoRecords: undefined }, { ...DIFFERENCE, intoRecords: undefined }], sites: true })
  assert.equal((await w.approver()).carryNote, CARRIED_WORDS.calcIntro)
  assert.deepEqual(await w.create({ approver: '<<計算の答え1>>' }), { error: CARRIED_WORDS.calcInRecord })
  await w.difference()
  assert.ok((await w.act({ difference: '<<計算の答え2>>' })).error)
  assert.deepEqual(w.writes, [])
  const plain = await world({ computes: [{ ...APPROVER, intoRecords: undefined }] })
  assert.equal((await plain.approver()).carry, undefined, 'nowhere to carry it')
  // An agent that may only read is told of no record to write.
  assert.equal((await (await world({ scope: 'read' })).approver()).carry, undefined)
})

test('only a whole number in a field that takes a value: anything else sends nothing', async () => {
  const w = await world()
  await w.approver()
  await w.difference()
  for (const [asked, words] of [
    [() => w.create({ approver: '<<計算の答え1>>さん' }), CARRIED_WORDS.recordMisplaced],
    [() => w.create({ approver: '<<読んだ値1>>' }), CARRIED_WORDS.recordMisplaced],
    [() => w.create({ owner: '<<計算の答え1>>' }), CARRIED_WORDS.recordMisplaced],
    [() => w.create({ nothing: '<<計算の答え1>>' }), CARRIED_WORDS.recordMisplaced],
    [() => w.create({}, { title: '<<計算の答え1>>' }), CARRIED_WORDS.recordMisplaced],
    [() => w.act({ difference: 1, note: '<<計算の答え2>>' }), CARRIED_WORDS.recordMisplaced],
    [() => w.act({ difference: '<<計算の答え9>>' }), CARRIED_WORDS.calcRecordGone(9)],
    [() => w.act({ difference: '<<計算の答え2>>', due: '<<計算の答え1>>' }), CARRIED_WORDS.calcRecordTwo],
    // An answer of another kind than the field's, which the server would refuse.
    [() => w.create({ approver: '<<計算の答え2>>' }), CARRIED_WORDS.calcRecordKind('承認する人')],
    [() => w.act({ difference: '<<計算の答え3>>' }), CARRIED_WORDS.calcRecordKind('差額')],
  ] as const) assert.deepEqual(await asked(), { error: words })
  const other = await w.open('conv-2')
  assert.deepEqual(await w.call('records_create', { type: 'discount', title: '値引き', fields: { approver: '<<計算の答え1>>' } }, other), { error: CARRIED_WORDS.calcRecordGone(1) })
  w.later(3 * 60 * 60_000)
  assert.deepEqual(await w.create({ approver: '<<計算の答え1>>' }), { error: CARRIED_WORDS.calcRecordGone(1) })
  assert.deepEqual([w.writes, w.cards], [[], []])
})

test('of two computations in one write, one goes by its number and the other as it was answered', async () => {
  const w = await world()
  await w.approver()
  await w.difference()
  await w.act({ difference: '<<計算の答え2>>', due: '2026-12-28' })
  assert.deepEqual(w.writes.map(x => [x.body.args, (x.body.computed as { fields: unknown }).fields]), [[{ due: '2026-12-28' }, { difference: 'difference' }]])
  assert.deepEqual(w.cards.map(c => readCarriedRecordedCard(c.data)?.computed), [[{ label: '差額', value: '500', calc: '発注との差' }]])
})

test('refused by the server, nothing is said to be kept, and the AI never writes the answer itself instead', async () => {
  for (const [code, again] of [['COMPUTE_CHANGED', true], ['COMPUTE_BUSY', true], ['COMPUTE_NOT_USABLE', false], ['COMPUTE_FAILED', false]] as const) {
    const w = await world({ refuse: { status: 409, code, error: '画面でもう一度' } })
    await w.approver()
    const said = await w.create({ approver: '<<計算の答え1>>' })
    assert.equal(said.code, code)
    assert.match(said.next, /^記録には何も残していません。.*答えを自分で書かずに/)
    assert.equal(/もう一度計算し、新しい番号で/.test(said.next), again)
    assert.deepEqual(w.cards, [])
  }
})

test('asked before the write, the member sees the field, the value, the function and what it was asked on', async () => {
  const w = await world()
  await w.difference()
  const asked: Array<string | undefined> = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let options: any
  const connection = createClaudeConnection({
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', getShellEnv: () => ({}),
    requestToolApproval: async (_name, _input, _id, _session, reason) => { asked.push(reason); return { approved: false } },
  }, ((_id: string, o: unknown) => { options = o; return {} }) as never)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  connection.createChatModel({ records: w.tools, workingDirectory: '/w', appSessionId: 's', privateReads: { context: { root: '/w', getPrivateFolders: () => [] }, state: { folders: new Set(['秘']) } } } as any)
  const input = { id: 'bill-abcdef12', expectedVersion: 1, difference: '<<計算の答え1>>' }
  const line = /「差額」に入る値：500（会社の記録を読んで \d+\/\d+ \d\d:\d\d に計算。計算「発注との差」の「差」（入れた値：発注番号 P-1））/
  await options.canUseTool(recordToolId('bill__set_difference'), input, { toolUseID: 't1' })
  assert.match(asked[0] ?? '', line)
  // A call that names no value says nothing more than before.
  await options.canUseTool(recordToolId('bill__set_difference'), { ...input, difference: 3 }, { toolUseID: 't2' })
  assert.equal(asked[1], undefined)
  // The other question before a call: the consultation read a private folder.
  await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: recordToolId('bill__set_difference'), tool_input: input, tool_use_id: 't3' })
  assert.match(asked[2] ?? '', line)
  assert.notEqual(asked[2]?.split('\n')[0].startsWith('「差額」'), true)
})

test('経緯 says which function\'s answer it is, without its name for who does not use its plugin', () => {
  const entry = (label: string) => ({ recordId: 'bill-abcdef12', version: 2, action: 'set_difference', fromState: null, toState: null, note: '', actorKind: 'ai', actorId: 'claude-code', at: '2026-12-25T01:00:00Z', changes: [{ field: 'difference', before: null, after: 500 }], computed: [{ field: 'difference', label }] }) as unknown as LedgerEntry & { computed: Array<{ field: string; label: string }> }
  assert.equal(historyLines([entry('発注との差')], BILL, {})[0].text, 'AI：差額を入れる。「差額」の「500」は、計算「発注との差」の答えです')
  assert.equal(historyLines([entry('計算')], BILL, {})[0].text, 'AI：差額を入れる。「差額」の「500」は、計算の答えです')
})

test('a consultation carries an answer to its records also where no site can be written', async () => {
  const carried = createCarriedValues({ first: 1 })
  const bodies: unknown[] = []
  const access = {
    scope: 'act', async close() {},
    async call(_m: string, path: string, body?: { name?: string }) {
      if (path === '/types') return { types: [{ definition: BILL }] }
      if (path === '/plugins') return { plugins: [{ id: 'sample-flow', label: '見本', operations: [], computes: [DIFFERENCE] }] }
      if (path.includes('/ops/')) return { answer: ANSWERS.difference }
      bodies.push(body)
      return { record: { id: 'bill-abcdef12' } }
    },
  }
  const deps = {
    records: { openTurnFor: async () => ({ access }) }, history: { get: () => null }, claudeCli: {}, config: { load: () => ({}) }, shellEnv: { env: () => ({}) }, chatHistory: { changed: () => {} },
    browserWorks: {
      available: () => false, carriedValue: (companyId: string, conversationId: string, n: number) => carried.find({ userId: 'u1', companyId, conversationId }, n),
      keepAnswers: (companyId: string, conversationId: string, answers: Parameters<typeof carried.keepAnswers>[1]) => carried.keepAnswers({ userId: 'u1', companyId, conversationId }, answers),
    },
  } as unknown as ChatServerConfigDeps
  const tools = await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', conversationId: 'c-1', agent: 'claude-code', actions: true })
  assert.ok(tools && 'execute' in tools)
  const said = JSON.parse(await tools.execute('sample-flow__calc-difference', { number: 'P-1' }))
  assert.equal(said.carryNote, CARRIED_WORDS.calcRecordIntro)
  await tools.execute('bill__set_difference', { id: 'bill-abcdef12', expectedVersion: 1, difference: said.carry.difference })
  assert.equal((bodies[0] as { computed: { fields: unknown } }).computed !== undefined, true)
})
