/**
 * 「任せる案」 (client/shared/work-proposals.ts; design 2026-12-19 §3.2). Guards (each test fails when its guard is removed):
 * - the AI's tool exists only in a turn the member started (their own words, an act token not bound to a run) that can show
 *   a card, and writes nothing: it never calls the server, it only draws the card with the conversation's link;
 * - a stored card is read strictly;
 * - ［任せる］ is the member's own press with their session: exactly the card as shown, the place chosen, handed over at once
 *   (`confirm: true`) from the chat; anything else (a phone draft, a draft not confirmed, a bad shape) is never sent.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RecordTurnAccess } from '../electron/records/api'
import { workProposalProvider } from '../electron/records/work-proposal-tool'
import { createWorksApi } from '../electron/features/works/ipc'
import { readWorkProposalCard, workInputOfCard, WORK_PROPOSAL_PART_TYPE, type WorkProposalCardRef } from '../shared/work-proposals'
import type { AppCardPart } from '../shared/app-card'

function fakeAccess(opts: { memberTurn?: boolean; scope?: 'read' | 'act'; boundToRun?: boolean } = {}) {
  const calls: string[] = []
  const access: RecordTurnAccess = {
    scope: opts.scope ?? 'act', memberTurn: opts.memberTurn ?? true, ...(opts.boundToRun ? { boundToRun: true } : {}),
    async call(method, p) { calls.push(`${method} ${p}`); return {} },
    async close() {},
  }
  return { access, calls }
}

async function tool(opts: Parameters<typeof fakeAccess>[0] = {}, withCard = true) {
  const { access, calls } = fakeAccess(opts)
  const cards: WorkProposalCardRef[] = []
  const provider = workProposalProvider('co', {
    conversationId: 'conv-1', newId: () => 'card-1', now: () => new Date('2026-12-20T10:00:00.000Z'),
    ...(withCard ? { onAppCard: (p: AppCardPart) => { if (p.type === WORK_PROPOSAL_PART_TYPE) cards.push(p.data as WorkProposalCardRef) } } : {}),
  })
  const made = await provider(access)
  const run = async (input: unknown) => JSON.parse(await made!.execute('works_propose', input)) as { proposed?: boolean; code?: string }
  return { made, run, cards, calls }
}

const INPUT = {
  title: '競合30社の比較表', goal: '競合30社の料金と強みを調べ、比較表と提案にまとめる', inputs: ['営業部'], doneWhen: '30社の比較表と提案の下書き',
  due: '2026-12-25', checker: null, place: 'auto', kind: 'company',
}

test('任せる案は、本人が始めた相談の中で、カードを出せるときだけ出せる（人のいない実行・読むだけの通行証では出さない）', async () => {
  assert.ok((await tool()).made)
  for (const opts of [{ memberTurn: false }, { scope: 'read' as const }, { boundToRun: true }]) assert.equal((await tool(opts)).made, null, JSON.stringify(opts))
  assert.equal((await tool({}, false)).made, null)
})

test('AI は案を出すだけで、何も作らない（サーバーを呼ばず、会話へのリンクを持つカードだけ）', async () => {
  const { run, cards, calls } = await tool()
  assert.equal((await run(INPUT)).proposed, true)
  assert.deepEqual(calls, [])
  assert.deepEqual(cards[0], { id: 'card-1', companyId: 'co', conversationId: 'conv-1', ...INPUT, at: '2026-12-20T10:00:00.000Z' })
  assert.equal((await run({ ...INPUT, title: '一行目\n二行目' })).code, 'BAD_INPUT')
  assert.equal((await run({ ...INPUT, place: 'server' })).code, 'BAD_INPUT')
  // What the press would send must parse too: blank words, an impossible date, a folder that is only slashes.
  for (const bad of [{ title: '   ' }, { due: '2026-02-31' }, { inputs: ['/'] }]) assert.equal((await run({ ...INPUT, ...bad })).code, 'BAD_INPUT', JSON.stringify(bad))
  assert.equal(cards.length, 1)
})

test('通行証が本人の言葉でなくなった後（作り直された後）は、出した道具でもカードを出さない', async () => {
  const { access } = fakeAccess()
  const cards: unknown[] = []
  const made = await workProposalProvider('co', { conversationId: 'conv-1', onAppCard: p => { cards.push(p) } })(access)
  ;(access as { memberTurn?: boolean }).memberTurn = false
  assert.equal((JSON.parse(await made!.execute('works_propose', INPUT)) as { code?: string }).code, 'NOT_ASKED')
  assert.equal(cards.length, 0)
})

test('保存されたカードは厳しく読む（形の違うものは描かない・残さない）', () => {
  const card = { id: 'card-1', companyId: 'co', conversationId: 'conv-1', ...INPUT, at: '2026-12-20T10:00:00.000Z' }
  assert.deepEqual(readWorkProposalCard(card), card)
  for (const bad of [{ place: 'server' }, { kind: 'anything' }, { due: '明日' }, { checker: 'a b' }, { inputs: 'x' }, { title: '' }]) {
    assert.equal(readWorkProposalCard({ ...card, ...bad }), undefined, JSON.stringify(bad))
  }
  assert.equal(readWorkProposalCard({ ...card, conversationId: '../x' })?.conversationId, null)
})

test('［任せる］は本人のセッションで、カードどおりの内容と選んだ場所を、すぐ任せる形で送る', async () => {
  const sent: Array<{ url: string; body: unknown; cookie: string | null }> = []
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), cookie: new Headers(init.headers).get('Cookie') })
    return new Response(JSON.stringify({ success: true, data: { id: 'wk_x', state: 'waiting', line: 'PCでアプリを開くと始まります。' } }), { status: 201 })
  }) as unknown as typeof globalThis.fetch
  const api = createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn: () => {} } })
  const card = readWorkProposalCard({ id: 'card-1', companyId: 'co', conversationId: 'conv-1', ...INPUT, at: '2026-12-20T10:00:00.000Z' })!
  const r = await api.create('co', workInputOfCard(card, 'pc'))
  assert.deepEqual(r, { success: true, work: { id: 'wk_x', state: 'waiting', line: 'PCでアプリを開くと始まります。' } })
  assert.equal(sent[0].url, 'https://acb.example/api/companies/co/me/works')
  assert.equal(sent[0].cookie, 's=1')
  assert.deepEqual(sent[0].body, { ...INPUT, place: 'pc', source: 'chat', conversationId: 'conv-1', ref: 'card-1', confirm: true })
  // Never from here: a phone draft, a press that does not hand over, a bad shape, another company id's shape.
  for (const bad of [{ ...workInputOfCard(card), source: 'phone', conversationId: null }, { ...workInputOfCard(card), confirm: false }, { ...workInputOfCard(card), place: 'server' }, { ...workInputOfCard(card), ref: null }]) {
    assert.equal((await api.create('co', bad)).success, false)
  }
  assert.equal((await api.create('../co', workInputOfCard(card))).success, false)
  assert.equal(sent.length, 1)
})

test('サーバーの断りは平らな日本語のまま伝え、つながらないときは何も任せていないと言う', async () => {
  const refuse = (async () => new Response(JSON.stringify({ error: '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。', code: 'WORK_PLACE' }), { status: 409 })) as unknown as typeof globalThis.fetch
  const card = readWorkProposalCard({ id: 'card-1', companyId: 'co', conversationId: 'conv-1', ...INPUT, at: '2026-12-20T10:00:00.000Z' })!
  const r = await createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch: refuse, log: { warn: () => {} } }).create('co', workInputOfCard(card))
  assert.deepEqual(r, { success: false, offline: false, code: 'WORK_PLACE', error: '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。' })
  const down = (async () => { throw new Error('down') }) as unknown as typeof globalThis.fetch
  const d = await createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch: down, log: { warn: () => {} } }).create('co', workInputOfCard(card))
  assert.equal(d.success, false)
  assert.equal(!d.success && d.offline, true)
})
