/**
 * 「手順ができました」 → ［会社で使えるようにする］ (browser show/ module: shared/browser-show/company-skill-card.ts,
 * electron/features/browser/show/company-skill.ts, the `offer` action of `browser_skill_draft`). The site is fictional.
 *
 * Guards (each mutation-checked): the card is drawn from the server's answer about the member's own draft, never from the
 * AI's words, and only at the version the AI read and only with steps; the press sends exactly the card's version with the
 * person's session to the one route; the press and the state are answered only to a window showing a consultation of that
 * company (the AI has no path to the press); the server's refusal sentence reaches the person, anything else the app's own.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCompanySkill, registerCompanySkillIpc, COMPANY_SKILL_AI_WORDS as AI } from '../electron/features/browser/show/company-skill'
import { createBrowserSkillDraftTool, type BrowserSkillDraftPlans } from '../electron/browser-request/skill-draft-tool'
import { BROWSER_SKILL_DRAFT_AI_WORDS } from '../shared/browser-skill-drafts'
import { COMPANY_SKILL_PART_TYPE, COMPANY_SKILL_WORDS as W, readCompanySkillCard } from '../shared/browser-show/company-skill-card'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import type { BrowserSkillDraftDetail } from '../../shared/types/browser-skill-drafts'

const CO = 'co-1'
const DRAFT = `bd_${'a'.repeat(32)}`
const VERSION = `sha256:${'1'.repeat(64)}`
const YAML = 'domain: shop.example.test\nwrites:\n  - { method: POST, path: "/api/orders", max: 1 }\nsafe_pattern: none\n'

const detail = (over: Partial<BrowserSkillDraftDetail> = {}): BrowserSkillDraftDetail => ({
  id: DRAFT, name: 'order-entry', domain: 'shop.example.test', recordingIds: [], version: VERSION, triedVersion: null,
  createdAt: '2026-12-23T00:00:00.000Z', updatedAt: '2026-12-23T00:00:00.000Z', deleteAt: '2027-01-22T00:00:00.000Z',
  baseDeclaration: YAML, declaration: YAML, notes: { writes: [], leftOut: [] }, steps: '# 注文の登録\n1. 注文の画面を開く\n', sources: [],
  ...over,
})

function world(opts: { draft?: BrowserSkillDraftDetail | 'refused' | 'no-answer'; answer?: (req: Request) => Response } = {}) {
  const seen: Request[] = []
  const cards: Array<{ type: string; data: unknown }> = []
  const companySkill = createCompanySkill({
    baseUrl: () => 'https://acb.example.test', cookies: () => ['s=1'],
    draft: async () => {
      const d = opts.draft ?? detail()
      return d === 'refused' ? { kind: 'refused', error: 'この下書きは見つかりません。' } : d === 'no-answer' ? { kind: 'no-answer' } : { kind: 'ok', value: d }
    },
    newId: () => 'card-1', now: () => '2026-12-23T01:00:00.000Z',
    fetch: (async (url: string, init: RequestInit) => {
      const req = new Request(url, init)
      seen.push(req.clone())
      return opts.answer ? opts.answer(req) : new Response('{}', { status: 500 })
    }) as typeof fetch,
  })
  const offer = (version = VERSION) => companySkill.offer({ companyId: CO, conversationId: 'conv-1', draftId: DRAFT, version, onAppCard: p => cards.push(p as never) })
  return { companySkill, seen, cards, offer }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const requestView = (state: string, over: Record<string, unknown> = {}) => ({ id: `bq_${'1'.repeat(32)}`, draftId: DRAFT, name: 'order-entry', state, mine: true, requestedAt: '2026-12-23T01:00:00.000Z', ...over })

test('the card is drawn from the server\'s answer about the member\'s own draft, at the version read, only with steps', async () => {
  const w = world()
  assert.equal(await w.offer(), AI.shown('order-entry'))
  assert.equal(w.cards.length, 1)
  assert.equal(w.cards[0].type, COMPANY_SKILL_PART_TYPE)
  const card = readCompanySkillCard(w.cards[0].data)!
  assert.deepEqual(
    { name: card.name, title: card.title, domain: card.domain, draftId: card.draftId, version: card.version, conversationId: card.conversationId },
    { name: 'order-entry', title: '注文の登録', domain: 'shop.example.test', draftId: DRAFT, version: VERSION, conversationId: 'conv-1' },
  )
  assert.equal(card.writes.length, 1)

  // A version the AI did not read: no card, and the AI is told the current one.
  const moved = world({ draft: detail({ version: `sha256:${'2'.repeat(64)}` }) })
  assert.equal(await moved.offer(), AI.changed(`sha256:${'2'.repeat(64)}`))
  assert.equal(moved.cards.length, 0)
  // No steps yet: no card.
  const empty = world({ draft: detail({ steps: '  \n' }) })
  assert.equal(await empty.offer(), AI.noSteps)
  assert.equal(empty.cards.length, 0)
  // Not theirs (the server's 404) / no answer: no card.
  const refused = world({ draft: 'refused' })
  assert.equal(await refused.offer(), AI.refused('この下書きは見つかりません。'))
  assert.equal(refused.cards.length, 0)
  const silent = world({ draft: 'no-answer' })
  assert.equal(await silent.offer(), AI.failed)
  assert.equal(silent.cards.length, 0)
  // A malformed version never asks.
  assert.equal(await world().offer('latest'), AI.failed)
})

test('the AI\'s offer goes through the draft tool with the turn\'s conversation; without the wiring it says so', async () => {
  const w = world()
  const calls: unknown[] = []
  const plans = { available: () => true, offer: async (input: unknown) => { calls.push(input); return 'ok' } } as unknown as BrowserSkillDraftPlans
  const sink = () => {}
  const tool = createBrowserSkillDraftTool(plans, CO, { conversationId: 'conv-9', onAppCard: sink })
  assert.equal(await tool.execute({ action: 'offer', draft: DRAFT, version: VERSION }), 'ok')
  assert.deepEqual(calls, [{ companyId: CO, conversationId: 'conv-9', draftId: DRAFT, version: VERSION, onAppCard: sink }])
  // No place to draw a card (no sink in this turn): nothing is asked.
  const noSink = createBrowserSkillDraftTool(plans, CO, { conversationId: 'conv-9' })
  assert.equal(await noSink.execute({ action: 'offer', draft: DRAFT, version: VERSION }), BROWSER_SKILL_DRAFT_AI_WORDS.noOffer)
  assert.equal(calls.length, 1)
  void w
})

test('the press sends exactly the card\'s version with the session to the one route; approved / asked / refused', async () => {
  const approved = world({ answer: () => json(200, { success: true, data: requestView('approved') }) })
  assert.deepEqual(await approved.companySkill.press(CO, DRAFT, VERSION), { kind: 'approved', name: 'order-entry' })
  const [req] = approved.seen
  assert.equal(`${req.method} ${new URL(req.url).pathname}`, `POST /api/companies/${CO}/browser-skill-drafts/${DRAFT}/company`)
  assert.equal(req.headers.get('cookie'), 's=1')
  assert.deepEqual(await req.json(), { expectedVersion: VERSION })

  const asked = world({ answer: () => json(200, { success: true, data: requestView('pending') }) })
  assert.deepEqual(await asked.companySkill.press(CO, DRAFT, VERSION), { kind: 'asked', name: 'order-entry' })

  // The server's own sentence reaches the person; a server error gets the app's.
  const taken = world({ answer: () => json(409, { error: '会社には、もう「order-entry」という Skill があります。', code: 'BROWSER_SKILL_REQUEST_TAKEN' }) })
  assert.deepEqual(await taken.companySkill.press(CO, DRAFT, VERSION), { kind: 'refused', text: '会社には、もう「order-entry」という Skill があります。' })
  const down = world({ answer: () => json(500, { error: 'internal' }) })
  assert.deepEqual(await down.companySkill.press(CO, DRAFT, VERSION), { kind: 'refused', text: W.failed })
  // A malformed draft or version never asks.
  const bad = world({ answer: () => json(200, { success: true, data: requestView('approved') }) })
  assert.equal((await bad.companySkill.press(CO, 'bd_x', VERSION)).kind, 'refused')
  assert.equal((await bad.companySkill.press(CO, DRAFT, 'latest')).kind, 'refused')
  assert.equal(bad.seen.length, 0)
})

test('the card drawn again shows the member\'s own latest request made from this draft', async () => {
  const w = world({
    answer: () => json(200, { success: true, data: { requests: [
      requestView('replaced', { requestedAt: '2026-12-23T00:00:00.000Z' }),
      requestView('pending', { requestedAt: '2026-12-23T02:00:00.000Z' }),
      requestView('approved', { requestedAt: '2026-12-23T03:00:00.000Z', mine: false }),
      requestView('declined', { requestedAt: '2026-12-23T04:00:00.000Z', draftId: `bd_${'b'.repeat(32)}` }),
    ] } }),
  })
  assert.deepEqual(await w.companySkill.state(CO, DRAFT), { kind: 'state', state: 'pending', mine: true })
  const none = world({ answer: () => json(200, { success: true, data: { requests: [] } }) })
  assert.deepEqual(await none.companySkill.state(CO, DRAFT), { kind: 'none' })
})

test('the card drawn again reads the latest 送らない試し of this draft: only what the card shows, only this draft\'s', async () => {
  const result = (over: Record<string, unknown> = {}) => ({
    runId: `bf_${'1'.repeat(32)}`, draftId: DRAFT, draftVersion: VERSION, userId: 'u-1', deviceId: 'bd_pc', outcome: 'would_permit', code: null, frame: 1,
    card: ['件名', '金額'], at: '2026-12-23T01:00:00.000Z', ...over,
  })
  const answering = (results: unknown[]) => world({
    answer: req => (new URL(req.url).pathname.endsWith('/browser-trials')
      ? json(200, { success: true, data: { results } })
      : json(200, { success: true, data: { requests: [] } })),
  })
  const w = answering([result(), result({ outcome: 'refused', code: 'BROWSER_FRAME_MISMATCH' })])
  // The newest one, without who, which PC or the run (the card never needs them).
  assert.deepEqual(await w.companySkill.state(CO, DRAFT), {
    kind: 'none', trial: { draftId: DRAFT, draftVersion: VERSION, outcome: 'would_permit', code: null, card: ['件名', '金額'] },
  })
  const asked = w.seen.map(r => new URL(r.url)).find(u => u.pathname.endsWith('/browser-trials'))
  assert.equal(asked?.searchParams.get('draft'), DRAFT)
  // Read and none: null (the card says 「まだ…していません」). Another draft's result, a malformed one, or no answer: left out,
  // so the card never says 「まだ」 when it cannot tell (Codex review).
  assert.equal((await answering([]).companySkill.state(CO, DRAFT)).trial, null)
  for (const results of [[result({ draftId: `bd_${'b'.repeat(32)}` })], [result({ outcome: 'passed' })], [result({ card: ['a\nb'] })]]) {
    assert.ok(!('trial' in await answering(results).companySkill.state(CO, DRAFT)))
  }
  const down = world({ answer: req => (new URL(req.url).pathname.endsWith('/browser-trials') ? new Response('{}', { status: 503 }) : json(200, { success: true, data: { requests: [] } })) })
  assert.deepEqual(await down.companySkill.state(CO, DRAFT), { kind: 'none' })
})

test('the press and the state answer only a window showing a consultation of that company', async () => {
  const handlers = new Map<string, (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipc = { handle: (c: string, h: (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>) => { handlers.set(c, h) }, on() {} } as unknown as IpcRegistrar
  const pressed: unknown[][] = []
  const shown = { sender: { id: 1 } } as unknown as IpcInvokeEvent
  const other = { sender: { id: 2 } } as unknown as IpcInvokeEvent
  registerCompanySkillIpc(ipc, {
    companySkill: {
      press: async (...a: unknown[]) => { pressed.push(a); return { kind: 'approved', name: 'order-entry' } },
      state: async () => ({ kind: 'state', state: 'pending', mine: true }),
    },
    // chat-windows' one rule: this consultation's window (or the main window for none); another consultation's is refused.
    showsConsultation: (event, companyId, conversationId) => event === shown && companyId === CO && (conversationId === null || conversationId === 'conv-1'),
  })
  const press = handlers.get('browserShow:makeCompanySkill')!
  const state = handlers.get('browserShow:companySkillState')!
  assert.deepEqual(await press(other, CO, DRAFT, VERSION), { kind: 'refused', text: W.failed })
  assert.deepEqual(await press(shown, 'co-2', DRAFT, VERSION), { kind: 'refused', text: W.failed })
  assert.deepEqual(await state(other, CO, DRAFT), { kind: 'none' })
  assert.equal(pressed.length, 0)
  assert.deepEqual(await press(shown, CO, DRAFT, VERSION, 'conv-2'), { kind: 'refused', text: W.failed })
  assert.equal(pressed.length, 0)
  assert.deepEqual(await press(shown, CO, DRAFT, VERSION, 'conv-1'), { kind: 'approved', name: 'order-entry' })
  pressed.length = 0
  assert.deepEqual(await press(shown, CO, DRAFT, VERSION), { kind: 'approved', name: 'order-entry' })
  assert.deepEqual(pressed, [[CO, DRAFT, VERSION]])
  assert.deepEqual(await state(shown, CO, DRAFT), { kind: 'state', state: 'pending', mine: true })
})

test('a stored card is read back only when well-formed (a changed or swollen card is drawn as nothing)', () => {
  const good = { id: 'card-1', companyId: CO, conversationId: 'conv-1', draftId: DRAFT, version: VERSION, name: 'order-entry', domain: 'shop.example.test', writes: ['/api/orders に送る'], at: '2026-12-23T01:00:00.000Z' }
  assert.ok(readCompanySkillCard(good))
  assert.equal(readCompanySkillCard({ ...good, draftId: 'bd_x' }), undefined)
  assert.equal(readCompanySkillCard({ ...good, version: 'latest' }), undefined)
  assert.equal(readCompanySkillCard({ ...good, name: '../x' }), undefined)
  assert.equal(readCompanySkillCard({ ...good, writes: Array.from({ length: 21 }, () => 'w') }), undefined)
})
