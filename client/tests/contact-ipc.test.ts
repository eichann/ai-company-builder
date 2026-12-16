// 「連絡」1枚 in main (client/electron/features/inbox/contact-ipc.ts, inbox.md "One contact"): only the fields the server
// reads leave this PC, a malformed request never reaches the server, the server's refusal keeps its code and part (the
// card's words depend on them), a contact the member cannot read is `gone`, and an answer of the wrong shape is not shown.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createContactApi } from '../electron/features/inbox/contact-ipc'
import { archiveStays } from '../shared/contact-card'

type Sent = { url: string; method: string; body: unknown }
function api(answer: (s: Sent) => { status: number; json: unknown } | 'down') {
  const sent: Sent[] = []
  const contact = createContactApi({
    baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit) => {
      const s = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined }
      sent.push(s)
      const a = answer(s)
      if (a === 'down') throw new Error('down')
      return new Response(JSON.stringify(a.json), { status: a.status })
    }) as typeof fetch,
  })
  return { contact, sent }
}
const VIEW = {
  interaction: { id: 'interaction-bbb222', title: 'A社', state: 'handled', version: 7, assignee: 'u-me', maySettle: false },
  replyRequests: [{ id: 'reply_request-aaa111', title: '返事', state: 'open', version: 4, assignee: 'u-me', due: null, guidelineDue: null, waitUntil: null, drafts: [], may: { replied_elsewhere: true, close: 'yes', drop: true } }],
  tasks: [],
}

test('a finish sends exactly the two parts the server reads, to the contact\'s own route', async () => {
  const { contact, sent } = api(() => ({ status: 200, json: { success: true, data: {
    interaction: { recordId: 'interaction-bbb222', outcome: 'done', state: 'handled', recordVersion: 8, version: 8 },
    replyRequest: { recordId: 'reply_request-aaa111', outcome: 'done', state: 'closed', recordVersion: 5, version: 5 },
  } } }))
  const r = await contact.finish('co-1', 'interaction-bbb222', {
    interaction: { expectedVersion: 7, extra: 'x' },
    replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'replied_elsewhere', askedBy: 'someone' },
  })
  assert.equal(r.success, true)
  assert.equal(sent[0].url, 'https://acb.example/api/companies/co-1/inbox/items/interaction-bbb222/finish')
  assert.deepEqual(sent[0].body, { interaction: { expectedVersion: 7 }, replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'replied_elsewhere' } })
})

test('a malformed press never reaches the server', async () => {
  const { contact, sent } = api(() => ({ status: 200, json: {} }))
  for (const input of [
    { interaction: { expectedVersion: 7 }, replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'ai_close' } },
    { interaction: {}, replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'close' } },
    { interaction: { expectedVersion: 7 }, replyRequest: { id: '../x', expectedVersion: 4, action: 'close' } },
  ]) assert.equal((await contact.finish('co-1', 'interaction-bbb222', input)).success, false)
  assert.equal((await contact.finish('co-1', '../../records', { interaction: { expectedVersion: 7 }, replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'close' } })).success, false)
  assert.equal((await contact.undo('co-1', 'interaction-bbb222', { replyRequest: { id: 'reply_request-aaa111' } })).success, false)
  assert.equal(sent.length, 0)
})

test('the server\'s refusal keeps its code and part; unreachable is offline; a contact not to be read is gone', async () => {
  const { contact } = api(s => (s.url.endsWith('/undo') ? 'down'
    : s.method === 'GET' ? { status: 404, json: { success: false, error: '見つかりません', code: 'RECORD_NOT_FOUND' } }
    : { status: 409, json: { success: false, error: 'ほかの人が先に変えました', code: 'VERSION_CONFLICT', part: 'interaction', version: 9 } }))
  const refused = await contact.finish('co-1', 'interaction-bbb222', { interaction: { expectedVersion: 7 }, replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'close' } })
  assert.deepEqual(refused, { success: false, offline: false, gone: false, code: 'VERSION_CONFLICT', part: 'interaction', error: 'ほかの人が先に変えました' })
  const down = await contact.undo('co-1', 'interaction-bbb222', { replyRequest: { id: 'reply_request-aaa111', version: 5, expectedVersion: 5 } })
  assert.equal(down.success === false && down.offline, true)
  assert.deepEqual(await contact.read('co-1', 'interaction-bbb222'), { success: false, gone: true })
})

test('only an explicit true from the server is a button the card may show', async () => {
  const { contact } = api(() => ({ status: 200, json: { success: true, data: VIEW } }))
  const r = await contact.read('co-1', 'interaction-bbb222')
  assert.equal(r.success, true)
  assert.deepEqual(r.success && r.contact.replyRequests[0].may, { replied_elsewhere: true, close: false, drop: true })
  // A view of the wrong shape is not shown as a contact.
  const { contact: broken } = api(() => ({ status: 200, json: { success: true, data: { interaction: { id: 'x' } } } }))
  assert.equal((await broken.read('co-1', 'interaction-bbb222')).success, false)
})

test('after ［取り消す］ the mail is said to stay archived only when the contact\'s ledger has ACB\'s archive note after the finish, not taken back', async () => {
  const entry = (version: number, action: string, extra: Record<string, unknown> = {}) => ({ version, action, actorId: 'acb:inbox', ...extra })
  const finishAt = 8
  assert.equal(archiveStays([entry(8, 'settle', { actorId: 'u-me' }), entry(9, 'archived_there')], finishAt), true)
  // An earlier archive (before this finish), one taken back since, one not by the inbox, or none: no line.
  assert.equal(archiveStays([entry(5, 'archived_there'), entry(8, 'settle', { actorId: 'u-me' })], finishAt), false)
  assert.equal(archiveStays([entry(9, 'archived_there'), entry(10, 'undo', { actorId: 'u-me', reversesVersion: 9 })], finishAt), false)
  assert.equal(archiveStays([entry(9, 'archived_there', { actorId: 'u-me' })], finishAt), false)
  assert.equal(archiveStays(null, finishAt), false)
  // Main reads the contact's own history with the session, and says nothing when it cannot.
  const { contact, sent } = api(s => (s.url.includes('interaction-bbb222') ? { status: 200, json: { success: true, data: { entries: [entry(9, 'archived_there')] } } } : { status: 404, json: {} }))
  assert.deepEqual(await contact.archived('co-1', 'interaction-bbb222', 8), { success: true, stays: true })
  assert.equal(sent[0].url, 'https://acb.example/api/companies/co-1/records/item/interaction-bbb222/history')
  assert.deepEqual(await contact.archived('co-1', 'interaction-ccc333', 8), { success: false })
  assert.deepEqual(await contact.archived('co-1', '../x', 8), { success: false })
})

// 「返事が要る」 (inbox.md "返事が要る"): only the message and the version listed leave this PC, to the message's own route; a
// malformed press reaches nothing; an answer of the wrong shape is no success; ALREADY_MADE keeps the 返事のお願い's id only
// when the server gave one (it gives it only to a reader of it).
test('返事が要る sends only the version listed; refusals keep their code; only a well-formed answer is a success', async () => {
  const made = { interactionId: 'interaction-bbb222', replyRequestId: 'reply_request-ccc333', state: 'open', version: 1 }
  const versionOf = (s: Sent) => (s.body as { expectedVersion?: number } | undefined)?.expectedVersion
  const { contact, sent } = api(s => (versionOf(s) === 7 ? { status: 200, json: { success: true, data: made } }
    : versionOf(s) === 8 ? { status: 409, json: { success: false, error: 'もうできています', code: 'ALREADY_MADE', replyRequestId: 'reply_request-ccc333' } }
    : { status: 200, json: { success: true, data: { ...made, state: 'closed' } } }))
  assert.deepEqual(await contact.needsReply('co-1', 'interaction-bbb222', 7), { success: true, result: made })
  assert.equal(sent[0].url, 'https://acb.example/api/companies/co-1/inbox/items/interaction-bbb222/needs-reply')
  assert.deepEqual(sent[0].body, { expectedVersion: 7 })
  assert.deepEqual(await contact.needsReply('co-1', 'interaction-bbb222', 8), { success: false, offline: false, code: 'ALREADY_MADE', error: 'もうできています', replyRequestId: 'reply_request-ccc333' })
  assert.equal((await contact.needsReply('co-1', 'interaction-bbb222', 9)).success, false)
  const before = sent.length
  for (const [id, v] of [['../x', 7], ['interaction-bbb222', -1], ['interaction-bbb222', '7']] as const) {
    assert.equal((await contact.needsReply('co-1', id, v)).success, false)
  }
  assert.equal(sent.length, before)
})

// One flow, one card (inbox.md): ［戻す］ of a put-away draft sends only the version read, to the draft's own route under its
// contact; a malformed press reaches nothing; the view's 「古いかも」 mark and put-away drafts are read as the server said.
test('［戻す］ sends only the version read; the view keeps the 古いかも mark and the put-away drafts, a malformed one left out', async () => {
  const { contact, sent } = api(s => (s.method === 'GET'
    ? { status: 200, json: { success: true, data: { ...VIEW,
      replyRequests: [{ ...VIEW.replyRequests[0], drafts: [{ id: 'outbound_message-ddd444', version: 3, stale: true }, { id: 'outbound_message-eee555', version: 1, stale: 'yes' }] }],
      tidiedDrafts: [{ id: 'outbound_message-fff666', version: 2 }, { id: '../x', version: 1 }] } } }
    : { status: 200, json: { success: true, data: { draftId: 'outbound_message-fff666', state: 'draft', version: 3 } } }))
  const r = await contact.read('co-1', 'interaction-bbb222')
  assert.equal(r.success, true)
  if (r.success) {
    assert.deepEqual(r.contact.replyRequests[0].drafts, [{ id: 'outbound_message-ddd444', version: 3, stale: true }, { id: 'outbound_message-eee555', version: 1 }])
    assert.deepEqual(r.contact.tidiedDrafts, [{ id: 'outbound_message-fff666', version: 2 }])
  }
  assert.deepEqual(await contact.restoreDraft('co-1', 'interaction-bbb222', 'outbound_message-fff666', 2), { success: true, result: { draftId: 'outbound_message-fff666', state: 'draft', version: 3 } })
  assert.equal(sent[1].url, 'https://acb.example/api/companies/co-1/inbox/items/interaction-bbb222/drafts/outbound_message-fff666/restore')
  assert.deepEqual(sent[1].body, { expectedVersion: 2 })
  const before = sent.length
  for (const [i, d, v] of [['../x', 'outbound_message-fff666', 2], ['interaction-bbb222', '../y', 2], ['interaction-bbb222', 'outbound_message-fff666', '2']] as const) {
    assert.equal((await contact.restoreDraft('co-1', i, d, v)).success, false)
  }
  assert.equal(sent.length, before)
})
