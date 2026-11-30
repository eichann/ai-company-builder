// 「まとめて片づける案」 (settle-proposals.ts, とまり design N12 / D19, piece T9): in a narrowed turn the AI never completes,
// it proposes; the member's one press settles each ticked record as their own action.
// Guards (each fails when removed):
// - the card carries only the actions that end or accept a record at the member's request (`settleActionOf`);
// - the tool is offered only in a turn without the actions at request (a narrowed turn) that the member started, and that
//   turn has no direct 完了 / 終わりにする / undo tool (the AI path cannot complete);
// - the tool writes nothing (only reads with the turn's token) and keeps ids only on the card (no title);
// - after a renewal of the turn's token it answers the fixed words;
// - nothing changes without the press (reading the card reads only);
// - the press acts on ticked records only, each read again and acted on at the card's version; a version moved since is
//   skipped (never acted on), and so is a VERSION_CONFLICT; ［取り消す］ undoes exactly the entry the press made;
// - main's `tasks:act` hands back the entry it made (what ［取り消す］ needs);
// - the card survives a save and a restart (stored as `settleProposals`, read strictly, a title never kept).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { createTasksApi } from '../electron/features/tasks/ipc'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { TOMARI_TOOLS } from '../shared/tomari-tools'
import type { AppCardPart } from '../shared/app-card'
import { readSettleProposalCard, SETTLE_PROPOSAL_NOTE, SETTLE_PROPOSAL_PART_TYPE, settleActionOf, settleTargets, type SettleProposalCardRef } from '../shared/settle-proposals'
import { pressSettleProposal, readSettleItems, undoSettled, type SettleProposalPort } from '../src/features/chat/api'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from '../src/features/chat/chatSessionMessages'

const A = 'task-0123456789abcdef'
const B = 'task-0123456789abcdee'
const R = 'reply_request-0123456789ab'
const C = 'task-0123456789abcded'
const types = coreTypeDefinitions()
const typeOf = (name: string) => types.find(t => t.name === name)!

test('the card carries only the actions that end or accept a record at the member\'s request', () => {
  const allowed = (type: string, action: string) => settleActionOf(typeOf(type), action)?.label ?? null
  assert.equal(allowed('task', 'complete'), '完了にする')
  assert.equal(allowed('task', 'cancel'), 'アーカイブする')
  assert.equal(allowed('task', 'accept'), '引き受ける')
  assert.equal(allowed('reply_request', 'close'), '終わりにする')
  assert.equal(allowed('reply_request', 'replied_elsewhere'), 'もう返した')
  assert.equal(allowed('interaction', 'settle'), '済んだ')
  // Corrections of words, a person's own choices, nothing the member could ask their AI for, and unknown names: never.
  for (const [type, action] of [['task', 'retitle'], ['task', 'set_purpose'], ['task', 'set_reviewer'], ['task', 'decline'], ['task', 'start'], ['task', 'reopen'], ['task', 'set_due'], ['project', 'set_owner'], ['task', 'constructor'], ['task', 'nope']]) {
    assert.equal(allowed(type, action), null, `${type}.${action}`)
  }
  // A company's or a plugin's action that needs an approval first, or an argument the press cannot give: never.
  const complete = typeOf('task').actions.complete
  const own = (a: Partial<typeof complete>) => settleActionOf({ name: 'deal', actions: { win: { ...complete, ...a } } }, 'win')
  assert.ok(own({}))
  assert.equal(own({ approval: 'prior' }), null)
  assert.equal(own({ args: { amount: 'number' } }), null)
})

type Rec = { id: string; type: string; state: string; version: number; title?: string; fields?: Record<string, unknown> }
const ME = 'u-me'
const mine = { assignee: ME, requested_by: 'u-boss' }

async function turn(opts: { memberTurn?: boolean; narrowed?: boolean; records?: Rec[]; expired?: boolean; memberId?: string | null; noCards?: boolean } = {}) {
  const seen: Array<{ url: string; method: string }> = []
  const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
  let issued = 0
  const records = opts.records ?? [{ id: A, type: 'task', state: 'todo', version: 4, title: '見積を直す', fields: mine }]
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET' })
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    if (url.endsWith('/me/record-tokens')) {
      issued += 1
      return json(201, { token: `acb_rec_co.${String(issued).repeat(64).slice(0, 64)}`, tokenId: `tok-${issued}`, scope: 'act', expiresAt: issued === 1 && opts.expired ? '2000-01-01T00:00:00.000Z' : '2999-01-01T00:00:00.000Z', memberTurn: body?.memberTurn === true })
    }
    if (url.endsWith('/api/records-ai/types')) return json(200, { types: types.map(definition => ({ definition })) })
    if (url.endsWith('/api/records-ai/plugins')) return json(200, { plugins: [] })
    const item = records.find(r => url.endsWith(`/api/records-ai/item/${r.id}`))
    if (item && opts.expired && issued === 1) return new Response(JSON.stringify({ error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' }), { status: 401 })
    if (item) return json(200, { record: item })
    if (url.includes('/api/records-ai/item/')) return new Response(JSON.stringify({ error: 'Not found', code: 'RECORD_NOT_FOUND' }), { status: 404 })
    return json(200, {})
  }) as unknown as typeof globalThis.fetch
  const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch, retryDelayMs: 0, runOf: () => null })
  const access = (await api.openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act', renewExpired: true, ...(opts.memberTurn ? { memberTurn: true } : {}) }))!
  const cards: SettleProposalCardRef[] = []
  let n = 0
  const tools = await createRecordTools(access, undefined, {
    companyId: 'co', conversationId: 'conv-1', newId: () => `card-${++n}`, ...(opts.noCards ? {} : { onAppCard: (p: AppCardPart) => { if (p.type === SETTLE_PROPOSAL_PART_TYPE) cards.push(p.data as SettleProposalCardRef) } }), memberId: opts.memberId === undefined ? ME : opts.memberId,
    ...(opts.narrowed ? { tools: TOMARI_TOOLS } : {}),
  })
  return { tools, cards, seen }
}

test('offered only in a narrowed turn the member started — and that turn has no tool that completes or undoes', async () => {
  const narrowed = await turn({ memberTurn: true, narrowed: true })
  const names = narrowed.tools.specs.map(s => s.name)
  assert.ok(names.includes('records_propose_settle'))
  for (const direct of ['task__complete', 'task__cancel', 'task__accept', 'reply_request__close', 'reply_request__replied_elsewhere', 'interaction__settle', 'records_undo']) {
    assert.ok(!names.includes(direct), direct)
  }
  assert.match(narrowed.tools.instructions, /records_propose_settle/)
  // An ordinary consultation keeps today's direct tools (11/26 decision) and gets no card; a turn not the member's gets neither.
  const ordinary = await turn({ memberTurn: true })
  assert.ok(!ordinary.tools.specs.some(s => s.name === 'records_propose_settle'))
  assert.ok(ordinary.tools.specs.some(s => s.name === 'task__complete'))
  const notMine = await turn({ narrowed: true })
  assert.ok(!notMine.tools.specs.some(s => s.name === 'records_propose_settle'))
})

test('a turn that cannot show cards is offered neither the settle card nor 「部署に出す案」 (no proposal the member would not see)', async () => {
  const names = (await turn({ memberTurn: true, narrowed: true, noCards: true })).tools.specs.map(s => s.name)
  assert.ok(!names.includes('records_propose_settle'))
  assert.ok(!names.some(n => /share/.test(n)), names.join(','))
  const withCards = (await turn({ memberTurn: true, narrowed: true })).tools.specs.map(s => s.name)
  assert.ok(withCards.includes('records_propose_settle') && withCards.some(n => /share/.test(n)), 'the same turn with cards gets both (self-test)')
})

test('the tool writes nothing: it reads each record with the turn\'s token and draws one card of ids, actions and versions', async () => {
  const t = await turn({ memberTurn: true, narrowed: true, records: [
    { id: A, type: 'task', state: 'todo', version: 4, title: '見積を直す', fields: mine },
    { id: B, type: 'task', state: 'done', version: 9, title: '終わったもの', fields: mine },
    { id: R, type: 'reply_request', state: 'open', version: 2, title: '返事のお願い', fields: { assignee: ME } },
    // Someone else's やること the member only asked for: an admin or requester could end it on screen, the card never carries it.
    { id: C, type: 'task', state: 'todo', version: 3, title: '人のやること', fields: { assignee: 'u-other', requested_by: ME } },
  ] })
  const answer = JSON.parse(await t.tools.execute('records_propose_settle', { items: [
    { id: A, action: 'complete' }, { id: B, action: 'complete' }, { id: R, action: 'close' },
    { id: 'task-ffffffffffffffff', action: 'complete' }, { id: A, action: 'complete' }, { id: R, action: 'retitle' }, { id: C, action: 'complete' },
  ] })) as { proposed?: Array<{ id: string }>; notOnCard?: Array<{ id: string; reason: string }>; shown?: string }
  assert.deepEqual(answer.proposed?.map(p => p.id), [A, R])
  // A finished one (state), an unreadable one and someone else's are left out with a reason.
  assert.deepEqual(answer.notOnCard?.map(l => l.id).sort(), [B, C, 'task-ffffffffffffffff'].sort())
  assert.match(answer.shown!, /まだ何も変えていません/)
  assert.equal(t.cards.length, 1)
  assert.deepEqual(t.cards[0].items, [
    { recordId: A, action: 'complete', label: '完了にする', version: 4 },
    { recordId: R, action: 'close', label: '終わりにする', version: 2 },
  ])
  assert.ok(!JSON.stringify(t.cards).includes('見積を直す'), 'no title on the card')
  assert.deepEqual(t.seen.filter(s => s.method !== 'GET' && !s.url.includes('/me/record-tokens')), [])
  // Nothing that can be settled: no card at all.
  const none = await turn({ memberTurn: true, narrowed: true })
  assert.equal((JSON.parse(await none.tools.execute('records_propose_settle', { items: [{ id: A, action: 'start' }] })) as { code?: string }).code, 'NOTHING_TO_SETTLE')
  assert.equal(none.cards.length, 0)
  // Who the member is unknown (nobody signed in): nothing goes on a card.
  const nobody = await turn({ memberTurn: true, narrowed: true, memberId: null })
  assert.equal((JSON.parse(await nobody.tools.execute('records_propose_settle', { items: [{ id: A, action: 'complete' }] })) as { code?: string }).code, 'NOTHING_TO_SETTLE')
})

test('after the turn\'s token was issued again (the member\'s-turn mark gone), the tool answers the fixed words and draws nothing', async () => {
  const t = await turn({ memberTurn: true, narrowed: true, expired: true })
  const answer = JSON.parse(await t.tools.execute('records_propose_settle', { items: [{ id: A, action: 'complete' }] })) as { code?: string }
  assert.equal(answer.code, 'TURN_RENEWED')
  assert.equal(t.cards.length, 0)
})

const CARD: SettleProposalCardRef = {
  id: 'c1', companyId: 'co', conversationId: 'conv-1', at: '2026-11-30T00:00:00.000Z',
  items: [
    { recordId: A, action: 'complete', label: '完了にする', version: 4 },
    { recordId: B, action: 'complete', label: '完了にする', version: 7 },
    { recordId: R, action: 'close', label: '終わりにする', version: 2 },
  ],
}

function port(versions: Record<string, number | 'gone'>, acts: Record<string, { success: true; entryVersion?: number } | { success: false; code: string; error: string }> = {}, undoAnswer?: { success: false; code: string | null; error: string }) {
  const reads: string[] = []
  const acted: Array<[string, string, unknown]> = []
  const undone: Array<[string, string, number, number]> = []
  const p: SettleProposalPort = {
    getConsultationTopics: (async (_c: string, ids: string[]) => {
      reads.push(...ids.map(id => `topic:${id}`))
      return { success: true, topics: Object.fromEntries(ids.filter(id => versions[id] !== undefined).map(id => [id, versions[id] === 'gone' ? null
        : { own: { id, title: `件名-${id.slice(-2)}`, thing: 'task', typeLabel: null, kindName: 'やること', stateLabel: '未着手' }, bundle: null }])) }
    }) as never,
    getRecordCard: (async (_c: string, id: string) => {
      reads.push(id)
      const v = versions[id]
      return v === 'gone' || v === undefined ? { success: false, offline: false, notFound: true, error: 'x' }
        : { success: true, card: { version: v, record: { id, title: `件名-${id.slice(-2)}`, stateLabel: '未着手' } } }
    }) as never,
    actOnTask: (async (companyId: string, id: string, input: unknown) => {
      acted.push([companyId, id, input])
      return acts[id] ?? { success: true, recordId: id, entryVersion: (versions[id] as number) + 1 }
    }) as never,
    undoTaskAction: (async (companyId: string, id: string, version: number, expected: number) => {
      undone.push([companyId, id, version, expected])
      return undoAnswer ?? { success: true, recordId: id }
    }) as never,
  }
  return { p, reads, acted, undone }
}

test('nothing changes without the press: showing the card only reads (a plain read, never 「開いた」), with the member\'s session', async () => {
  const h = port({ [A]: 4, [R]: 'gone' })
  const now = await readSettleItems(CARD, h.p)
  assert.deepEqual(now[A], { kind: 'seen', title: '件名-ef', stateLabel: '未着手' })
  assert.deepEqual(now[R], { kind: 'unseen' })
  assert.deepEqual(now[B], { kind: 'unknown' })
  assert.deepEqual(h.acted, [])
  assert.ok(h.reads.every(r => r.startsWith('topic:')), 'not the card read, which tells the server it was opened')
  // Only what the member is shown now may be pressed: never one loading, unread or out of sight (Codex review).
  assert.deepEqual([...settleTargets(CARD, new Set([A, B, R]), now)], [A])
  assert.deepEqual([...settleTargets(CARD, new Set([A, B, R]), null)], [])
  assert.deepEqual([...settleTargets(CARD, new Set([B]), now)], [])
})

test('one press settles every ticked record as the member\'s action at the card\'s version; unticked ones are not touched', async () => {
  const h = port({ [A]: 4, [B]: 7, [R]: 2 })
  const out = await pressSettleProposal(CARD, new Set([A, R]), h.p)
  assert.deepEqual(out[A], { kind: 'done', undoVersion: 5 })
  assert.deepEqual(out[R], { kind: 'done', undoVersion: 3 })
  assert.deepEqual(out[B], { kind: 'untouched' })
  assert.deepEqual(h.acted, [
    ['co', A, { action: 'complete', expectedVersion: 4, note: SETTLE_PROPOSAL_NOTE }],
    ['co', R, { action: 'close', expectedVersion: 2, note: SETTLE_PROPOSAL_NOTE }],
  ])
  assert.ok(!h.reads.includes(B), 'an unticked record is not even read')
  // ［取り消す］ undoes exactly the entry that press made.
  assert.deepEqual(await undoSettled('co', A, 5, h.p), { kind: 'undone' })
  assert.deepEqual(h.undone, [['co', A, 5, 5]])
  // Undone already or changed since: no use pressing again; any other refusal (off line) may be tried again.
  assert.deepEqual(await undoSettled('co', A, 5, port({ [A]: 5 }, {}, { success: false, code: 'CHANGED_SINCE', error: 'x' }).p), { kind: 'stale' })
  assert.deepEqual(await undoSettled('co', A, 5, port({ [A]: 5 }, {}, { success: false, code: null, error: 'つながりません' }).p), { kind: 'retry', text: 'つながりません' })
})

test('a record changed since the card was made is skipped and said so; a refusal is the server\'s words; one gone is gone', async () => {
  const h = port({ [A]: 5, [B]: 7, [R]: 'gone' }, { [B]: { success: false, code: 'VERSION_CONFLICT', error: 'x' } })
  const out = await pressSettleProposal(CARD, new Set([A, B, R]), h.p)
  assert.deepEqual(out[A], { kind: 'changed' })
  assert.deepEqual(out[B], { kind: 'changed' })
  assert.deepEqual(out[R], { kind: 'gone' })
  assert.deepEqual(h.acted.map(a => a[1]), [B], 'a moved version is never acted on')
  const refused = port({ [A]: 4, [B]: 7, [R]: 2 }, { [A]: { success: false, code: 'NOT_ALLOWED', error: 'この操作はできません。' } })
  assert.deepEqual((await pressSettleProposal(CARD, new Set([A]), refused.p))[A], { kind: 'error', text: 'この操作はできません。' })
})

test('main\'s tasks:act hands back the entry it made', async () => {
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} }, now: () => 0,
    fetch: (async () => new Response(JSON.stringify({ success: true, data: { record: { id: A }, entry: { version: 5 } } }), { status: 200 })) as unknown as typeof fetch,
  })
  assert.deepEqual(await api.act('co1', A, { action: 'complete', expectedVersion: 4 }), { success: true, recordId: A, entryVersion: 5 })
})

test('the card survives a save and a restart, ids only; a malformed or repeated item is left out', () => {
  const ui = { id: 'm1', role: 'assistant' as const, parts: [{ type: 'text' as const, text: '3件をカードにしました。' }, { type: SETTLE_PROPOSAL_PART_TYPE, id: 'settle-proposal-c1', data: CARD }] }
  const stored = uiMessageToSessionMessage(ui as never, new Date())
  assert.deepEqual(stored.settleProposals, [CARD])
  const back = sessionMessageToUIMessage(stored)
  assert.deepEqual(back.parts.filter(p => p.type === SETTLE_PROPOSAL_PART_TYPE).map(p => (p as { data?: unknown }).data), [CARD])
  const read = readSettleProposalCard({ ...CARD, title: '見積', items: [{ ...CARD.items[0], title: '見積を直す' }, CARD.items[0], { recordId: '../x', action: 'complete', label: 'x', version: 1 }, { ...CARD.items[2], action: 'Close' }] })
  assert.deepEqual(read?.items, [CARD.items[0]])
  assert.ok(!JSON.stringify(read).includes('見積'))
  assert.equal(readSettleProposalCard({ ...CARD, items: [] }), undefined)
})
