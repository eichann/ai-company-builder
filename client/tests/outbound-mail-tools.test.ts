/**
 * Outbound mail in the app (milestone 4 G8, `.claude/rules/outbound-mail.md`).
 *
 * Guards:
 * - the AI gets mail_recipients (read) and, with an act token, mail_draft_create / _update —
 *   never a tool that sends; Codex (read token) only looks up;
 * - drafts carry refs only: an address field is refused by the tool's schema, and the call goes
 *   to the AI's route with the turn's record token, never the session;
 * - a draft becomes the app-drawn card (data part, stored with the message), and the AI is told
 *   the mail is NOT sent;
 * - mail_draft_show puts a new card of the current draft (any state) and changes nothing;
 * - the card's send goes with the person's session and carries exactly the hash shown;
 *   a malformed hash never leaves the app.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools, MAIL_ACTION_TOOLS } from '../electron/records/tools'
import { createOutboundMailApi } from '../electron/features/outbound-mail/ipc'
import { aiMailSummary, MAIL_DRAFT_PART_TYPE, MAIL_WORDS, readMailDraft, readMailDraftCard, whomTitled, type MailDraftCard } from '../shared/outbound-mail'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from '../src/features/chat/chatSessionMessages'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import type { TypeDefinition } from '../../shared/core/record-types'

const TOKEN = 'acb_rec_co.' + 'a'.repeat(64)
const SESSION = 'better-auth.session_token=SECRET.sig'
const HASH = `sha256:${'b'.repeat(64)}`
const REF = `r${'1'.repeat(24)}`

const draft = (over: Partial<OutboundMailView> = {}): OutboundMailView => ({
  id: 'outbound_message-0123456789abcdef', state: 'draft', version: 1, hash: HASH, from: 'sato@div.example',
  to: [{ ref: REF, email: 'suzuki@a-corp.example', name: '鈴木 一郎', source: 'calendar', firstTime: true }],
  cc: [{ ref: `r${'2'.repeat(24)}`, email: 'tanaka@div.example', name: '田中', source: 'member', firstTime: false }],
  subject: '本日はありがとうございました', body: '本文 https://example.com', bodyDeleted: false, linkCount: 1,
  meetingId: 'meeting-0123456789abcdef', bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: 't',
  ...over,
})

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string }

function fakeServer(scope: 'read' | 'act') {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
    if (url.endsWith('/me/record-tokens')) return json(201, { token: TOKEN, tokenId: 'tok-1', scope, expiresAt: 'x' })
    if (url.endsWith('/api/records-ai/types')) return json(200, { types: [{ definition: { name: 'outbound_message', storage: 'server', actions: {}, fields: {} } as unknown as TypeDefinition }] })
    if (url.endsWith('/api/records-ai/plugins')) return json(200, { plugins: [] })
    // The same mail of the same meeting made before (minutes.md "Outputs made once"): the server answers that one.
    if (url.endsWith('/api/records-ai/outbound') && String(init.body).includes('"subject":"again"')) return json(200, { draft: draft(), reused: true })
    // The run's one mail drafted again: the server revised it and says so in its own words.
    if (url.endsWith('/api/records-ai/outbound') && String(init.body).includes('"subject":"revised"')) return json(200, { draft: draft(), reused: true, note: 'この手順のメールは1通です。前に作った下書きを直しました。' })
    if (url.endsWith('/api/records-ai/outbound')) return json(201, { draft: draft() })
    if (url.endsWith(`/api/records-ai/outbound/${draft().id}`) && (init.method ?? 'GET') === 'GET') return json(200, { draft: draft({ state: 'sent', version: 3 }) })
    return json(200, { ok: true })
  }) as unknown as typeof globalThis.fetch
  return { api: createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch }), seen }
}

async function turn(scope: 'read' | 'act') {
  const server = fakeServer(scope)
  const cards: MailDraftCard[] = []
  const access = await server.api.openTurn('co', { conversationId: 'conv-1', agent: scope === 'act' ? 'claude-code' : 'codex', scope })
  const tools = await createRecordTools(access!, undefined, { companyId: 'co', conversationId: 'conv-1', onAppCard: p => { if (p.type === MAIL_DRAFT_PART_TYPE) cards.push(p.data as MailDraftCard) }, newId: () => 'card-1' })
  return { tools: tools!, cards, seen: server.seen }
}

test('the AI drafts and looks up recipients; no tool sends; Codex only looks up', async () => {
  const claude = (await turn('act')).tools.specs.map(s => s.name).filter(n => n.startsWith('mail_'))
  assert.deepEqual(claude.sort(), ['mail_draft_create', 'mail_draft_show', 'mail_draft_update', 'mail_recipients'])
  const codex = (await turn('read')).tools.specs.map(s => s.name).filter(n => n.startsWith('mail_'))
  assert.deepEqual(codex.sort(), ['mail_draft_show', 'mail_recipients'])
  const all = (await turn('act')).tools.specs.map(s => s.name)
  assert.equal(all.some(n => /send|resolve|discard/.test(n)), false)
})

test('社内の1人への下書き：相手の番号・件・文だけを渡し、カードになる。名前やアドレス、送る・任せる指定は受け取らない', async () => {
  const { tools, cards, seen } = await turn('act')
  const input = { toMember: 'm-tanaka', taskId: 'task-0123456789abcdef', body: '確認をお願いできますか。' }
  for (const more of [{ toRefs: [REF] }, { email: 'a@b.example' }, { name: '田中' }, { send: true }, { at: '2026-12-25T10:00' }]) {
    assert.equal(JSON.parse(await tools.execute('colleague_message_draft', { ...input, ...more })).error, '入力が正しくありません。')
  }
  assert.equal(seen.some(s => s.url.endsWith('/outbound')), false)
  const told = JSON.parse(await tools.execute('colleague_message_draft', input))
  const calls = seen.filter(s => s.method !== 'GET' && s.url.includes('/outbound'))
  assert.deepEqual(calls.map(s => [s.method, new URL(s.url).pathname, JSON.parse(s.body!)]), [['POST', '/api/records-ai/outbound', input]])
  assert.equal(cards.length, 1)
  assert.match(told.instruction, /It is NOT sent/)
  assert.equal((await turn('read')).tools.specs.some(s => s.name === 'colleague_message_draft'), false)
})

test('a draft carries refs only (an address is refused), goes with the record token, and becomes the card', async () => {
  const { tools, cards, seen } = await turn('act')
  const withAddress = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], to: ['evil@attacker.example'], subject: 's', body: 'b' }))
  assert.equal(withAddress.error, '入力が正しくありません。')
  const rawRef = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: ['evil@attacker.example'], subject: 's', body: 'b' }))
  assert.equal(rawRef.error, '入力が正しくありません。')
  assert.equal(seen.filter(s => s.url.endsWith('/outbound')).length, 0)

  const told = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], subject: 's', body: 'b' }))
  const call = seen.find(s => s.url.endsWith('/api/records-ai/outbound'))!
  assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(call.headers.Cookie, undefined)
  assert.deepEqual(JSON.parse(call.body!).toRefs, [REF])
  assert.match(told.instruction, /NOT sent/)
  assert.equal(told.state, 'draft')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].draft.hash, HASH)
  // Stored with the message and restored as the same card.
  const stored = uiMessageToSessionMessage({ id: 'm', role: 'assistant', parts: [{ type: 'text', text: 'どうぞ' }, { type: MAIL_DRAFT_PART_TYPE, data: cards[0] }] } as never, new Date())
  assert.equal(stored.mailDrafts?.length, 1)
  const back = sessionMessageToUIMessage(stored).parts.find(p => p.type === MAIL_DRAFT_PART_TYPE) as { data: unknown }
  assert.deepEqual(readMailDraftCard(back.data), cards[0])
})

test('a mail the meeting already has is reused, and the AI is told not to make it again', async () => {
  const { tools } = await turn('act')
  const told = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], subject: 'again', body: 'b' }))
  assert.equal(told.reused, true)
  assert.match(told.note, /Do not create it again/)
  const fresh = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], subject: 's', body: 'b' }))
  assert.equal(fresh.reused, undefined)
})

test('a draft given back for another reason is told in the server\'s words, with or without files', async () => {
  const { tools } = await turn('act')
  const told = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], subject: 'revised', body: 'b' }))
  assert.equal(told.note, 'この手順のメールは1通です。前に作った下書きを直しました。')
  const withFiles = JSON.parse(await tools.execute('mail_draft_create', { meetingId: 'meeting-0123456789abcdef', toRefs: [REF], subject: 'revised', body: 'b', attachments: [] }))
  assert.equal(withFiles.note, 'この手順のメールは1通です。前に作った下書きを直しました。')
})

test('showing a draft again only reads it and adds a new card in its current state', async () => {
  const { tools, cards, seen } = await turn('read')
  const before = seen.length
  const told = JSON.parse(await tools.execute('mail_draft_show', { id: draft().id }))
  const calls = seen.slice(before)
  assert.deepEqual(calls.map(c => [c.method, c.url]), [['GET', `https://acb.example.jp/api/records-ai/outbound/${draft().id}`]])
  assert.equal(calls[0].headers.Cookie, undefined)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].draft.state, 'sent')
  assert.equal(cards[0].draft.version, 3)
  assert.equal(told.state, 'sent')
  assert.match(told.instruction, /nothing was changed/)
  assert.doesNotMatch(told.instruction, /NOT sent/)
})

test('the card\'s send goes with the session and carries exactly the hash shown; a malformed hash never leaves', async () => {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    return new Response(JSON.stringify({ success: true, data: { outcome: 'sent', draft: draft({ state: 'sent' }) } }), { status: 200 })
  }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  const r = await api.send('co', draft().id, HASH)
  assert.equal(r.success && r.outcome, 'sent')
  assert.equal(seen[0].url, `https://acb.example.jp/api/companies/co/outbound/${draft().id}/send`)
  assert.equal(seen[0].headers.Cookie, SESSION)
  assert.equal(seen[0].headers.Authorization, undefined)
  assert.deepEqual(JSON.parse(seen[0].body!), { hash: HASH })
  for (const bad of ['sha256:abc', '', 'x'.repeat(71)]) assert.equal((await api.send('co', draft().id, bad)).success, false)
  assert.equal((await api.send('co', '../../x', HASH)).success, false)
  assert.equal(seen.length, 1)
  // 「返事を待つ」: only a day leaves with the hash; anything else stops the send in main.
  await api.send('co', draft().id, HASH, { until: '2026-11-06' })
  assert.deepEqual(JSON.parse(seen[1].body!), { hash: HASH, awaitReply: { until: '2026-11-06' } })
  for (const bad of [{ until: '2026-11-06T09:00' }, { until: '2026-11-06', to: 'x@y' }, { until: 20261106 }, 'yes'] as unknown[]) {
    assert.equal((await api.send('co', draft().id, HASH, bad as { until: string })).success, false)
  }
  assert.equal(seen.length, 2)
})

test('「それでも送る」: only a one-line reason leaves main; the earlier send of a 409 reaches the card, anything malformed does not', async () => {
  const seen: Seen[] = []
  let answer: { status: number; body: unknown } = { status: 200, body: { success: true, data: { outcome: 'sent', draft: draft({ state: 'sent' }) } } }
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    return new Response(JSON.stringify(answer.body), { status: answer.status })
  }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  await api.send('co', draft().id, HASH, null, null, '先方の別の担当者にも送るため')
  assert.deepEqual(JSON.parse(seen[0].body!), { hash: HASH, resendReason: '先方の別の担当者にも送るため' })
  // The second yes for a place the AI left open leaves main as exactly `true`.
  await api.send('co', draft().id, HASH, null, null, null, true)
  assert.deepEqual(JSON.parse(seen.pop()!.body!), { hash: HASH, leaveUnfilled: true })
  for (const bad of ['', '  ', 'a\nb', 'x'.repeat(201), 3] as unknown[]) {
    assert.equal((await api.send('co', draft().id, HASH, null, null, bad as string)).success, false)
  }
  assert.equal(seen.length, 1)
  const earlier = { messageId: 'outbound_message-0f0f0f0f0f0f0f0f', by: 'm-sato', byName: '佐藤', at: '2026-11-05T06:30:00Z', kind: 'meeting', message: 'この会議のお礼メールは佐藤さんが 11/05 15:30 に送りました' }
  answer = { status: 409, body: { error: '…', code: 'ALREADY_SENT_FOR_SOURCE', alreadySent: earlier } }
  const refused = await api.send('co', draft().id, HASH)
  assert.equal(!refused.success && refused.alreadySent?.message, earlier.message)
  answer = { status: 409, body: { error: '…', code: 'ALREADY_SENT_FOR_SOURCE', alreadySent: { ...earlier, messageId: '../../x', kind: 'deal' } } }
  const odd = await api.send('co', draft().id, HASH)
  assert.equal(!odd.success && odd.alreadySent, undefined)
  // 当事者だけ (outbound-mail.md "Who reads a sent mail"): the sentence reaches the card with nothing to open — never an
  // id, a sender or a time the server did not send, even when a malformed answer carries them.
  const hidden = { messageId: null, by: null, byName: null, at: null, kind: 'meeting', message: 'この会議のお礼メールは、すでにほかのメンバーが送っています（だれが・いつ・何を送ったかは表示できません）', hidden: true }
  answer = { status: 409, body: { error: '…', code: 'ALREADY_SENT_FOR_SOURCE', alreadySent: { ...hidden, messageId: earlier.messageId, by: 'm-sato', at: earlier.at } } }
  const anonymous = await api.send('co', draft().id, HASH)
  assert.deepEqual(!anonymous.success && anonymous.alreadySent, { ...hidden })
  // The permission a refusal asks for reaches the card's button; a name the card has no words for does not.
  for (const [asked, kept] of [['mail', 'mail'], ['inbox', 'inbox'], ['minutes', 'minutes'], ['drive', undefined]] as const) {
    answer = { status: 409, body: { error: '…', code: 'RECIPIENTS_UNVERIFIABLE', needsGoogleConsent: asked } }
    const r = await api.send('co', draft().id, HASH)
    assert.equal(!r.success && r.needsGoogleConsent, kept, asked)
  }
})

test('a stored card keeps 「返事を待つ」 as offered; one stored before (or a reply) offers nothing', () => {
  const offered = readMailDraft({ ...draft(), awaitReply: { expected: true, defaultUntil: '2026-11-06', chosenUntil: null } })
  assert.deepEqual(offered?.awaitReply, { expected: true, defaultUntil: '2026-11-06', chosenUntil: null })
  assert.equal(readMailDraft(draft())?.awaitReply, undefined)
  assert.equal(readMailDraft({ ...draft(), awaitReply: { expected: true, defaultUntil: 'soon' } })?.awaitReply, undefined)
})

test('the record a mail moves is kept as the server said it; malformed says nothing', () => {
  assert.deepEqual([readMailDraft({ ...draft(), answerRead: true })?.answerRead, readMailDraft({ ...draft(), answerRead: 'yes' })?.answerRead], [true, undefined])
  const afterSent = { record: 'さくら商事', action: 'お礼を送った', state: null }
  assert.deepEqual(readMailDraft({ ...draft(), afterSent })?.afterSent, afterSent)
  assert.equal(readMailDraft({ ...draft(), afterSent: { ...afterSent, state: 3 } })?.afterSent, undefined)
})

// The time a reply settles is shown on the card she confirms (inbox.md "A meeting time the AI chose for a reply"); a
// malformed one (or none) shows nothing rather than a wrong time.
test('a card shows the time its reply settles; a malformed one shows none', () => {
  const slot = { date: '2026-12-23', start: '10:00', end: '10:30' }
  assert.deepEqual(readMailDraft({ ...draft(), schedule: slot })?.schedule, slot)
  for (const bad of [{ ...slot, date: '12/23' }, { ...slot, start: '10' }, { ...slot, end: undefined }, 'tomorrow']) {
    assert.equal(readMailDraft({ ...draft(), schedule: bad })?.schedule, undefined, JSON.stringify(bad))
  }
})

test('the card promises the calendar only when the server says sending puts it there (audit H04)', () => {
  const slot = { date: '2026-12-23', start: '10:00', end: '10:30' }
  const put = readMailDraft({ ...draft(), schedule: slot, scheduleOnCalendar: true })!
  assert.equal(put.scheduleOnCalendar, true)
  assert.match(MAIL_WORDS.schedule(slot, put.scheduleOnCalendar), /カレンダーに入れます/)
  const no = readMailDraft({ ...draft(), schedule: slot, scheduleOnCalendar: false })!
  const not = MAIL_WORDS.schedule(slot, no.scheduleOnCalendar)
  assert.doesNotMatch(not, /カレンダーに入れます/)
  assert.match(not, /12\/23 10:00–10:30/)
  assert.match(not, /カレンダーには入りません/)
  // Not said (an older server, a stored card) or not a boolean: the time only — neither promised nor denied.
  for (const v of [undefined, 'yes', 1]) {
    const d = readMailDraft({ ...draft(), schedule: slot, ...(v === undefined ? {} : { scheduleOnCalendar: v }) })!
    assert.equal(d.scheduleOnCalendar, undefined, String(v))
    assert.equal(MAIL_WORDS.schedule(slot, d.scheduleOnCalendar), 'この返事は 12/23 10:00–10:30 でお受けします。')
  }
})

// A reply the member writes on a 連絡's card with no draft (inbox.md "The message and the reply on the card"). Protects: it
// is made with the session (never a record token), and only the reply's body, the thread's refs and a subject leave — an
// address, another context (meeting) or 「返事を待つ」 put into the input never reaches the server, nor does anything with a
// malformed 連絡 id, another record kind or an empty body.
test('a reply written on the card is made with the session and only its body, the thread\'s refs and a subject leave', async () => {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined })
    return new Response(JSON.stringify({ success: true, data: { draft: draft() } }), { status: 201 })
  }) as unknown as typeof globalThis.fetch
  const api = createOutboundMailApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } })
  const IID = 'interaction-0123456789ab'
  const extra = { body: '鈴木様\n\n承知しました。', toRefs: [REF], subject: 'Re: 見積', to: ['evil@x.example'], meetingId: 'meeting-0123456789ab', expectsReply: true } as never
  assert.equal((await api.createReply('co', IID, extra)).success, true)
  assert.deepEqual([seen[0].method, seen[0].url], ['POST', 'https://acb.example.jp/api/companies/co/outbound'])
  assert.equal(seen[0].headers.Cookie, SESSION)
  assert.deepEqual(JSON.parse(seen[0].body!), { interactionId: IID, body: '鈴木様\n\n承知しました。', toRefs: [REF], subject: 'Re: 見積' })
  // Slack: the body alone.
  await api.createReply('co', IID, { body: '確認します。' })
  assert.deepEqual(JSON.parse(seen[1].body!), { interactionId: IID, body: '確認します。' })
  const refused: Array<[string, unknown]> = [
    ['../../x', { body: 'x' }], ['task-0123456789ab', { body: 'x' }], [IID, { body: '' }],
    [IID, { body: 'x', toRefs: ['evil@x.example'] }], [IID, { body: 'x', subject: 3 }],
  ]
  for (const [id, reply] of refused) assert.equal((await api.createReply('co', id, reply as never)).success, false)
  // The thread's people: the same session, the 連絡's id only.
  await api.replyRecipients('co', IID)
  assert.deepEqual([seen[2].url, JSON.parse(seen[2].body!)], ['https://acb.example.jp/api/companies/co/outbound-recipients', { interactionId: IID }])
  assert.equal((await api.replyRecipients('co', 'meeting-0123456789ab')).success, false)
  assert.equal(seen.length, 3)
})

test('an unreadable stored card is dropped, not drawn', () => {
  assert.equal(readMailDraftCard({ id: 'c', companyId: 'co', at: 't', draft: { ...draft(), hash: 'nope' } }), undefined)
  assert.equal(readMailDraftCard({ id: 'c', companyId: 'co', at: 't', draft: { ...draft(), to: [{ ref: REF, email: 'a@b.example', source: 'ai' }] } }), undefined)
})

// inbox.md "A meeting time the AI chose for a reply": the time calendar_free_slots chose reaches the server with the
// reply draft (create and update) exactly as { date, start, end }; anything more (its label, weekday) is refused before
// a request, so the server reads only the three values.
test('the meeting time the AI chose goes with its reply draft as { date, start, end } only', async () => {
  const { tools, seen } = await turn('act')
  const IID = 'interaction-0123456789abcdef'
  const schedule = { date: '2026-12-23', start: '10:00', end: '10:30' }
  await tools.execute('mail_draft_create', { interactionId: IID, toRefs: [REF], subject: 'Re: 日程', body: 'b', schedule })
  assert.deepEqual(JSON.parse(seen.find(s => s.url.endsWith('/api/records-ai/outbound'))!.body!).schedule, schedule)
  await tools.execute('mail_draft_update', { id: draft().id, expectedVersion: 1, body: 'c', schedule })
  assert.deepEqual(JSON.parse(seen.find(s => s.url.endsWith(`/api/records-ai/outbound/${draft().id}`) && s.method === 'PUT')!.body!).schedule, schedule)
  const before = seen.length
  for (const bad of [{ ...schedule, weekday: '水' }, { ...schedule, label: '12/23（水）10:00〜10:30' }, { date: '12/23', start: '10:00', end: '10:30' }]) {
    const r = JSON.parse(await tools.execute('mail_draft_create', { interactionId: IID, toRefs: [REF], subject: 'Re: 日程', body: 'b', schedule: bad }))
    assert.equal(r.error, '入力が正しくありません。', JSON.stringify(bad))
  }
  assert.equal(seen.length, before)
})

test('a reply that settles a time: the AI is shown the time it carries and told to give it again with every change (audit H05)', () => {
  const schedule = { date: '2026-12-23', start: '10:00', end: '10:30' }
  const said = aiMailSummary(draft({ interactionId: 'interaction-0123456789abcdef', schedule }))
  assert.deepEqual(said.schedule, schedule)
  assert.match(String(said.instruction), /schedule/)
  // Without one, nothing about a time is said.
  assert.equal(aiMailSummary(draft()).schedule, undefined)
  // The update tool does not say "pass only what changes" without the exception for the time.
  const update = MAIL_ACTION_TOOLS.find(t => t.name === 'mail_draft_update')!
  assert.match(update.description, /schedule/)
})

test('the AI is told who wrote the words as they are: a person\'s words stay theirs when the AI only attached a file', () => {
  const read = readMailDraft({ ...draft({ lastChangedBy: 'ai' }), wordsBy: 'human' })!
  assert.equal(aiMailSummary(read).lastChangedBy, 'human')
  // An older server says no more than the latest version's author.
  assert.equal(aiMailSummary(readMailDraft(draft({ lastChangedBy: 'ai' }))!).lastChangedBy, 'ai')
})

test('a card\'s title names the first of 宛先 as a person is spoken of, and counts everyone else it goes to', () => {
  const r = (email: string, name: string | null = null) => ({ ref: email, email, name, source: 'typed', firstTime: false }) as OutboundMailView['to'][number]
  assert.equal(whomTitled({ to: [r('suzuki@a-corp.example', '鈴木 一郎')], cc: [] }), '鈴木 一郎さん')
  assert.equal(whomTitled({ to: [r('suzuki@a-corp.example', '鈴木 様'), r('b@a-corp.example')], cc: [r('c@a-corp.example')] }), '鈴木 様 ほか2人')
  assert.equal(whomTitled({ to: [r('x@a-corp.example')], cc: [] }), 'x@a-corp.example')
  assert.equal(whomTitled({ to: [], cc: [r('c@a-corp.example')] }), null)
})
