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
  due: '2026-12-25', checker: null, kind: 'company',
}
const CARD = { id: 'card-1', companyId: 'co', conversationId: 'conv-1', ...INPUT, place: 'auto', at: '2026-12-20T10:00:00.000Z' }
const WORK = { id: `wk_${'a'.repeat(32)}`, state: 'waiting', line: '始まるのを待っています。', version: 1, can: { stop: true, toCloud: false } }

test('任せる案は、本人が始めた相談の中で、カードを出せるときだけ出せる（人のいない実行・読むだけの通行証では出さない）', async () => {
  assert.ok((await tool()).made)
  for (const opts of [{ memberTurn: false }, { scope: 'read' as const }, { boundToRun: true }]) assert.equal((await tool(opts)).made, null, JSON.stringify(opts))
  assert.equal((await tool({}, false)).made, null)
})

test('AI は案を出すだけで、何も作らない（サーバーを呼ばず、会話へのリンクを持つカードだけ）', async () => {
  const { run, cards, calls } = await tool()
  assert.equal((await run(INPUT)).proposed, true)
  assert.deepEqual(calls, [])
  assert.deepEqual(cards[0], CARD)
  assert.equal((await run({ ...INPUT, title: '一行目\n二行目' })).code, 'BAD_INPUT')
  // What the press would send must parse too: blank words, an impossible date, a folder that is only slashes.
  for (const bad of [{ title: '   ' }, { due: '2026-02-31' }, { inputs: ['/'] }]) assert.equal((await run({ ...INPUT, ...bad })).code, 'BAD_INPUT', JSON.stringify(bad))
  assert.equal(cards.length, 1)
})

test('PCにあるものを使う仕事は、まだ任せられない：カードを出さず、AI に相談の中で進めるよう返す', async () => {
  const { run, cards } = await tool()
  const r = await run({ ...INPUT, kind: 'this_pc' })
  assert.equal(r.code, 'NEEDS_THIS_PC')
  assert.equal(r.proposed, undefined)
  assert.equal(cards.length, 0)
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
  const card = CARD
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
    return new Response(JSON.stringify({ success: true, data: { ...WORK, goal: 'x' } }), { status: 201 })
  }) as unknown as typeof globalThis.fetch
  const api = createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn: () => {} } })
  const card = readWorkProposalCard(CARD)!
  const r = await api.create('co', workInputOfCard(card, 'cloud'))
  assert.deepEqual(r, { success: true, work: WORK })
  assert.equal(sent[0].url, 'https://acb.example/api/companies/co/me/works')
  assert.equal(sent[0].cookie, 's=1')
  assert.deepEqual(sent[0].body, { ...INPUT, place: 'cloud', source: 'chat', conversationId: 'conv-1', ref: 'card-1', confirm: true })
  // Never from here: a phone draft, a press that does not hand over, a bad shape, another company id's shape.
  for (const bad of [{ ...workInputOfCard(card), source: 'phone', conversationId: null }, { ...workInputOfCard(card), confirm: false }, { ...workInputOfCard(card), place: 'server' }, { ...workInputOfCard(card), ref: null }]) {
    assert.equal((await api.create('co', bad)).success, false)
  }
  assert.equal((await api.create('../co', workInputOfCard(card))).success, false)
  assert.equal(sent.length, 1)
})

test('サーバーの断りは平らな日本語のまま伝え、つながらないときは何も任せていないと言う', async () => {
  const refuse = (async () => new Response(JSON.stringify({ error: '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。', code: 'WORK_PLACE' }), { status: 409 })) as unknown as typeof globalThis.fetch
  const card = readWorkProposalCard(CARD)!
  const r = await createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch: refuse, log: { warn: () => {} } }).create('co', workInputOfCard(card))
  assert.deepEqual(r, { success: false, offline: false, code: 'WORK_PLACE', error: '読めないフォルダが入っています。あなたが読めるフォルダだけにしてください。' })
  const down = (async () => { throw new Error('down') }) as unknown as typeof globalThis.fetch
  const d = await createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch: down, log: { warn: () => {} } }).create('co', workInputOfCard(card))
  assert.equal(d.success, false)
  assert.equal(!d.success && d.offline, true)
})

const apiOver = (answer: (url: string, init: RequestInit) => Response) => {
  const sent: Array<{ method: string; url: string; body: unknown }> = []
  const fetch = (async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('Cookie'), 's=1')
    sent.push({ method: String(init.method), url: url.replace('https://acb.example/api/companies/co/me/works', ''), body: init.body ? JSON.parse(String(init.body)) : null })
    return answer(url, init)
  }) as unknown as typeof globalThis.fetch
  return { sent, api: createWorksApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn: () => {} } }) }
}

test('カードが出す場所は、サーバーが今始められると言ったものだけ。答えられないサーバーでは何も出さない', async () => {
  const yes = apiOver(() => new Response(JSON.stringify({ success: true, data: { places: ['cloud', 'moon'], reason: null, text: '', work: null } }), { status: 200 }))
  assert.deepEqual(await yes.api.start('co', 'company', 'card-1'), { success: true, places: ['cloud'], text: '', work: null })
  assert.deepEqual(yes.sent, [{ method: 'GET', url: '/start?kind=company&ref=card-1', body: null }])
  // A server before this answer reads `start` as a work's id: it may keep works nothing starts, so nothing is offered.
  const old = apiOver(() => new Response(JSON.stringify({ error: '任せた仕事が見つかりません。', code: 'WORK_NOT_FOUND' }), { status: 404 }))
  assert.equal((await old.api.start('co', 'company', 'card-1')).success, false)
})

test('［止める］と［クラウドで始める］は、その仕事と見た版にだけ、本人のセッションで送る', async () => {
  const { api, sent } = apiOver(() => new Response(JSON.stringify({ success: true, data: WORK }), { status: 200 }))
  assert.deepEqual(await api.act('co', WORK.id, 'toCloud', 3), { success: true, work: WORK })
  await api.act('co', WORK.id, 'stop', 3)
  assert.deepEqual(sent, [
    { method: 'POST', url: `/${WORK.id}/confirm`, body: { version: 3, place: 'cloud' } },
    { method: 'POST', url: `/${WORK.id}/stop`, body: null },
  ])
  for (const bad of [['../x', 'stop', 1], [WORK.id, 'approve', 1], [WORK.id, 'stop', '1']]) assert.equal((await api.act('co', ...bad as [unknown, unknown, unknown])).success, false)
  assert.equal(sent.length, 2)
})

/** A server that keeps works by press id as services/works does (`create` answers the id's work first; its own tests hold that). */
function worksServer() {
  const byRef = new Map<string, { state: string; version: number }>()
  const view = (w: { state: string; version: number }) => ({ ...WORK, ...w, can: { stop: w.state === 'waiting' } })
  let lose: 'nothing' | 'answer' | 'request' = 'nothing'
  let refuse: { status: number; code: string | null } | null = null
  const over = apiOver((url, init) => {
    const body = init.body ? JSON.parse(String(init.body)) as { ref?: string; confirm?: boolean } : {}
    const how = lose
    if (how === 'request') throw new Error('down')
    const move = /\/(confirm|drop)$/.exec(url)?.[1]
    let w = byRef.get('card-1')
    if (move && w) Object.assign(w, { state: move === 'drop' ? 'dropped' : 'waiting', version: w.version + 1 })
    else if (!w && refuse) return new Response(JSON.stringify({ error: '断り', code: refuse.code }), { status: refuse.status })
    else if (!w) byRef.set('card-1', w = { state: body.confirm ? 'waiting' : 'draft', version: 1 })
    if (how === 'answer') throw new Error('timeout')
    return new Response(JSON.stringify({ success: true, data: view(w!) }), { status: move ? 200 : 201 })
  })
  return { ...over, state: () => byRef.get('card-1')?.state ?? null, lose: (l: typeof lose) => { lose = l }, refuse: (r: typeof refuse) => { refuse = r } }
}
const press = () => workInputOfCard(readWorkProposalCard(CARD)!)

test('［やめる］：答えが届かなかった［任せる］で仕事ができていれば、その仕事を返す（無かったことにしない）', async () => {
  const s = worksServer()
  s.lose('answer')
  const lost = await s.api.create('co', press())
  assert.equal(!lost.success && lost.offline, true)
  s.lose('nothing')
  const r = await s.api.withdraw('co', press())
  assert.equal(r.success && r.work?.state, 'waiting')
  assert.equal(s.state(), 'waiting')
})

test('［やめる］：届いていなければ、その押しを「やめた」と残し、遅れて届いても仕事にならない', async () => {
  const s = worksServer()
  assert.deepEqual(await s.api.withdraw('co', press()), { success: true, work: null })
  assert.equal(s.state(), 'dropped')
  const late = await s.api.create('co', press())
  assert.equal(late.success && late.work.state, 'dropped')
})

test('［やめる］：サーバーに聞けないうちは「無い」と言わない。途中で切れても、もう一度押せば片付き、［任せる］なら任せられる', async () => {
  const s = worksServer()
  s.lose('request')
  assert.deepEqual(await s.api.withdraw('co', press()), { success: false })
  s.lose('answer') // kept as a draft, and the answer lost: neither handed over nor settled
  assert.deepEqual(await s.api.withdraw('co', press()), { success: false })
  assert.equal(s.state(), 'draft')
  s.lose('nothing')
  const handed = await s.api.create('co', press())
  assert.equal(handed.success && handed.work.state, 'waiting')
  // Only the hand-over's own refusals say there is none; signed out or a failure does not.
  for (const [status, code, known] of [[409, 'WORK_CANNOT_START', true], [401, 'UNAUTHORIZED', false], [404, null, false], [500, 'WORK_LIMIT', false]] as const) {
    const t = worksServer()
    t.refuse({ status, code })
    assert.equal((await t.api.withdraw('co', press())).success, known, String(status))
  }
})
