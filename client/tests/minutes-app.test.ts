/**
 * 「商談のあと」 in the app (milestone 4 G9, `.claude/rules/minutes.md` "The app").
 *
 * Guards:
 * - the check loop never asks the server about minutes (nor lists them) without
 *   the member's Google permission for minutes — not at start, not on the
 *   10-minute tick, not on a records signal;
 * - with it: the check runs with the member's session, records stuck in
 *   「読んでいる」 are put back with `retry` at their version, and the notices are
 *   the member's received minutes;
 * - a records signal only makes main ask the server again (the signal carries
 *   nothing it acts on), and only for the company being watched;
 * - 「今は読まない」 and the まとまり choice go with the session;
 * - the first message names the meeting record by id and carries no minutes
 *   text (the app never has it); the まとまり choice card appears only when no
 *   まとまり is linked and not exactly one candidate, from the minutes tool's answer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMinutesChecker, MINUTES_CHECK_INTERVAL_MS, type MinutesChecker } from '../electron/features/minutes/checker'
import { registerMinutesIpc } from '../electron/features/minutes/ipc'
import type { IpcRegistrar } from '../electron/ipc/registrar'
import type { MeetingsApi } from '../electron/features/minutes/meetings'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from '../src/features/chat/chatSessionMessages'
import { PLUGIN_OPERATION_PART_TYPE } from '../shared/plugin-operations'
import { THANKS_WHEN, MEETING_BUNDLE_NOT_CHOOSABLE_TEXT, MINUTES_BUNDLE_CHOICE_PART_TYPE, readMinutesBundleChoiceCard, OPEN_BUNDLES_SHOWN, bundleChoiceFor, bundleChoiceKind, bundleChoiceToldToAi, openBundlesForCard, minutesConsultationTitle, minutesFirstMessage, minutesNoticeText, type MinutesBundleChoiceCard } from '../shared/minutes-app'

const SESSION = 'better-auth.session_token=SECRET.sig'
const MINUTES_ID = 'meeting-0a1b2c3d4e5f60718293a4b5'

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }

const minutesRecord = (over: Record<string, unknown> = {}) => ({
  id: MINUTES_ID, type: 'meeting', typeVersion: 1, title: 'A社 商談', summary: '', path: null, state: 'received',
  fields: { meeting_at: '2026-11-05T06:00:00.000Z', assignee: 'usr-7c1e' }, version: 1, updatedAt: 't', ...over,
})

function fakeServer(opts: { grant: boolean; stale?: string[]; bundleQuestion?: { canChoose: boolean; version: number; suggested?: unknown } }) {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/google')) return json({ available: true, reason: null, connected: opts.grant, status: opts.grant ? 'active' : null, googleEmail: null, features: opts.grant ? ['minutes'] : [], domain: null, practice: false })
    if (url.endsWith('/me/minutes/check')) return json({ checked: true, meetings: 1, internalOnly: 0, created: [MINUTES_ID], existing: 0, waiting: 0, stale: opts.stale ?? [] })
    if (url.endsWith('/records/ai-turn')) return json({ total: 2, records: [minutesRecord(), { ...minutesRecord({ id: 'task-0a1b2c3d', type: 'task', state: 'todo' }) }] })
    if (opts.bundleQuestion && url.endsWith('/bundle-question')) return json({ recordId: MINUTES_ID, title: 'A社 商談', noBundle: false, suggested: null, ...opts.bundleQuestion })
    if (url.includes('/records/item/minutes-stuck0001') && (init.method ?? 'GET') === 'GET') return json({ record: minutesRecord({ id: 'minutes-stuck0001', state: 'reading', version: 4 }), links: [] })
    return json({ ok: true })
  }) as unknown as typeof globalThis.fetch
  const ticks: Array<() => void> = []
  const changed: string[] = []
  const checker = createMinutesChecker({
    baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} },
    onChanged: id => changed.push(id),
    setInterval: (fn, ms) => { assert.equal(ms, MINUTES_CHECK_INTERVAL_MS); ticks.push(fn); return ticks.length },
    clearInterval: () => {},
  })
  return { checker, seen, ticks, changed }
}

const paths = (seen: Seen[]) => seen.map(s => `${s.method} ${s.url.replace('https://acb.example.jp/api/companies/co', '')}`)
const settle = () => new Promise(resolve => setImmediate(resolve))

test('without the member\'s Google permission for minutes, nothing about minutes is asked — at start, on the tick or on a records signal', async () => {
  const { checker, seen, ticks } = fakeServer({ grant: false })
  await checker.watch('co')
  ticks[0]()
  await settle()
  checker.recordsSignal('co')
  await settle()
  assert.deepEqual(await checker.notices('co'), { available: false, notices: [] })
  assert.ok(seen.length > 0 && seen.every(s => s.url.endsWith('/me/google')), paths(seen).join('\n'))
})

test('with it: the check goes with the session; a record stuck in 「読んでいる」 is put back with retry at its version; the notices are the received minutes', async () => {
  const { checker, seen, changed } = fakeServer({ grant: true, stale: ['minutes-stuck0001'] })
  await checker.watch('co')
  assert.deepEqual(paths(seen), [
    'GET /me/google', 'POST /me/minutes/check',
    'GET /records/item/minutes-stuck0001', 'POST /records/item/minutes-stuck0001/actions/retry',
    'GET /records/ai-turn',
  ])
  assert.ok(seen.every(s => s.headers.Cookie === SESSION && !('Authorization' in s.headers)))
  assert.deepEqual(JSON.parse(seen[3].body!), { expectedVersion: 4 })
  const shown = await checker.notices('co')
  assert.equal(shown.available, true)
  assert.deepEqual(shown.notices, [{ id: MINUTES_ID, title: 'A社 商談', meetingAt: '2026-11-05T06:00:00.000Z', version: 1 }])
  assert.deepEqual(changed, ['co'])
})

test('a records signal only makes main ask again, for the watched company only', async () => {
  const { checker, seen } = fakeServer({ grant: true })
  // A company watched before (its notices known) is no longer followed after a switch.
  await checker.watch('other-co')
  await checker.watch('co')
  const before = seen.length
  checker.recordsSignal('other-co')
  await settle()
  assert.equal(seen.length, before)
  checker.recordsSignal('co')
  await settle()
  // Asked again (the member's received minutes) — no check of Google, no action on any record.
  assert.deepEqual(paths(seen.slice(before)), ['GET /records/ai-turn'])
})

test('「今は読まない」 runs skip at the notice\'s version, and the まとまり choice links with the session', async () => {
  const { checker, seen } = fakeServer({ grant: true })
  await checker.watch('co')
  const before = seen.length
  assert.deepEqual(await checker.skip('co', MINUTES_ID), { success: true })
  assert.deepEqual(await checker.linkBundle('co', MINUTES_ID, 'deal-8f3a2c01'), { success: true })
  assert.equal((await checker.noBundle('co', MINUTES_ID)).success, true)
  const sent = seen.slice(before).filter(s => s.method === 'POST')
  assert.deepEqual(sent.map(s => [s.url.replace('https://acb.example.jp/api/companies/co', ''), JSON.parse(s.body!)]), [
    [`/records/item/${MINUTES_ID}/actions/skip`, { expectedVersion: 1 }],
    [`/me/minutes/item/${MINUTES_ID}/bundle`, { bundleId: 'deal-8f3a2c01' }],
    [`/me/minutes/item/${MINUTES_ID}/no-bundle`, {}],
  ])
  assert.ok(sent.every(s => s.headers.Cookie === SESSION && !('Authorization' in s.headers)))
  // An id the server could take as a path is refused before sending.
  assert.equal((await checker.linkBundle('co', '../x', 'deal-8f3a2c01')).success, false)
})

test('the card\'s choice (a list shown earlier) never replaces a まとまり linked meanwhile: linked only while the server says it may be chosen, at that version', async () => {
  const card = { onlyWhileUnlinked: true } as const
  // The server says it may be chosen at version 7: the link is sent at exactly that version.
  const open = fakeServer({ grant: true, bundleQuestion: { canChoose: true, version: 7 } })
  assert.deepEqual(await open.checker.linkBundle('co', MINUTES_ID, 'deal-8f3a2c01', card), { success: true })
  const sent = open.seen.filter(s => s.method === 'POST' && s.url.endsWith('/bundle'))
  assert.deepEqual(sent.map(s => JSON.parse(s.body!)), [{ bundleId: 'deal-8f3a2c01', expectedVersion: 7 }])
  // Linked meanwhile (or no longer the member's to choose): nothing is sent, the member is told.
  const taken = fakeServer({ grant: true, bundleQuestion: { canChoose: false, version: 8 } })
  assert.deepEqual(await taken.checker.linkBundle('co', MINUTES_ID, 'deal-8f3a2c01', card), { success: false, error: MEETING_BUNDLE_NOT_CHOOSABLE_TEXT })
  assert.equal(taken.seen.filter(s => s.method === 'POST').length, 0)
  // The check gives no clear answer (here the fake answers no question): nothing is sent either.
  const unclear = fakeServer({ grant: true })
  assert.equal((await unclear.checker.linkBundle('co', MINUTES_ID, 'deal-8f3a2c01', card)).success, false)
  assert.equal(unclear.seen.filter(s => s.method === 'POST').length, 0)
  // Without the option (the meeting card's field, which may change a linked one on purpose): no check, as before.
  const field = fakeServer({ grant: true, bundleQuestion: { canChoose: false, version: 8 } })
  assert.deepEqual(await field.checker.linkBundle('co', MINUTES_ID, 'deal-8f3a2c01'), { success: true })
  assert.deepEqual(field.seen.map(s => `${s.method} ${s.url.replace('https://acb.example.jp/api/companies/co', '')}`), [`POST /me/minutes/item/${MINUTES_ID}/bundle`])
})

test('the suggested one keeps its own kind\'s name (「案件」), so the question can say it; a malformed one is dropped', async () => {
  const deal = { id: 'deal-8f3a2c01', title: 'A社', typeLabel: '案件' }
  const asked = async (suggested: unknown) => {
    const r = await fakeServer({ grant: true, bundleQuestion: { canChoose: true, version: 7, suggested } }).checker.bundleQuestion('co', MINUTES_ID)
    return r.success ? r.suggested : null
  }
  assert.deepEqual(await asked(deal), deal)
  assert.deepEqual(await asked({ ...deal, typeLabel: 3 }), { id: deal.id, title: deal.title })
})

test('minutes:linkBundle hands main the card\'s 「only while none is linked」 and nothing else', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} } as unknown as IpcRegistrar
  const calls: unknown[][] = []
  const checker = { linkBundle: async (...args: unknown[]) => { calls.push(args); return { success: true } } } as unknown as MinutesChecker
  registerMinutesIpc(ipc, checker, {} as MeetingsApi)
  const link = handlers.get('minutes:linkBundle')!
  await link({}, 'co', MINUTES_ID, 'deal-8f3a2c01', { onlyWhileUnlinked: true })
  await link({}, 'co', MINUTES_ID, 'deal-8f3a2c01')
  await link({}, 'co', MINUTES_ID, 'deal-8f3a2c01', { onlyWhileUnlinked: 'yes', other: 1 })
  assert.deepEqual(calls, [
    ['co', MINUTES_ID, 'deal-8f3a2c01', { onlyWhileUnlinked: true }],
    ['co', MINUTES_ID, 'deal-8f3a2c01', undefined],
    ['co', MINUTES_ID, 'deal-8f3a2c01', undefined],
  ])
})

test('the first message names the minutes by id and carries no minutes text; the title and the notice read as designed', () => {
  // As if a caller held the minutes' text: it must never reach the message.
  const held = { id: MINUTES_ID, title: 'A社 商談', meetingAt: '2026-11-05T06:00:00.000Z', text: '見積書を150万円で作り直す' }
  const message = minutesFirstMessage(held)
  assert.ok(message.includes(MINUTES_ID))
  assert.ok(message.includes('minutes_read'))
  // Each output names its meeting and its basis quote (the meeting's slot), never a serial key; a candidate
  // already there with the same basis is reused and said, a close title kept as similar.
  assert.ok(message.includes('quote') && message.includes('reused') && message.includes('同じ根拠の案がもうあります') && message.includes('similar'))
  assert.ok(message.includes('key（「task:1」などの通し番号）は付けないでください'))
  assert.ok(!message.includes('decision:1'))
  assert.ok(!message.includes(held.text))
  const day = `${new Date(held.meetingAt).getMonth() + 1}/${new Date(held.meetingAt).getDate()}`
  assert.equal(minutesConsultationTitle(held), `A社 商談 のあと（${day}）`)
  assert.equal(minutesNoticeText(held), `議事録が届きました：A社 商談 ${day}`)
  assert.throws(() => minutesFirstMessage({ ...held, id: 'task-0a1b2c3d' }))
})

test('a thank-you draft is asked for by the scene, not for every meeting: none made is said, never asked', () => {
  const thanks = minutesFirstMessage({ id: MINUTES_ID, title: '打ち合わせ', meetingAt: null }).split('\n').find(l => l.includes('お礼メール：'))!
  assert.ok(thanks.startsWith(`   - お礼メール：${THANKS_WHEN}。`))
  // None made: said in one line, never asked; and the member asking for one is always enough.
  assert.match(thanks, /私には聞かない/)
  assert.match(thanks, /「お礼は用意していません」とだけ/)
  for (const words of ['社内だけの会議', '業者', '採用の面談', 'メンバーが相談で別に頼んだとき']) assert.ok(THANKS_WHEN.includes(words), words)
})

test('the まとまり choice card: only with no linked まとまり; exactly one candidate is a proposal the member answers, never linked', () => {
  const ctx = { id: 'card-1', companyId: 'co' }
  const base = { recordId: MINUTES_ID, meeting: { title: 'A社 商談' }, bundle: null }
  // A まとまり may be of any type: a 案件 and a 企画 alike.
  const two = [{ id: 'deal-aaaaaa01', title: '研修導入', typeLabel: '案件' }, { id: 'plan-bbbbbb02', title: '秋の特番', typeLabel: '企画' }]
  assert.deepEqual(bundleChoiceFor({ ...base, candidates: two }, ctx), { id: 'card-1', companyId: 'co', minutesId: MINUTES_ID, meetingTitle: 'A社 商談', candidates: two })
  assert.deepEqual(bundleChoiceFor({ ...base, candidates: [] }, ctx)?.candidates, [])
  // One candidate: the card proposes it (the AI never links it); still the card's one candidate for an older app.
  const one = bundleChoiceFor({ ...base, candidates: [two[0]] }, ctx)
  assert.deepEqual(one, { id: 'card-1', companyId: 'co', minutesId: MINUTES_ID, meetingTitle: 'A社 商談', candidates: [two[0]], proposed: two[0] })
  assert.equal(bundleChoiceKind(one!), 'proposal')
  // A stored proposal is exactly the card's one candidate: anything else is not a card.
  assert.equal(readMinutesBundleChoiceCard({ ...one, proposed: two[1] }), undefined)
  assert.equal(readMinutesBundleChoiceCard({ ...one, candidates: two }), undefined)
  assert.equal(readMinutesBundleChoiceCard({ ...one, proposed: { ...two[0], title: '別の名前' } }), undefined)
  assert.equal(bundleChoiceFor({ ...base, bundle: { id: 'deal-aaaaaa01' }, candidates: two }, ctx), null)
  // An internal meeting (the server says so) asks nothing, whatever its title matched; not said (an older server) → as before.
  assert.equal(bundleChoiceFor({ ...base, candidates: two, internal: true }, ctx), null)
  assert.ok(bundleChoiceFor({ ...base, candidates: [], externalAttendees: 0 } as never, ctx))
  // 「まとまりはない」 was chosen for this meeting: never asked again.
  assert.equal(bundleChoiceFor({ ...base, candidates: two, noBundle: true }, ctx), null)
})

test('reading minutes with two candidates puts the card in the reply (the app\'s, not the AI\'s) and tells the AI to wait', async () => {
  const TOKEN = 'acb_rec_co.' + 'a'.repeat(64)
  const fetch = (async (url: string) => {
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json({ token: TOKEN, tokenId: 'tok-1', scope: 'act', expiresAt: 'x' }, 201)
    if (url.endsWith('/api/records-ai/types')) return json({ types: coreTypeDefinitions().filter(t => t.name === 'meeting').map(definition => ({ definition })) })
    if (url.endsWith('/api/records-ai/plugins')) return json({ plugins: [] })
    if (url.includes(`/api/records-ai/minutes/${MINUTES_ID}/text`)) {
      return json({
        recordId: MINUTES_ID, header: '【ここから】', text: '本文', footer: '【ここまで】', truncated: false, docVersion: 'notes:1',
        meeting: { title: 'A社 商談', at: null }, attendees: [], externalAttendees: 1, bundle: null,
        candidates: [{ id: 'deal-aaaaaa01', title: '研修導入' }, { id: 'deal-bbbbbb02', title: '追加導入' }], instructionLike: [],
      })
    }
    return json({ ok: true })
  }) as unknown as typeof globalThis.fetch
  const access = await createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch }).openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
  const cards: MinutesBundleChoiceCard[] = []
  const tools = await createRecordTools(access!, undefined, { companyId: 'co', conversationId: 'conv-1', onAppCard: p => { if (p.type === MINUTES_BUNDLE_CHOICE_PART_TYPE) cards.push(p.data as MinutesBundleChoiceCard) }, newId: () => 'card-1' })
  const out = await tools!.execute('minutes_read', { id: MINUTES_ID })
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0].candidates.map(c => c.id), ['deal-aaaaaa01', 'deal-bbbbbb02'])
  assert.match(out, /どのまとまりの会議ですか/)
})

/** minutes_read's answer as the AI gets it, with the server's candidates; `bound`: an unattended run (a token bound to it). */
async function readWith(candidates: Array<{ id: string; title: string }>, bound: boolean, more: object = {}) {
  const TOKEN = 'acb_rec_co.' + 'a'.repeat(64)
  const fetch = (async (url: string) => {
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json({ token: TOKEN, tokenId: 'tok-1', scope: 'act', expiresAt: 'x' }, 201)
    if (url.endsWith('/api/records-ai/types')) return json({ types: coreTypeDefinitions().filter(t => t.name === 'meeting').map(definition => ({ definition })) })
    if (url.endsWith('/api/records-ai/plugins')) return json({ plugins: [] })
    if (url.includes(`/api/records-ai/minutes/${MINUTES_ID}/text`)) {
      return json({
        recordId: MINUTES_ID, header: '【ここから】', text: '本文', footer: '【ここまで】', truncated: false, docVersion: 'notes:1',
        meeting: { title: 'A社 商談', at: null }, attendees: [], externalAttendees: 1, bundle: null, candidates, instructionLike: [], ...more,
      })
    }
    return json({ ok: true })
  }) as unknown as typeof globalThis.fetch
  const runOf = () => (bound ? { id: 'run-1', generation: 1 } : null)
  const access = await createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, runOf }).openTurn('co', { conversationId: 'conv-1', agent: 'claude-code', scope: 'act' })
  const cards: MinutesBundleChoiceCard[] = []
  const tools = await createRecordTools(access!, undefined, { companyId: 'co', conversationId: 'conv-1', onAppCard: p => { if (p.type === MINUTES_BUNDLE_CHOICE_PART_TYPE) cards.push(p.data as MinutesBundleChoiceCard) }, newId: () => 'card-1' })
  return { out: await tools!.execute('minutes_read', { id: MINUTES_ID }), cards, names: tools!.specs.map(t => t.name) }
}

test('the AI never links a meeting: it has no tool for it, is told the member presses the card (0, 1 or 2+ candidates), and may only propose where the member sees the card', async () => {
  // One rule: the card's kind and the AI's words come from the same card.
  assert.equal(bundleChoiceKind({ candidates: [] }), 'open-bundles')
  assert.equal(bundleChoiceKind({ candidates: [{ id: 'deal-aaaaaa01', title: '研修導入' }, { id: 'deal-bbbbbb02', title: '追加' }] }), 'candidates')

  // A consultation the member sees (not a run): the proposal tool, never one that links.
  const present = await readWith([], false)
  assert.ok(present.names.includes('minutes_propose_bundle'))
  assert.ok(!present.names.includes('minutes_link_bundle'))
  assert.equal(present.cards.length, 1)
  assert.equal(bundleChoiceKind(present.cards[0]), 'open-bundles')
  assert.ok(present.out.includes(bundleChoiceToldToAi(present.cards[0], { canPropose: true })))
  assert.match(present.out, /records_query/)
  assert.match(present.out, /minutes_propose_bundle でその案件・プロジェクトにつなぐ案のカード/)
  assert.match(present.out, /AI は会議を案件などにつなげません/)
  assert.doesNotMatch(present.out, /minutes_link_bundle/)

  // Nobody to press a card (an unattended run, its token bound to the run): no proposal, link nothing, ask nobody.
  const alone = await readWith([], true)
  assert.ok(!alone.names.includes('minutes_propose_bundle'))
  assert.ok(!alone.names.includes('minutes_link_bundle'))
  assert.ok(alone.out.includes(bundleChoiceToldToAi(alone.cards[0], { canPropose: false })))
  assert.match(alone.out, /つながず、聞かずに/)
  assert.doesNotMatch(alone.out, /records_query|minutes_propose_bundle/)

  // An internal meeting: no card, and the AI is told not to ask either.
  const internal = await readWith([], false, { externalAttendees: 0, internal: true })
  assert.equal(internal.cards.length, 0)
  assert.match(internal.out, /社内だけの会議です。どの案件・プロジェクトの会議かは聞かず/)
  assert.doesNotMatch(internal.out, /カードを出しました|records_query/)

  // One candidate: the app's own proposal card, the AI told the member decides there — never to link it.
  const one = await readWith([{ id: 'deal-aaaaaa01', title: '研修導入' }], false)
  assert.equal(one.cards.length, 1)
  assert.deepEqual(one.cards[0].proposed, { id: 'deal-aaaaaa01', title: '研修導入' })
  assert.match(one.out, /つなぐかどうかはメンバーがカードで決めます/)
  assert.match(one.out, /AI は会議を案件などにつなげません/)
  assert.doesNotMatch(one.out, /minutes_link_bundle/)

  // Two or more candidates: the member chooses on the card; the AI goes on with the rest.
  const two = await readWith([{ id: 'deal-aaaaaa01', title: '研修導入' }, { id: 'deal-bbbbbb02', title: '追加導入' }], false)
  assert.match(two.out, /メンバーが候補から選びます/)
  assert.match(two.out, /AI は会議を案件などにつなげません/)
  assert.doesNotMatch(two.out, /records_query/)
})

test('the card with no candidate lists a few of the member\'s open まとまり in main\'s order, and says there are more', () => {
  const list = Array.from({ length: OPEN_BUNDLES_SHOWN + 1 }, (_, i) => ({ id: `project-${i}` }))
  assert.deepEqual(openBundlesForCard(list), { shown: list.slice(0, OPEN_BUNDLES_SHOWN), more: true })
  assert.deepEqual(openBundlesForCard(list.slice(0, 3)), { shown: list.slice(0, 3), more: false })
})

test('the cards come back after a restart in the order the tools produced them', () => {
  const choice = { id: 'card-1', companyId: 'co', minutesId: MINUTES_ID, meetingTitle: 'A社 商談', candidates: [] }
  const op = {
    id: 'card-2', companyId: 'co', conversationId: 'conv-1', pluginId: 'hubspot', systemLabel: 'HubSpot', recordId: 'deal-8f3a2c01', recordTitle: null,
    outcome: 'applied', message: 'HubSpot に作りました。', operationId: 'op-1', fields: [], reason: null, byAi: true, undoable: true, at: 't', kind: 'create',
  }
  const stored = uiMessageToSessionMessage({ id: 'm1', role: 'assistant', parts: [
    { type: 'text', text: '読みました。' },
    { type: MINUTES_BUNDLE_CHOICE_PART_TYPE, id: 'minutes-deal-card-1', data: choice },
    { type: PLUGIN_OPERATION_PART_TYPE, id: 'plugin-op-card-2', data: op },
  ] }, new Date())
  const back = sessionMessageToUIMessage(JSON.parse(JSON.stringify(stored)))
  assert.deepEqual(back.parts.filter(p => p.type.startsWith('data-')).map(p => (p as { id?: string }).id), ['minutes-deal-card-1', 'plugin-op-card-2'])
})
